import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";
import {
  estimateSmoothTokens,
  mergeSmoothSummaries,
  planSmoothRound,
  SMOOTH_SUMMARY_MERGE_SEPARATOR,
  type SmoothBranchEntry,
  SmoothContextController,
  type SmoothContextEvent,
  type SmoothContextOptions,
  type SmoothSummarizer,
  type SmoothSummarizeSnapshot,
  smoothStateFile,
} from "../src/runtime/smooth-context.js";
import {
  buildSmoothProjectionExtension,
  SMOOTH_PROJECTION_EXTENSION_FILE,
} from "../src/runtime/smooth-projection.js";

const NEWLINE = String.fromCharCode(10);
const BASE_TS = 1_700_000_000_000;
const STEP = 100;

const roots: string[] = [];
const controllers: SmoothContextController[] = [];
const adapters: EngineAdapter[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  for (const controller of controllers.splice(0)) await controller.stop();
  for (const adapter of adapters.splice(0)) await adapter.dispose();
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

interface Turn {
  user: string;
  assistant: string;
  ts: number;
}

/** Deterministic Engine-shaped turns: one user message and one answer each. */
function turnsOf(count: number, offset = 0): Turn[] {
  const turns: Turn[] = [];
  for (let index = 0; index < count; index += 1) {
    const n = offset + index;
    turns.push({
      user: "USER_" + String(n) + "_MARKER",
      assistant: "ANSWER_" + String(n) + "_MARKER",
      ts: BASE_TS + n * STEP,
    });
  }
  return turns;
}

/**
 * The cutoff the controller publishes for a boundary: one millisecond below the
 * oldest message that stays in the request, never the boundary's own timestamp.
 */
function cutoffAt(turnIndex: number): number {
  return BASE_TS + turnIndex * STEP - 1;
}

/** Engine session records: header, then one message entry per user/assistant turn. */
function sessionRecords(
  sessionId: string,
  cwd: string,
  turns: Turn[],
): unknown[] {
  const records: unknown[] = [
    {
      type: "session",
      version: 3,
      id: sessionId,
      timestamp: new Date(0).toISOString(),
      cwd,
    },
  ];
  let parentId: string | null = null;
  turns.forEach((turn, index) => {
    const userId = "u" + String(index);
    const assistantId = "a" + String(index);
    records.push({
      type: "message",
      id: userId,
      parentId,
      timestamp: new Date(turn.ts).toISOString(),
      message: { role: "user", content: turn.user, timestamp: turn.ts },
    });
    records.push({
      type: "message",
      id: assistantId,
      parentId: userId,
      timestamp: new Date(turn.ts + 1).toISOString(),
      message: {
        role: "assistant",
        content: [{ type: "text", text: turn.assistant }],
        timestamp: turn.ts + 1,
      },
    });
    parentId = assistantId;
  });
  return records;
}

function sessionFile(dataDir: string, sessionId: string): string {
  return path.join(
    dataDir,
    "engine",
    sessionId,
    "sessions",
    "+_" + sessionId + ".jsonl",
  );
}

async function writeBranch(
  dataDir: string,
  sessionId: string,
  cwd: string,
  turns: Turn[],
  name?: string,
): Promise<void> {
  const defaultFile = sessionFile(dataDir, sessionId);
  const file =
    name === undefined
      ? defaultFile
      : path.join(path.dirname(defaultFile), name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const body = sessionRecords(sessionId, cwd, turns)
    .map((record) => JSON.stringify(record))
    .join(NEWLINE);
  await fs.writeFile(file, body + NEWLINE, "utf8");
}

type ProjectionHandler = (event: {
  messages: unknown[];
}) => Promise<{ messages?: unknown[] } | undefined>;

let extensionCase = 0;

/**
 * Load the generated projection extension exactly as Engine does, pointed at a
 * state file this controller published. Integration checks use it to prove the
 * two layers agree on the file.
 */
async function loadProjectionExtension(
  stateFile: string,
  windowTurns: number,
): Promise<ProjectionHandler> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-smooth-ext-"));
  roots.push(dir);
  const file = path.join(dir, SMOOTH_PROJECTION_EXTENSION_FILE);
  await fs.writeFile(
    file,
    buildSmoothProjectionExtension({
      stateFile,
      contextWindow: 128_000,
      outputReserve: 8_192,
      windowTurns,
    }),
    "utf8",
  );
  extensionCase += 1;
  const handlers = new Map<string, ProjectionHandler>();
  const loaded = (await import(
    pathToFileURL(file).href + "?case=smooth-context-" + String(extensionCase)
  )) as { default: (host: unknown) => void };
  loaded.default({
    on: (name: string, handler: never) => {
      handlers.set(name, handler as unknown as ProjectionHandler);
      return () => {};
    },
  });
  const handler = handlers.get("context_with_system");
  if (!handler)
    throw new Error("the projection extension registered no handler");
  return handler;
}

/** Engine model messages for a branch, in the shape the projection reads. */
function messagesOf(turns: Turn[]): unknown[] {
  const messages: unknown[] = [
    { role: "system", content: "SYS_MARKER", timestamp: 1 },
  ];
  for (const turn of turns) {
    messages.push({ role: "user", content: turn.user, timestamp: turn.ts });
    messages.push({
      role: "assistant",
      content: [{ type: "text", text: turn.assistant }],
      timestamp: turn.ts + 1,
    });
  }
  return messages;
}

/** Raw shape check: a tool call block carries an id, not text. */
function mentions(messages: readonly unknown[], marker: string): boolean {
  return messages.some((message) => JSON.stringify(message).includes(marker));
}

function textOfMessages(messages: readonly unknown[]): string {
  const parts: string[] = [];
  for (const message of messages) {
    const content = (message as { content?: unknown }).content;
    if (typeof content === "string") parts.push(content);
    else if (Array.isArray(content)) {
      for (const block of content) {
        const text = (block as { text?: unknown }).text;
        if (typeof text === "string") parts.push(text);
      }
    }
  }
  return parts.join(NEWLINE);
}

/**
 * A branch where the tool call and its result straddle the boundary a
 * keepTurns-only planner would pick: turn 2 starts a new user message while the
 * tool call from turn 1 is still unanswered, and the result lands inside turn 2.
 */
async function writeToolBranch(
  dataDir: string,
  sessionId: string,
  cwd: string,
): Promise<void> {
  const records: unknown[] = [
    {
      type: "session",
      version: 3,
      id: sessionId,
      timestamp: new Date(0).toISOString(),
      cwd,
    },
    {
      type: "message",
      id: "u0",
      parentId: null,
      timestamp: new Date(BASE_TS).toISOString(),
      message: { role: "user", content: "USER_0_MARKER", timestamp: BASE_TS },
    },
    {
      type: "message",
      id: "a0",
      parentId: "u0",
      timestamp: new Date(BASE_TS + 1).toISOString(),
      message: {
        role: "assistant",
        content: [{ type: "text", text: "ANSWER_0_MARKER" }],
        timestamp: BASE_TS + 1,
      },
    },
    {
      type: "message",
      id: "u1",
      parentId: "a0",
      timestamp: new Date(BASE_TS + 100).toISOString(),
      message: {
        role: "user",
        content: "USER_1_MARKER",
        timestamp: BASE_TS + 100,
      },
    },
    {
      type: "message",
      id: "a1",
      parentId: "u1",
      timestamp: new Date(BASE_TS + 101).toISOString(),
      message: {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "c1",
            name: "read",
            arguments: { path: "a" },
          },
        ],
        timestamp: BASE_TS + 101,
      },
    },
    {
      type: "message",
      id: "u2",
      parentId: "a1",
      timestamp: new Date(BASE_TS + 200).toISOString(),
      message: {
        role: "user",
        content: "USER_2_MARKER",
        timestamp: BASE_TS + 200,
      },
    },
    {
      type: "message",
      id: "a2",
      parentId: "u2",
      timestamp: new Date(BASE_TS + 201).toISOString(),
      message: {
        role: "assistant",
        content: [{ type: "text", text: "ANSWER_2_MARKER" }],
        timestamp: BASE_TS + 201,
      },
    },
    {
      type: "message",
      id: "t1",
      parentId: "a2",
      timestamp: new Date(BASE_TS + 202).toISOString(),
      message: {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "read",
        content: [{ type: "text", text: "TOOL_RESULT_MARKER" }],
        timestamp: BASE_TS + 202,
      },
    },
    {
      type: "message",
      id: "a3",
      parentId: "t1",
      timestamp: new Date(BASE_TS + 203).toISOString(),
      message: {
        role: "assistant",
        content: [{ type: "text", text: "ANSWER_3_MARKER" }],
        timestamp: BASE_TS + 203,
      },
    },
  ];
  const file = sessionFile(dataDir, sessionId);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const body = records.map((record) => JSON.stringify(record)).join(NEWLINE);
  await fs.writeFile(file, body + NEWLINE, "utf8");
}

/** Engine model messages matching writeToolBranch, for the projection. */
function toolMessages(): unknown[] {
  return [
    { role: "system", content: "SYS_MARKER", timestamp: 1 },
    { role: "user", content: "USER_0_MARKER", timestamp: BASE_TS },
    {
      role: "assistant",
      content: [{ type: "text", text: "ANSWER_0_MARKER" }],
      timestamp: BASE_TS + 1,
    },
    { role: "user", content: "USER_1_MARKER", timestamp: BASE_TS + 100 },
    {
      role: "assistant",
      content: [
        { type: "toolCall", id: "c1", name: "read", arguments: { path: "a" } },
      ],
      timestamp: BASE_TS + 101,
    },
    { role: "user", content: "USER_2_MARKER", timestamp: BASE_TS + 200 },
    {
      role: "assistant",
      content: [{ type: "text", text: "ANSWER_2_MARKER" }],
      timestamp: BASE_TS + 201,
    },
    {
      role: "toolResult",
      toolCallId: "c1",
      toolName: "read",
      content: [{ type: "text", text: "TOOL_RESULT_MARKER" }],
      timestamp: BASE_TS + 202,
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "ANSWER_3_MARKER" }],
      timestamp: BASE_TS + 203,
    },
  ];
}

/** Build one branch entry for the pure planner tests. */
function smoothEntry(partial: Partial<SmoothBranchEntry>): SmoothBranchEntry {
  const text = partial.text ?? "";
  return {
    id: partial.id ?? "id",
    type: partial.type ?? "message",
    role: partial.role ?? "user",
    timestamp: partial.timestamp ?? null,
    text,
    chars: partial.chars ?? text.length,
    toolCallIds: partial.toolCallIds ?? [],
    toolResultId: partial.toolResultId ?? null,
  };
}

interface SummarizeCall {
  snapshot: SmoothSummarizeSnapshot;
  signal: AbortSignal;
  resolve: (text: string) => void;
  reject: (error: unknown) => void;
}

/** Fake summarizer: no network, no Engine. The test decides when it answers. */
function fakeSummarizer(): {
  summarize: SmoothSummarizer;
  calls: SummarizeCall[];
} {
  const calls: SummarizeCall[] = [];
  const summarize: SmoothSummarizer = (snapshot, signal) =>
    new Promise<string>((resolve, reject) => {
      calls.push({ snapshot, signal, resolve, reject });
    });
  return { summarize, calls };
}

function eventsOf<K extends SmoothContextEvent["kind"]>(
  events: SmoothContextEvent[],
  kind: K,
): Extract<SmoothContextEvent, { kind: K }>[] {
  return events.filter(
    (event): event is Extract<SmoothContextEvent, { kind: K }> =>
      event.kind === kind,
  );
}

function tick(): Promise<void> {
  return new Promise((settle) => setTimeout(settle, 0));
}

interface Harness {
  dataDir: string;
  sessionId: string;
  cwd: string;
  events: SmoothContextEvent[];
  calls: SummarizeCall[];
  summarize: SmoothSummarizer;
  controller: SmoothContextController;
}

async function harness(
  overrides: Partial<SmoothContextOptions> = {},
): Promise<Harness> {
  const dataDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-smooth-context-"),
  );
  roots.push(dataDir);
  const sessionId = "sess_smooth";
  const cwd = path.join(dataDir, "project");
  const fake = fakeSummarizer();
  const events: SmoothContextEvent[] = [];
  const controller = new SmoothContextController({
    dataDir,
    sessionId,
    summarize: fake.summarize,
    keepTurns: 2,
    triggerTokens: 4,
    summaryTimeoutMs: 5_000,
    onEvent: (event) => {
      events.push(event);
    },
    ...overrides,
  });
  controllers.push(controller);
  await writeBranch(dataDir, sessionId, cwd, turnsOf(6));
  return {
    dataDir,
    sessionId,
    cwd,
    events,
    calls: fake.calls,
    summarize: fake.summarize,
    controller,
  };
}

async function readState(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
}

async function exists(file: string): Promise<boolean> {
  return fs
    .access(file)
    .then(() => true)
    .catch(() => false);
}

/**
 * One user message followed by `cycles` tool cycles: the shape that used to be a
 * single unsplittable turn. Each cycle is an assistant tool call and its result,
 * and the branch ends with one assistant answer.
 */
async function writeToolCycleBranch(
  dataDir: string,
  sessionId: string,
  cwd: string,
  cycles: number,
): Promise<void> {
  const records: unknown[] = [
    {
      type: "session",
      version: 3,
      id: sessionId,
      timestamp: new Date(0).toISOString(),
      cwd,
    },
  ];
  let parentId: string | null = null;
  const push = (id: string, message: unknown, ts: number): void => {
    records.push({
      type: "message",
      id,
      parentId,
      timestamp: new Date(ts).toISOString(),
      message,
    });
    parentId = id;
  };
  push(
    "u0",
    { role: "user", content: "USER_ONLY_MARKER", timestamp: BASE_TS },
    BASE_TS,
  );
  for (let index = 1; index <= cycles; index += 1) {
    const ts = BASE_TS + index * STEP;
    push(
      "a" + String(index),
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "c" + String(index),
            name: "read",
            arguments: { path: "TOOL_CALL_" + String(index) + "_MARKER" },
          },
        ],
        timestamp: ts,
      },
      ts,
    );
    push(
      "t" + String(index),
      {
        role: "toolResult",
        toolCallId: "c" + String(index),
        toolName: "read",
        content: [
          { type: "text", text: "TOOL_RESULT_" + String(index) + "_MARKER" },
        ],
        timestamp: ts + 1,
      },
      ts + 1,
    );
  }
  const lastTs = BASE_TS + (cycles + 1) * STEP;
  push(
    "af",
    {
      role: "assistant",
      content: [{ type: "text", text: "FINAL_ANSWER_MARKER" }],
      timestamp: lastTs,
    },
    lastTs,
  );
  const file = sessionFile(dataDir, sessionId);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(
    file,
    records.map((record) => JSON.stringify(record)).join(NEWLINE) + NEWLINE,
    "utf8",
  );
}

/** Engine model messages matching writeToolCycleBranch. */
function toolCycleMessages(cycles: number): unknown[] {
  const messages: unknown[] = [
    { role: "system", content: "SYS_MARKER", timestamp: 1 },
    { role: "user", content: "USER_ONLY_MARKER", timestamp: BASE_TS },
  ];
  for (let index = 1; index <= cycles; index += 1) {
    const ts = BASE_TS + index * STEP;
    messages.push({
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "c" + String(index),
          name: "read",
          arguments: { path: "TOOL_CALL_" + String(index) + "_MARKER" },
        },
      ],
      timestamp: ts,
    });
    messages.push({
      role: "toolResult",
      toolCallId: "c" + String(index),
      toolName: "read",
      content: [
        { type: "text", text: "TOOL_RESULT_" + String(index) + "_MARKER" },
      ],
      timestamp: ts + 1,
    });
  }
  messages.push({
    role: "assistant",
    content: [{ type: "text", text: "FINAL_ANSWER_MARKER" }],
    timestamp: BASE_TS + (cycles + 1) * STEP,
  });
  return messages;
}
describe("smooth context freezing", () => {
  it("freezes the complete prefix past the trigger and keeps the last k turns", async () => {
    const setup = await harness();
    await setup.controller.start();
    const status = await setup.controller.prepareForTurn();

    expect(setup.calls.length).toBe(1);
    const snapshot = setup.calls[0]?.snapshot;
    expect(snapshot).toBeDefined();
    if (!snapshot) return;
    // Six turns, keep two: the first four are frozen, turns 5 and 6 stay.
    expect(snapshot.generation).toBe(1);
    expect(snapshot.phase).toBe("transition");
    expect(snapshot.cutoffTimestamp).toBe(cutoffAt(4));
    expect(snapshot.cutoffEntryId).toBe("u4");
    expect(snapshot.frozenTurns).toBe(4);
    expect(snapshot.retainedTurns).toBe(2);
    expect(snapshot.previousSummary).toBe("");
    expect(snapshot.entries.map((entry) => entry.id)).toEqual([
      "u0",
      "a0",
      "u1",
      "a1",
      "u2",
      "a2",
      "u3",
      "a3",
    ]);
    expect(snapshot.text).toContain("USER_0_MARKER");
    expect(snapshot.text).toContain("ANSWER_3_MARKER");
    expect(snapshot.text).not.toContain("USER_4_MARKER");
    expect(snapshot.estimate.estimated).toBe(true);
    expect(snapshot.hash.length).toBe(64);
    expect(status.pending).toBe(true);

    const triggered = eventsOf(setup.events, "triggered");
    expect(triggered.length).toBe(1);
    expect(triggered[0]?.cutoffTimestamp).toBe(cutoffAt(4));
    expect(triggered[0]?.source).toBe("prepare");

    setup.calls[0]?.resolve("SUMMARY_ONE");

    const idle = await setup.controller.waitForIdle();
    expect(idle.completedRounds).toBe(1);
    expect(idle.degraded).toBe(false);
    expect(idle.phase).toBe("transition");
    expect(idle.cutoffTimestamp).toBe(cutoffAt(4));
    expect(idle.pending).toBe(false);

    const state = await readState(idle.stateFile);
    expect(state.phase).toBe("transition");
    expect(state.cutoffTimestamp).toBe(cutoffAt(4));
    expect(String(state.summary)).toContain("SUMMARY_ONE");
    expect(state.sessionId).toBe(setup.sessionId);
    expect(state.cutoffEntryId).toBe("u4");

    const summarized = eventsOf(setup.events, "summarized");
    expect(summarized.length).toBe(1);
    expect(summarized[0]?.accumulated).toBe(false);
    expect(summarized[0]?.generation).toBe(1);
  });

  it("does not summarize below the trigger", async () => {
    const setup = await harness({ triggerTokens: 10_000 });
    await setup.controller.start();
    const status = await setup.controller.prepareForTurn();

    expect(setup.calls.length).toBe(0);
    expect(status.pending).toBe(false);
    expect(status.estimate.estimated).toBe(true);
    expect(status.estimate.tokens).toBeLessThan(10_000);
    expect(await exists(smoothStateFile(setup.dataDir, setup.sessionId))).toBe(
      false,
    );
    expect(eventsOf(setup.events, "skipped")[0]?.reason).toBe("below-trigger");
  });

  it("reports that the retained window already covers the transcript", async () => {
    const setup = await harness({ keepTurns: 4 });
    await writeBranch(setup.dataDir, setup.sessionId, setup.cwd, turnsOf(2));
    await setup.controller.onTurnSettled();

    expect(setup.calls.length).toBe(0);
    const skipped = eventsOf(setup.events, "skipped");
    expect(skipped[0]?.reason).toBe("retained-window-covers-transcript");
    expect(skipped[0]?.source).toBe("settled");
  });
});

describe("smooth tool-cycle segmentation", () => {
  it("segments one user turn into a segment per tool cycle and plans a round", async () => {
    const setup = await harness({ keepTurns: 2 });
    await writeToolCycleBranch(setup.dataDir, setup.sessionId, setup.cwd, 7);
    await setup.controller.start();
    const status = await setup.controller.prepareForTurn();

    // One user message and seven tool cycles. Without segmentation the branch
    // would be a single turn and no prefix could ever be frozen.
    expect(status.pending).toBe(true);
    expect(setup.calls.length).toBe(1);
    const snapshot = setup.calls[0]?.snapshot;
    expect(snapshot).toBeDefined();
    if (!snapshot) return;
    expect(snapshot.retainedTurns).toBe(2);
    expect(snapshot.frozenTurns).toBe(5);
    expect(snapshot.entries[0]?.id).toBe("u0");
    // The prefix ends on a result, so no call is separated from its answer.
    expect(snapshot.lastFrozenEntryId).toBe("t5");
    expect(snapshot.cutoffEntryId).toBe("a6");
    expect(snapshot.cutoffTimestamp).toBe(BASE_TS + 6 * STEP - 1);
    expect(snapshot.text).toContain("TOOL_RESULT_5_MARKER");
    expect(snapshot.text).not.toContain("TOOL_RESULT_6_MARKER");

    setup.calls[0]?.resolve("TOOL_CYCLE_SUMMARY_MARKER");
    const idle = await setup.controller.waitForIdle();
    expect(idle.degraded).toBe(false);
    const state = await readState(idle.stateFile);
    expect(state.cutoffTimestamp).toBe(BASE_TS + 6 * STEP - 1);

    // The generated projection segments the same transcript the same way.
    const handler = await loadProjectionExtension(idle.stateFile, 2);
    const projected =
      (await handler({ messages: toolCycleMessages(7) }))?.messages ?? [];
    const flat = JSON.stringify(projected);
    expect(flat).toContain("TOOL_CYCLE_SUMMARY_MARKER");
    expect(flat).not.toContain("USER_ONLY_MARKER");
    expect(flat).not.toContain("TOOL_RESULT_5_MARKER");
    expect(flat).not.toContain("TOOL_CALL_5_MARKER");
    for (const index of [6, 7]) {
      expect(flat).toContain("TOOL_CALL_" + String(index) + "_MARKER");
      expect(flat).toContain("TOOL_RESULT_" + String(index) + "_MARKER");
    }
    expect(flat).toContain("FINAL_ANSWER_MARKER");

    // Every retained result still follows the call it answers.
    const calls = new Set<string>();
    const orphans: string[] = [];
    for (const message of projected) {
      const record = message as { role?: string; content?: unknown };
      if (record.role === "assistant" && Array.isArray(record.content)) {
        for (const block of record.content) {
          const call = block as { type?: string; id?: unknown };
          if (call.type === "toolCall" && typeof call.id === "string")
            calls.add(call.id);
        }
      }
      const resultId = (message as { toolCallId?: unknown }).toolCallId;
      if (
        record.role === "toolResult" &&
        typeof resultId === "string" &&
        !calls.has(resultId)
      )
        orphans.push(resultId);
    }
    expect(orphans).toEqual([]);
  });
});
describe("smooth context round budget", () => {
  it("times out on a real timer, aborts the signal and gives the reason", async () => {
    const setup = await harness({ summaryTimeoutMs: 40 });
    await setup.controller.start();
    await setup.controller.prepareForTurn();
    expect(setup.calls.length).toBe(1);

    const status = await setup.controller.waitForIdle();

    expect(setup.calls[0]?.signal.aborted).toBe(true);
    expect(status.completedRounds).toBe(0);
    expect(status.degraded).toBe(true);
    expect(status.failure?.reason).toBe("timeout");
    expect(status.failure?.detail).toContain("40ms");
    const failed = eventsOf(setup.events, "failed");
    expect(failed.length).toBe(1);
    expect(failed[0]?.reason).toBe("timeout");
    expect(failed[0]?.degraded).toBe(true);
    expect(await exists(status.stateFile)).toBe(false);

    // The host decides what happens next; the controller does not retry.
    await setup.controller.prepareForTurn();
    expect(setup.calls.length).toBe(1);
    expect(eventsOf(setup.events, "skipped").at(-1)?.reason).toBe("degraded");
  });

  it("ignores a summary that lands after the timeout", async () => {
    const setup = await harness({ summaryTimeoutMs: 40 });
    await setup.controller.start();
    await setup.controller.prepareForTurn();
    await setup.controller.waitForIdle();

    setup.calls[0]?.resolve("LATE_SUMMARY_MARKER");
    await tick();
    await tick();

    const status = setup.controller.getStatus();
    expect(status.completedRounds).toBe(0);
    expect(status.summaryChars).toBe(0);
    expect(eventsOf(setup.events, "summarized").length).toBe(0);
    expect(await exists(status.stateFile)).toBe(false);
  });

  it("discards a result that belongs to a superseded generation", async () => {
    const setup = await harness({ summaryTimeoutMs: 40 });
    await setup.controller.start();
    await setup.controller.prepareForTurn();
    await setup.controller.waitForIdle();
    expect(setup.controller.getStatus().degraded).toBe(true);

    // The host re-arms and a newer round runs to completion.
    await setup.controller.start();
    await setup.controller.prepareForTurn();
    expect(setup.calls.length).toBe(2);
    expect(setup.calls[0]?.snapshot.generation).toBe(1);
    expect(setup.calls[1]?.snapshot.generation).toBe(2);
    setup.calls[1]?.resolve("SECOND_SUMMARY_MARKER");
    const idle = await setup.controller.waitForIdle();
    expect(idle.summaryChars).toBeGreaterThan(0);

    // The stale generation answers late and must change nothing.
    setup.calls[0]?.resolve("FIRST_SUMMARY_MARKER");
    await tick();
    await tick();

    const state = await readState(idle.stateFile);
    expect(String(state.summary)).toBe("SECOND_SUMMARY_MARKER");
    expect(state.generation).toBe(2);
  });

  it("refuses a merged summary above maxSummaryChars", async () => {
    const setup = await harness({ maxSummaryChars: 30 });
    await setup.controller.start();
    await setup.controller.prepareForTurn();
    setup.calls[0]?.resolve("X".repeat(80));
    const status = await setup.controller.waitForIdle();

    expect(status.completedRounds).toBe(0);
    expect(status.failure?.reason).toBe("summary-too-large");
    expect(status.degraded).toBe(true);
    expect(await exists(status.stateFile)).toBe(false);
  });

  it("keeps the published state when a later round fails", async () => {
    const setup = await harness();
    await setup.controller.start();
    await setup.controller.prepareForTurn();
    setup.calls[0]?.resolve("SUMMARY_ONE");
    const first = await setup.controller.waitForIdle();
    const published = await fs.readFile(first.stateFile, "utf8");

    // More turns arrive, the trigger fires again, and this round fails.
    await writeBranch(setup.dataDir, setup.sessionId, setup.cwd, turnsOf(10));
    await setup.controller.start();
    await setup.controller.onTurnSettled();
    expect(setup.calls.length).toBe(2);
    setup.calls[1]?.reject(new Error("provider refused"));
    const status = await setup.controller.waitForIdle();

    expect(status.completedRounds).toBe(1);
    expect(status.degraded).toBe(true);
    expect(status.failure?.reason).toBe("summarize-failed");
    expect(status.failure?.detail).toContain("provider refused");
    expect(status.cutoffTimestamp).toBe(cutoffAt(4));
    // Nothing was written: the earlier state file is byte-identical.
    expect(await fs.readFile(status.stateFile, "utf8")).toBe(published);
  });
});

describe("smooth context during a run", () => {
  it("starts with the size the model reports, and leaves the request whole meanwhile", async () => {
    const setup = await harness({ triggerTokens: 90_000 });
    await setup.controller.start();
    await setup.controller.onStep(89_999, 1);
    expect(setup.calls).toHaveLength(0);

    await setup.controller.onStep(90_000, 2);
    await setup.controller.onStep(95_000, 3);
    expect(setup.calls).toHaveLength(1);
    const { stateFile } = setup.controller.getStatus();
    expect(await readState(stateFile)).toMatchObject({
      summary: "",
      pending: { duringRun: true },
    });

    setup.calls[0]?.resolve("SUMMARY_MARKER");
    await setup.controller.waitForIdle();
    const state = await readState(stateFile);
    expect(state.summary).toBe("SUMMARY_MARKER");
    expect(state).not.toHaveProperty("pending");
  });

  it("does not count a request from before the last summary", async () => {
    let clock = 1_000;
    const setup = await harness({ triggerTokens: 90_000, now: () => clock });
    await setup.controller.start();
    await setup.controller.onStep(90_000, 900);
    clock = 2_000;
    setup.calls[0]?.resolve("SUMMARY_MARKER");
    await setup.controller.waitForIdle();

    await setup.controller.onStep(95_000, 1_999);
    expect(eventsOf(setup.events, "skipped")).toEqual([]);
    // Evaluated, but there is nothing new to summarize yet.
    await setup.controller.onStep(95_000, 2_001);
    expect(eventsOf(setup.events, "skipped").at(-1)?.reason).toBe(
      "prefix-unchanged",
    );
  });

  it("tries a failed summary again after a pause that doubles", async () => {
    let clock = 1_000;
    const setup = await harness({ now: () => clock, retryAfterMs: 60_000 });
    await setup.controller.start();
    const attempts = async (at: number) => {
      clock = at;
      await setup.controller.prepareForTurn();
      return setup.calls.length;
    };
    const fail = async () => {
      setup.calls.at(-1)?.reject(new Error("offline"));
      expect((await setup.controller.waitForIdle()).degraded).toBe(true);
    };

    expect(await attempts(1_000)).toBe(1);
    await fail();
    expect(await attempts(60_999)).toBe(1);
    expect(await attempts(61_000)).toBe(2);
    expect(setup.controller.getStatus().degraded).toBe(false);
    await fail();
    expect(await attempts(180_999)).toBe(2);
    expect(await attempts(181_000)).toBe(3);
    setup.calls.at(-1)?.resolve("SUMMARY_MARKER");
    expect(await setup.controller.waitForIdle()).toMatchObject({
      completedRounds: 1,
      degraded: false,
      failure: null,
    });
  });

  it("begins no round after it was stopped", async () => {
    const setup = await harness({ triggerTokens: 90_000 });
    await setup.controller.start();
    const step = setup.controller.onStep(90_000, 1);
    await setup.controller.stop();
    expect(setup.calls).toHaveLength(0);
    await step;
    expect(setup.calls).toHaveLength(0);
  });
});

describe("smooth context recovery", () => {
  it("resumes the published cutoff from the state file after a restart", async () => {
    const setup = await harness();
    await setup.controller.start();
    await setup.controller.prepareForTurn();
    setup.calls[0]?.resolve("SUMMARY_ONE");
    await setup.controller.waitForIdle();

    const restarted = new SmoothContextController({
      dataDir: setup.dataDir,
      sessionId: setup.sessionId,
      summarize: setup.summarize,
      keepTurns: 2,
      triggerTokens: 4,
      summaryTimeoutMs: 5_000,
      onEvent: (event) => {
        setup.events.push(event);
      },
    });
    controllers.push(restarted);
    const status = await restarted.start();

    expect(status.phase).toBe("transition");
    expect(status.cutoffTimestamp).toBe(cutoffAt(4));
    expect(status.summaryChars).toBe("SUMMARY_ONE".length);
    expect(status.completedRounds).toBe(0);
    const started = eventsOf(setup.events, "started");
    expect(started.at(-1)?.resumed).toBe(true);
  });

  it("fails closed rather than replacing an unreadable checkpoint", async () => {
    const setup = await harness();
    await fs.mkdir(path.dirname(setup.controller.getStatus().stateFile), {
      recursive: true,
    });
    await fs.writeFile(setup.controller.getStatus().stateFile, "{corrupt");
    const status = await setup.controller.start();
    expect(status.degraded).toBe(true);
    expect(status.failure?.reason).toBe("state-unreadable");
    await setup.controller.prepareForTurn();
    expect(setup.calls).toHaveLength(0);
    expect(await fs.readFile(status.stateFile, "utf8")).toBe("{corrupt");
  });

  it("summarizes only the uncovered turns and accumulates the previous summary", async () => {
    const setup = await harness();
    await setup.controller.start();
    await setup.controller.prepareForTurn();
    setup.calls[0]?.resolve("SUMMARY_ONE");
    await setup.controller.waitForIdle();

    await writeBranch(setup.dataDir, setup.sessionId, setup.cwd, turnsOf(8));
    await setup.controller.start();
    await setup.controller.onTurnSettled();

    expect(setup.calls.length).toBe(2);
    const second = setup.calls[1]?.snapshot;
    expect(second).toBeDefined();
    if (!second) return;
    // Only turns 5 and 6 are uncovered: 1-4 are already in the summary.
    expect(second.generation).toBe(2);
    expect(second.previousSummary).toBe("SUMMARY_ONE");
    expect(second.entries.map((entry) => entry.id)).toEqual([
      "u4",
      "a4",
      "u5",
      "a5",
    ]);
    expect(second.frozenTurns).toBe(2);
    expect(second.cutoffTimestamp).toBe(cutoffAt(6));

    setup.calls[1]?.resolve("SUMMARY_TWO");
    const idle = await setup.controller.waitForIdle();
    const state = await readState(idle.stateFile);

    const summary = String(state.summary);
    expect(summary).toContain("SUMMARY_ONE");
    expect(summary).toContain("SUMMARY_TWO");
    expect(summary.indexOf("SUMMARY_ONE")).toBeLessThan(
      summary.indexOf("SUMMARY_TWO"),
    );
    expect(summary).toContain(SMOOTH_SUMMARY_MERGE_SEPARATOR.trim());
    expect(state.cutoffTimestamp).toBe(cutoffAt(6));
    expect(eventsOf(setup.events, "summarized").at(-1)?.accumulated).toBe(true);
  });

  it("never puts messages appended after the cutoff into the summary", async () => {
    const setup = await harness();
    await setup.controller.start();
    await setup.controller.prepareForTurn();
    setup.calls[0]?.resolve("SUMMARY_ONE");
    await setup.controller.waitForIdle();

    await writeBranch(setup.dataDir, setup.sessionId, setup.cwd, turnsOf(10));
    await setup.controller.onTurnSettled();
    expect(setup.calls.length).toBe(2);
    const frozenCutoff = setup.calls[1]?.snapshot.cutoffTimestamp;
    expect(frozenCutoff).toBe(cutoffAt(8));

    // A turn arrives while the summary is still running.
    const late = turnsOf(1, 10);
    await writeBranch(setup.dataDir, setup.sessionId, setup.cwd, turnsOf(11));
    setup.calls[1]?.resolve("SUMMARY_LATE");
    const idle = await setup.controller.waitForIdle();
    const state = await readState(idle.stateFile);

    // The cutoff still names the turn that was the boundary when it was frozen,
    // so the turn appended afterwards stays verbatim.
    expect(state.cutoffTimestamp).toBe(cutoffAt(8));
    expect(String(state.summary)).not.toContain(late[0]?.user ?? "");
    // Two rounds ran: the first published a state, this one advanced it. The
    // second one revalidated the frozen prefix against the branch that already
    // contained the appended turn and published anyway.
    expect(idle.completedRounds).toBe(2);
    expect(eventsOf(setup.events, "summarized").length).toBe(2);
    expect(eventsOf(setup.events, "discarded").length).toBe(0);

    // The published cutoff is what the projection drives from: the appended
    // turn is carried verbatim, and nothing before the cutoff survives. The
    // appended turn lifts the unsummarized region to three turns, which is why
    // the wiring rule is windowTurns = keepTurns + 1: the projection keeps it
    // regardless, and the adapter preflight is what enforces the ceiling.
    const turns = turnsOf(11);
    const messages = messagesOf(turns);
    const handler = await loadProjectionExtension(idle.stateFile, 3);
    const projected = (await handler({ messages }))?.messages ?? [];
    const text = textOfMessages(projected);

    expect(text).toContain("SUMMARY_LATE");
    expect(text).toContain("USER_9_MARKER");
    expect(text).toContain("USER_10_MARKER");
    expect(text).toContain("ANSWER_10_MARKER");
    expect(text).not.toContain("USER_0_MARKER");
    expect(text).not.toContain("USER_7_MARKER");
  });
});

describe("smooth context session file discovery", () => {
  it("fails closed when the Engine session file was recorded in another cwd", async () => {
    const setup = await harness();
    // The transcript on disk was recorded in another root: Engine writes a new file
    // when it starts elsewhere, so this one is not this session's history.
    const controller = new SmoothContextController({
      dataDir: setup.dataDir,
      sessionId: setup.sessionId,
      summarize: setup.summarize,
      triggerTokens: 4,
      cwd: path.join(setup.dataDir, "other-root"),
      onEvent: (event) => {
        setup.events.push(event);
      },
    });
    controllers.push(controller);
    await controller.start();
    const status = await controller.prepareForTurn();

    expect(setup.calls.length).toBe(0);
    expect(status.pending).toBe(false);
    expect(status.sessionFile).toBeNull();
    expect(status.estimate.chars).toBe(0);
    expect(status.degraded).toBe(false);
    expect(status.lastSkip?.reason).toBe("session-file-unreadable");
    expect(status.lastSkip?.detail).toContain("other-root");
    expect(eventsOf(setup.events, "skipped").at(-1)?.reason).toBe(
      "session-file-unreadable",
    );
    expect(await exists(status.stateFile)).toBe(false);
  });

  it("fails closed when several Engine session files carry the same id", async () => {
    const setup = await harness();
    const otherRoot = path.join(setup.dataDir, "other-root");
    const otherTurns = turnsOf(6).map((turn) => ({
      ...turn,
      user: "OTHER_" + turn.user,
    }));
    await writeBranch(
      setup.dataDir,
      setup.sessionId,
      otherRoot,
      otherTurns,
      "1_" + setup.sessionId + ".jsonl",
    );

    await setup.controller.start();
    const status = await setup.controller.prepareForTurn();

    // Two transcripts claim the id and no project root was given, so the
    // controller refuses to choose instead of summarizing the wrong one.
    expect(setup.calls.length).toBe(0);
    expect(status.sessionFile).toBeNull();
    expect(status.lastSkip?.reason).toBe("session-file-unreadable");
    const detail = status.lastSkip?.detail ?? "";
    expect(detail).toContain("1_" + setup.sessionId + ".jsonl");
    expect(detail).toContain("+_" + setup.sessionId + ".jsonl");
  });

  it("resolves the ambiguity with the project root", async () => {
    const setup = await harness();
    const otherRoot = path.join(setup.dataDir, "other-root");
    const otherTurns = turnsOf(6).map((turn) => ({
      ...turn,
      user: "OTHER_" + turn.user,
    }));
    await writeBranch(
      setup.dataDir,
      setup.sessionId,
      otherRoot,
      otherTurns,
      "1_" + setup.sessionId + ".jsonl",
    );
    const controller = new SmoothContextController({
      dataDir: setup.dataDir,
      sessionId: setup.sessionId,
      summarize: setup.summarize,
      triggerTokens: 4,
      cwd: otherRoot,
      onEvent: (event) => {
        setup.events.push(event);
      },
    });
    controllers.push(controller);
    await controller.start();
    const status = await controller.prepareForTurn();

    expect(status.sessionFile).toContain("1_" + setup.sessionId + ".jsonl");
    expect(setup.calls.length).toBe(1);
    // The right file was summarized: its markers, not the other file's.
    expect(setup.calls[0]?.snapshot.text).toContain("OTHER_USER_0_MARKER");
  });
});

describe("smooth context trigger budget", () => {
  it("reads a dynamic trigger budget on every evaluation", async () => {
    let budget = 100_000;
    const setup = await harness({ triggerTokens: () => budget });
    await setup.controller.start();
    await setup.controller.prepareForTurn();

    expect(setup.calls.length).toBe(0);
    expect(setup.controller.getStatus().triggerTokens).toBe(100_000);
    expect(eventsOf(setup.events, "skipped").at(-1)?.reason).toBe(
      "below-trigger",
    );

    // The host switches to a smaller model: the next evaluation follows it.
    budget = 40;
    const status = await setup.controller.prepareForTurn();
    expect(setup.calls.length).toBe(1);
    expect(status.triggerTokens).toBe(40);
    expect(status.pending).toBe(true);
  });

  it("derives a conservative budget from a small context window", async () => {
    const setup = await harness({
      triggerTokens: undefined,
      contextWindow: 32_000,
    });
    await setup.controller.start();
    const status = await setup.controller.prepareForTurn();

    expect(setup.calls.length).toBe(0);
    // (32000 - 8192) * 0.6, and the estimate never reaches it on this branch.
    expect(status.triggerTokens).toBe(Math.floor((32_000 - 8_192) * 0.6));
    expect(status.estimate.estimated).toBe(true);
    expect(eventsOf(setup.events, "skipped").at(-1)?.reason).toBe(
      "below-trigger",
    );
  });

  it("reports an unusable budget instead of planning a round", async () => {
    const setup = await harness({ triggerTokens: () => Number.NaN });
    await setup.controller.start();
    const status = await setup.controller.prepareForTurn();

    expect(setup.calls.length).toBe(0);
    expect(status.failure?.reason).toBe("trigger-unavailable");
    expect(status.degraded).toBe(false);
    expect(await exists(status.stateFile)).toBe(false);
  });
});

describe("smooth context integration", () => {
  it("keeps a tool call and its result on the same side of the cutoff", async () => {
    const setup = await harness({ keepTurns: 1 });
    await writeToolBranch(setup.dataDir, setup.sessionId, setup.cwd);
    await setup.controller.start();
    await setup.controller.onTurnSettled();

    expect(setup.calls.length).toBe(1);
    const snapshot = setup.calls[0]?.snapshot;
    expect(snapshot).toBeDefined();
    if (!snapshot) return;
    // Freezing turn 1 alone would leave its tool call without the result that
    // lands in turn 2, so the turn is retained as well.
    expect(snapshot.cutoffTimestamp).toBe(BASE_TS + 100 - 1);
    expect(snapshot.cutoffEntryId).toBe("u1");
    expect(snapshot.entries.map((entry) => entry.id)).toEqual(["u0", "a0"]);
    expect(snapshot.frozenTurns).toBe(1);
    expect(snapshot.retainedTurns).toBe(2);
    expect(snapshot.entries.flatMap((entry) => entry.toolCallIds)).toEqual([]);

    setup.calls[0]?.resolve("TOOL_SUMMARY_MARKER");
    const idle = await setup.controller.waitForIdle();
    expect(idle.completedRounds).toBe(1);

    const handler = await loadProjectionExtension(idle.stateFile, 2);
    const projected =
      (await handler({ messages: toolMessages() }))?.messages ?? [];
    const text = textOfMessages(projected);

    expect(text).toContain("TOOL_SUMMARY_MARKER");
    expect(text).toContain("USER_1_MARKER");
    expect(text).toContain("TOOL_RESULT_MARKER");
    expect(text).toContain("ANSWER_3_MARKER");
    expect(text).not.toContain("USER_0_MARKER");
    // The call and its result live in the same request: a tool call block
    // carries an id rather than text, so it is checked on the raw message.
    expect(mentions(projected, "c1")).toBe(true);
    expect(
      projected.some(
        (message) => (message as { toolCallId?: unknown }).toolCallId === "c1",
      ),
    ).toBe(true);
  });

  it("duplicates rather than drops when several turns share a millisecond", async () => {
    const turns: Turn[] = [
      { user: "USER_0_MARKER", assistant: "ANSWER_0_MARKER", ts: BASE_TS },
      { user: "USER_1_MARKER", assistant: "ANSWER_1_MARKER", ts: BASE_TS + 18 },
      { user: "USER_2_MARKER", assistant: "ANSWER_2_MARKER", ts: BASE_TS + 20 },
    ];
    const setup = await harness({ keepTurns: 1 });
    await writeBranch(setup.dataDir, setup.sessionId, setup.cwd, turns);
    await setup.controller.start();
    await setup.controller.onTurnSettled();

    const snapshot = setup.calls[0]?.snapshot;
    expect(snapshot).toBeDefined();
    if (!snapshot) return;
    // ANSWER_1 carries the exact millisecond a naive boundary would name; the
    // controller stays one millisecond below it, and ANSWER_1 is in the prefix,
    // so no message can be both summarized and claimed as dropped by accident.
    expect(snapshot.cutoffTimestamp).toBe(BASE_TS + 19);
    expect(snapshot.entries.map((entry) => entry.id)).toEqual([
      "u0",
      "a0",
      "u1",
      "a1",
    ]);

    setup.calls[0]?.resolve("SAME_MS_SUMMARY_MARKER");
    const idle = await setup.controller.waitForIdle();
    expect(idle.completedRounds).toBe(1);

    const handler = await loadProjectionExtension(idle.stateFile, 3);
    const projected =
      (await handler({ messages: messagesOf(turns) }))?.messages ?? [];
    const text = textOfMessages(projected);

    expect(text).toContain("SAME_MS_SUMMARY_MARKER");
    // The unsummarized tail stays whole: a turn is kept entirely or dropped
    // entirely, never cut in half at an equal millisecond.
    expect(text).toContain("USER_1_MARKER");
    expect(text).toContain("ANSWER_1_MARKER");
    expect(text).toContain("USER_2_MARKER");
    expect(text).toContain("ANSWER_2_MARKER");
    // ANSWER_1 is already represented by the summary and is carried verbatim
    // anyway: a duplicate, never a loss.
    expect(text).not.toContain("USER_0_MARKER");
    expect(text).not.toContain("ANSWER_0_MARKER");
  });

  it("closes the coverage gap left by a turn that keeps emitting after the cutoff", async () => {
    // Turn 1 starts before the covered cutoff and answers inside the newly
    // covered range: a turn-aligned prefix would leave that answer covered by
    // neither the old summary nor the new one, so the prefix start moves back.
    const entries: SmoothBranchEntry[] = [
      smoothEntry({ id: "u0", role: "user", timestamp: 1_000, text: "a" }),
      smoothEntry({ id: "a0", role: "assistant", timestamp: 1_001, text: "b" }),
      smoothEntry({ id: "u1", role: "user", timestamp: 1_050, text: "c" }),
      smoothEntry({
        id: "a1",
        role: "assistant",
        timestamp: 1_101,
        toolCallIds: ["c1"],
      }),
      smoothEntry({ id: "u2", role: "user", timestamp: 1_200, text: "d" }),
      smoothEntry({ id: "a2", role: "assistant", timestamp: 1_201, text: "e" }),
      smoothEntry({
        id: "t1",
        role: "toolResult",
        timestamp: 1_300,
        toolResultId: "c1",
      }),
      smoothEntry({ id: "a3", role: "assistant", timestamp: 1_301, text: "f" }),
      smoothEntry({ id: "u4", role: "user", timestamp: 1_400, text: "g" }),
      smoothEntry({ id: "a4", role: "assistant", timestamp: 1_401, text: "h" }),
    ];
    const covered = 1_100;
    const decision = planSmoothRound({
      entries,
      keepTurns: 1,
      coveredCutoff: covered,
    });

    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    // a1 answers after the covered cutoff, so it is part of this round.
    expect(decision.plan.frozen[0]?.id).toBe("a1");
    expect(decision.plan.cutoffEntryId).toBe("u4");
    expect(decision.plan.cutoffTimestamp).toBe(1_400 - 1);
    // The closure keeps its promise: everything the new cutoff may drop is
    // covered by the previous summary or sits inside the prefix.
    const frozenIds = new Set(decision.plan.frozen.map((entry) => entry.id));
    for (const entry of entries) {
      if (
        entry.timestamp === null ||
        entry.timestamp > decision.plan.cutoffTimestamp
      )
        continue;
      expect(frozenIds.has(entry.id) || entry.timestamp <= covered).toBe(true);
    }
  });
});

describe("smooth context staleness", () => {
  it("discards a summary whose frozen prefix changed while it ran", async () => {
    const setup = await harness();
    await setup.controller.start();
    await setup.controller.prepareForTurn();
    expect(setup.calls.length).toBe(1);

    // The branch is rewritten underneath the round: same ids, new content.
    const rewritten = turnsOf(6);
    const edited = rewritten[1];
    if (edited) rewritten[1] = { ...edited, assistant: "REWRITTEN_ANSWER" };
    await writeBranch(setup.dataDir, setup.sessionId, setup.cwd, rewritten);

    setup.calls[0]?.resolve("SUMMARY_ONE");
    const status = await setup.controller.waitForIdle();

    expect(status.completedRounds).toBe(0);
    expect(status.degraded).toBe(false);
    expect(await exists(status.stateFile)).toBe(false);
    const discarded = eventsOf(setup.events, "discarded");
    expect(discarded.length).toBe(1);
    expect(discarded[0]?.reason).toBe("stale-result");
    expect(discarded[0]?.detail).toContain("changed");
    expect(eventsOf(setup.events, "summarized").length).toBe(0);
  });
});

describe("smooth context cancellation", () => {
  /** A summarizer that rejects with its own cancellation error on abort. */
  function abortingSummarizer(): {
    summarize: SmoothSummarizer;
    signals: AbortSignal[];
  } {
    const signals: AbortSignal[] = [];
    const summarize: SmoothSummarizer = (_snapshot, signal) =>
      new Promise<string>((_resolve, reject) => {
        signals.push(signal);
        signal.addEventListener(
          "abort",
          () => reject(new Error("This operation was aborted")),
          { once: true },
        );
      });
    return { summarize, signals };
  }

  it("treats a summarizer cancellation on stop as a cancellation, not a failure", async () => {
    const fake = abortingSummarizer();
    const setup = await harness({ summarize: fake.summarize });
    await setup.controller.start();
    await setup.controller.prepareForTurn();
    expect(fake.signals.length).toBe(1);

    await setup.controller.stop();

    const status = setup.controller.getStatus();
    expect(fake.signals[0]?.aborted).toBe(true);
    expect(status.stopped).toBe(true);
    expect(status.pending).toBe(false);
    expect(status.degraded).toBe(false);
    expect(status.failure).toBeNull();
    expect(eventsOf(setup.events, "failed").length).toBe(0);
    expect(eventsOf(setup.events, "summarized").length).toBe(0);
    // The cancellation stays visible, it is just not a failure.
    const discarded = eventsOf(setup.events, "discarded");
    expect(discarded.length).toBe(1);
    expect(discarded[0]?.reason).toBe("cancelled");
    expect(await exists(status.stateFile)).toBe(false);
  });

  it("does not degrade when a failure lands in the same tick as stop", async () => {
    const setup = await harness();
    await setup.controller.start();
    await setup.controller.prepareForTurn();
    expect(setup.calls.length).toBe(1);

    // The summarizer fails and the host stops in the same tick: the failure is
    // already settled but has not been delivered yet, so the stop must win.
    setup.calls[0]?.reject(new Error("provider closed the stream"));
    const stopping = setup.controller.stop();
    await stopping;

    const status = setup.controller.getStatus();
    expect(status.degraded).toBe(false);
    expect(status.failure).toBeNull();
    expect(eventsOf(setup.events, "failed").length).toBe(0);
    const discarded = eventsOf(setup.events, "discarded");
    expect(discarded.length).toBe(1);
    expect(discarded[0]?.reason).toBe("cancelled");
    expect(await exists(status.stateFile)).toBe(false);
  });
});

describe("smooth context stop", () => {
  it("aborts the in-flight round, writes nothing and re-arms on start", async () => {
    const setup = await harness();
    await setup.controller.start();
    await setup.controller.prepareForTurn();
    expect(setup.calls.length).toBe(1);

    await setup.controller.stop();

    expect(setup.calls[0]?.signal.aborted).toBe(true);
    expect(setup.controller.getStatus().stopped).toBe(true);
    expect(await exists(setup.controller.getStatus().stateFile)).toBe(false);
    expect(eventsOf(setup.events, "summarized").length).toBe(0);
    expect(eventsOf(setup.events, "stopped")[0]?.pending).toBe(true);
    // stop() is idempotent.
    await setup.controller.stop();

    await setup.controller.prepareForTurn();
    expect(setup.calls.length).toBe(1);
    expect(eventsOf(setup.events, "skipped").at(-1)?.reason).toBe("stopped");

    const status = await setup.controller.start();
    expect(status.stopped).toBe(false);
    await setup.controller.prepareForTurn();
    expect(setup.calls.length).toBe(2);
    setup.calls[1]?.resolve("SUMMARY_AFTER_RESTART");
    const idle = await setup.controller.waitForIdle();
    expect(idle.completedRounds).toBe(1);
    expect(String((await readState(idle.stateFile)).summary)).toContain(
      "SUMMARY_AFTER_RESTART",
    );
  });
});

describe("smooth plan", () => {
  function entry(partial: Partial<SmoothBranchEntry>): SmoothBranchEntry {
    const text = partial.text ?? "";
    return {
      id: partial.id ?? "id",
      type: partial.type ?? "message",
      role: partial.role ?? "user",
      timestamp: partial.timestamp ?? null,
      text,
      chars: partial.chars ?? text.length,
      toolCallIds: partial.toolCallIds ?? [],
      toolResultId: partial.toolResultId ?? null,
    };
  }

  it("keeps a tool call and its result on the same side of the cutoff", () => {
    const entries = [
      entry({ id: "u0", role: "user", timestamp: 100, text: "first" }),
      entry({ id: "a0", role: "assistant", timestamp: 101, text: "ok" }),
      entry({ id: "u1", role: "user", timestamp: 200, text: "run it" }),
      entry({
        id: "a1",
        role: "assistant",
        timestamp: 201,
        toolCallIds: ["c1"],
      }),
      entry({ id: "u2", role: "user", timestamp: 300, text: "meanwhile" }),
      entry({
        id: "t1",
        role: "toolResult",
        timestamp: 301,
        toolResultId: "c1",
      }),
      entry({ id: "a2", role: "assistant", timestamp: 302, text: "done" }),
    ];

    // keepTurns 1 would freeze turns 1 and 2 and split c1 from its result, so
    // the planner retains the turn that made the call as well.
    const decision = planSmoothRound({
      entries,
      keepTurns: 1,
      coveredCutoff: null,
    });

    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    // Exclusive boundary: one millisecond below the oldest kept message.
    expect(decision.plan.cutoffTimestamp).toBe(200 - 1);
    expect(decision.plan.cutoffEntryId).toBe("u1");
    expect(decision.plan.frozen.map((item) => item.id)).toEqual(["u0", "a0"]);
    expect(decision.plan.frozenTurns).toBe(1);
    expect(decision.plan.retainedTurns).toBe(2);
    const frozenIds = new Set(decision.plan.frozen.map((item) => item.id));
    const calls = decision.plan.frozen.flatMap((item) => item.toolCallIds);
    expect(calls).toEqual([]);
    expect(frozenIds.has("t1")).toBe(false);
  });

  it("explains why a branch cannot be frozen", () => {
    const short = planSmoothRound({
      entries: [entry({ id: "u0", role: "user", timestamp: 100, text: "x" })],
      keepTurns: 2,
      coveredCutoff: null,
    });
    expect(short.ok).toBe(false);
    if (!short.ok)
      expect(short.reason).toBe("retained-window-covers-transcript");

    const covered = planSmoothRound({
      entries: [
        entry({ id: "u0", role: "user", timestamp: 100, text: "x" }),
        entry({ id: "u1", role: "user", timestamp: 200, text: "y" }),
        entry({ id: "u2", role: "user", timestamp: 300, text: "z" }),
      ],
      keepTurns: 1,
      coveredCutoff: 300,
    });
    expect(covered.ok).toBe(false);
    if (!covered.ok) expect(covered.reason).toBe("prefix-unchanged");

    const untimed = planSmoothRound({
      entries: [
        entry({ id: "u0", role: "user", timestamp: null, text: "x" }),
        entry({ id: "u1", role: "user", timestamp: null, text: "y" }),
        entry({ id: "u2", role: "user", timestamp: null, text: "z" }),
      ],
      keepTurns: 1,
      coveredCutoff: null,
    });
    expect(untimed.ok).toBe(false);
    if (!untimed.ok)
      expect(untimed.reason).toBe("cutoff-timestamp-unavailable");
  });

  it("merges summaries losslessly and estimates tokens with chars/4", () => {
    expect(mergeSmoothSummaries("", "second")).toBe("second");
    expect(mergeSmoothSummaries("first", "  ")).toBe("first");
    const merged = mergeSmoothSummaries("first", "second");
    expect(merged).toContain("first");
    expect(merged).toContain("second");
    expect(merged.indexOf("first")).toBeLessThan(merged.indexOf("second"));
    // The projection scrubs tag-shaped text out of a summary.
    expect(merged.includes("<")).toBe(false);

    expect(estimateSmoothTokens(0)).toBe(0);
    expect(estimateSmoothTokens(1)).toBe(1);
    expect(estimateSmoothTokens(4)).toBe(1);
    expect(estimateSmoothTokens(5)).toBe(2);
  });
});

describe("smooth pending transition", () => {
  it("publishes a provisional window while the round is still summarizing", async () => {
    const setup = await harness({ keepTurns: 1 });
    await writeBranch(setup.dataDir, setup.sessionId, setup.cwd, turnsOf(4));
    await setup.controller.start();
    const status = await setup.controller.prepareForTurn();

    expect(setup.calls.length).toBe(1);
    expect(status.pending).toBe(true);
    expect(status.pendingEpoch).toBe(1);
    expect(status.pendingUntil).toBeGreaterThan(Date.now());

    const state = await readState(status.stateFile);
    const pending = state.pending as Record<string, unknown> | undefined;
    expect(pending).toBeDefined();
    expect(pending?.epoch).toBe(1);
    expect(pending?.windowTurns).toBe(1);
    expect(pending?.cutoffTimestamp).toBe(cutoffAt(3));
    expect(pending?.cutoffEntryId).toBe("u3");
    // The checkpoint is still the previous one: nothing claims coverage yet.
    expect(state.summary).toBe("");
    expect(state.cutoffTimestamp).toBeUndefined();

    const triggered = eventsOf(setup.events, "triggered");
    expect(triggered[0]?.pendingPublished).toBe(true);
    expect(triggered[0]?.pendingUntil).toBe(pending?.deadline);

    setup.calls[0]?.resolve("PENDING_SUMMARY_MARKER");
    const idle = await setup.controller.waitForIdle();
    expect(idle.pendingUntil).toBeNull();
    const published = await readState(idle.stateFile);
    expect(published.pending).toBeUndefined();
    expect(String(published.summary)).toContain("PENDING_SUMMARY_MARKER");
    expect(published.cutoffTimestamp).toBe(cutoffAt(3));
  });

  it("releases the provisional window when the round fails, keeping the frozen prefix", async () => {
    const setup = await harness({ keepTurns: 1 });
    await writeBranch(setup.dataDir, setup.sessionId, setup.cwd, turnsOf(4));
    await setup.controller.start();
    await setup.controller.prepareForTurn();
    const stateFile = smoothStateFile(setup.dataDir, setup.sessionId);
    expect((await readState(stateFile)).pending).toBeDefined();

    setup.calls[0]?.reject(new Error("summarizer exploded"));
    const idle = await setup.controller.waitForIdle();

    expect(idle.degraded).toBe(true);
    expect(idle.pendingUntil).toBeNull();
    expect(eventsOf(setup.events, "failed")[0]?.reason).toBe(
      "summarize-failed",
    );
    // Nothing was ever covered, so the honest state is "no checkpoint yet" and
    // the frozen prefix is part of the request again.
    expect(await exists(stateFile)).toBe(false);
  });

  it("releases a provisional window left behind by a dead process on start", async () => {
    const setup = await harness({ keepTurns: 1 });
    await writeBranch(setup.dataDir, setup.sessionId, setup.cwd, turnsOf(4));
    const stateFile = smoothStateFile(setup.dataDir, setup.sessionId);
    await fs.mkdir(path.dirname(stateFile), { recursive: true });
    await fs.writeFile(
      stateFile,
      JSON.stringify({
        phase: "transition",
        summary: "CHECKPOINT_MARKER",
        cutoffTimestamp: cutoffAt(2),
        sessionId: setup.sessionId,
        cutoffEntryId: "u2",
        generation: 4,
        updatedAt: new Date(0).toISOString(),
        pending: {
          epoch: 5,
          cutoffTimestamp: cutoffAt(3),
          windowTurns: 1,
          cutoffEntryId: "u3",
          startedAt: 0,
          deadline: Date.now() + 600_000,
        },
      }),
      "utf8",
    );

    await setup.controller.start();

    const state = await readState(stateFile);
    expect(state.pending).toBeUndefined();
    expect(String(state.summary)).toContain("CHECKPOINT_MARKER");
    expect(state.cutoffTimestamp).toBe(cutoffAt(2));
  });

  it("discards a publish that arrives after a newer generation", async () => {
    const setup = await harness({ keepTurns: 1 });
    await writeBranch(setup.dataDir, setup.sessionId, setup.cwd, turnsOf(4));
    await setup.controller.start();
    await setup.controller.prepareForTurn();
    const stateFile = smoothStateFile(setup.dataDir, setup.sessionId);

    // A newer round published while this one was still summarizing.
    await fs.writeFile(
      stateFile,
      JSON.stringify({
        phase: "transition",
        summary: "NEWER_GENERATION_MARKER",
        cutoffTimestamp: cutoffAt(3),
        sessionId: setup.sessionId,
        generation: 9,
        updatedAt: new Date(0).toISOString(),
      }),
      "utf8",
    );
    setup.calls[0]?.resolve("LATE_SUMMARY_MARKER");
    await setup.controller.waitForIdle();

    const state = await readState(stateFile);
    expect(String(state.summary)).toContain("NEWER_GENERATION_MARKER");
    expect(String(state.summary)).not.toContain("LATE_SUMMARY_MARKER");
    const discarded = eventsOf(setup.events, "discarded");
    expect(
      discarded.some((event) => event.detail.includes("newer generation")),
    ).toBe(true);
  });
});

describe("smooth front-stage switch", () => {
  it("starts a real turn on the provisional window while the round is blocked", async () => {
    const dataDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-smooth-live-"),
    );
    roots.push(dataDir);
    const projectRoot = path.join(dataDir, "project");
    await fs.mkdir(projectRoot, { recursive: true });
    const sessionId = "sess_front_stage";
    const stateFile = smoothStateFile(dataDir, sessionId);
    const sessionDir = path.join(dataDir, "engine", sessionId, "sessions");

    const requests: string[] = [];
    const server = http.createServer((request, response) => {
      if (!request.url?.endsWith("/chat/completions")) {
        response.writeHead(404);
        response.end();
        return;
      }
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        requests.push(Buffer.concat(chunks).toString("utf8"));
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(
          "data: " +
            JSON.stringify({
              choices: [{ delta: { content: "ack" }, finish_reason: "stop" }],
            }) +
            NEWLINE +
            NEWLINE +
            "data: [DONE]" +
            NEWLINE +
            NEWLINE,
        );
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address !== "object")
      throw new Error("fixture provider did not bind");

    const adapter = new EngineAdapter({
      projectRoot,
      engineRoot: path.resolve("engine"),
      model: {
        protocol: "openai-chat",
        baseUrl: "http://127.0.0.1:" + String(address.port) + "/v1",
        modelId: "fixture",
        apiKey: "fixture",
      },
      sessionDir,
      sessionId,
      persistSession: true,
      approveProject: true,
      smoothProjection: {
        stateFile,
        contextWindow: 128_000,
        outputReserve: 8_192,
        // keepTurns plus the turns that arrive between two publishes: the
        // ceiling is a refusal limit, so it has to cover the slack rather than
        // let the gate fail every turn.
        windowTurns: 3,
      },
    });
    adapters.push(adapter);

    const fake = fakeSummarizer();
    const events: SmoothContextEvent[] = [];
    const controller = new SmoothContextController({
      dataDir,
      sessionId,
      cwd: projectRoot,
      summarize: fake.summarize,
      keepTurns: 1,
      triggerTokens: 4,
      summaryTimeoutMs: 60_000,
      onEvent: (event) => {
        events.push(event);
      },
    });
    controllers.push(controller);
    await controller.start();

    const first = await adapter.run({
      message: "FIRST_TURN_MARKER",
      timeoutMs: 60_000,
    });
    expect(first.accepted, first.error).toBe(true);
    const second = await adapter.run({
      message: "SECOND_TURN_MARKER",
      timeoutMs: 60_000,
    });
    expect(second.accepted, second.error).toBe(true);

    // The round freezes the first turn and blocks inside the summarizer.
    await controller.prepareForTurn();
    expect(fake.calls.length).toBe(1);
    expect((await readState(stateFile)).pending).toBeDefined();

    // The foreground turn runs anyway, on the provisional window.
    const sentBefore = requests.length;
    const third = await adapter.run({
      message: "THIRD_TURN_MARKER",
      timeoutMs: 60_000,
    });
    expect(third.accepted, third.error).toBe(true);
    expect(third.settled, third.error).toBe(true);
    const projected = requests
      .slice(sentBefore)
      .find((body) => body.includes("THIRD_TURN_MARKER"));
    expect(projected, "the provider saw the third prompt").toBeDefined();
    expect(projected).toContain("frozen for summarization");
    expect(projected).toContain("SECOND_TURN_MARKER");
    expect(projected).not.toContain("FIRST_TURN_MARKER");

    // The summary lands, the window closes and the frozen prefix is covered.
    fake.calls[0]?.resolve("FRONT_STAGE_SUMMARY_MARKER");
    const idle = await controller.waitForIdle();
    expect(idle.completedRounds).toBe(1);
    const state = await readState(stateFile);
    expect(state.pending).toBeUndefined();
    expect(String(state.summary)).toContain("FRONT_STAGE_SUMMARY_MARKER");

    const settledBefore = requests.length;
    const fourth = await adapter.run({
      message: "FOURTH_TURN_MARKER",
      timeoutMs: 60_000,
    });
    expect(fourth.accepted, fourth.error).toBe(true);
    const afterSummary = requests
      .slice(settledBefore)
      .find((body) => body.includes("FOURTH_TURN_MARKER"));
    expect(afterSummary, "the provider saw the fourth prompt").toBeDefined();
    expect(afterSummary).toContain("FRONT_STAGE_SUMMARY_MARKER");
    expect(afterSummary).not.toContain("FIRST_TURN_MARKER");
    expect(afterSummary).toContain("SECOND_TURN_MARKER");
  }, 180_000);
});
describe("smooth state file contract", () => {
  it("drives the projection extension the parallel implementation generates", async () => {
    const setup = await harness({ keepTurns: 1 });
    await writeBranch(setup.dataDir, setup.sessionId, setup.cwd, turnsOf(4));
    await setup.controller.start();
    await setup.controller.onTurnSettled();
    expect(setup.calls.length).toBe(1);
    setup.calls[0]?.resolve("CONTRACT_SUMMARY_MARKER");
    const idle = await setup.controller.waitForIdle();
    expect(idle.cutoffTimestamp).toBe(cutoffAt(3));

    // A turn that arrives after the cutoff must survive the projection.
    const turns = [...turnsOf(4), ...turnsOf(1, 4)];
    const messages: unknown[] = [
      { role: "system", content: "SYS_MARKER", timestamp: 1 },
    ];
    for (const turn of turns) {
      messages.push({ role: "user", content: turn.user, timestamp: turn.ts });
      messages.push({
        role: "assistant",
        content: [{ type: "text", text: turn.assistant }],
        timestamp: turn.ts + 1,
      });
    }

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-smooth-ext-"));
    roots.push(dir);
    const file = path.join(dir, SMOOTH_PROJECTION_EXTENSION_FILE);
    await fs.writeFile(
      file,
      buildSmoothProjectionExtension({
        stateFile: idle.stateFile,
        contextWindow: 128_000,
        outputReserve: 8_192,
        // The controller keeps one turn and the projection refuses above its
        // ceiling; the second turn is the one appended after the cutoff.
        windowTurns: 2,
      }),
      "utf8",
    );
    const handlers = new Map<
      string,
      (event: {
        messages: unknown[];
      }) => Promise<{ messages?: unknown[] } | undefined>
    >();
    const loaded = (await import(
      pathToFileURL(file).href + "?case=smooth-context-contract"
    )) as { default: (host: unknown) => void };
    loaded.default({
      on: (name: string, handler: never) => {
        handlers.set(name, handler);
        return () => {};
      },
    });
    const handler = handlers.get("context_with_system");
    expect(handler).toBeDefined();
    if (!handler) return;

    const projected = (await handler({ messages }))?.messages ?? [];
    expect(projected.length).toBeGreaterThan(0);
    expect((projected[0] as { role?: string }).role).toBe("system");
    const text = projected
      .map((message) => {
        const content = (message as { content?: unknown }).content;
        if (typeof content === "string") return content;
        if (!Array.isArray(content)) return "";
        return content
          .map((block) =>
            typeof (block as { text?: unknown }).text === "string"
              ? String((block as { text: string }).text)
              : "",
          )
          .join("");
      })
      .join(NEWLINE);
    expect(text).toContain("SYS_MARKER");
    expect(text).toContain("CONTRACT_SUMMARY_MARKER");
    expect(text).toContain('phase="transition"');
    expect(text).toContain(
      'cutoff-timestamp="' + String(idle.cutoffTimestamp) + '"',
    );
    // Everything before the cutoff is represented by the summary alone.
    expect(text).toContain("USER_3_MARKER");
    expect(text).toContain("USER_4_MARKER");
    expect(text).not.toContain("USER_0_MARKER");
    expect(text).not.toContain("USER_2_MARKER");
  });

  it("rejects unusable options before any round runs", () => {
    const base = {
      dataDir: os.tmpdir(),
      sessionId: "s",
      summarize: () => Promise.resolve("x"),
      triggerTokens: 4,
    };
    expect(
      () => new SmoothContextController({ ...base, sessionId: "../escape" }),
    ).toThrow(/sessionId/);
    expect(
      () => new SmoothContextController({ ...base, keepTurns: 0 }),
    ).toThrow(/keepTurns/);
    expect(
      () => new SmoothContextController({ ...base, triggerTokens: 0 }),
    ).toThrow(/triggerTokens/);
    expect(
      () =>
        new SmoothContextController({
          ...base,
          triggerTokens: () => -1,
          contextWindow: 1_000,
        }),
    ).not.toThrow();
    expect(
      () => new SmoothContextController({ ...base, summaryTimeoutMs: -1 }),
    ).toThrow(/summaryTimeoutMs/);
    expect(
      () =>
        new SmoothContextController({
          dataDir: os.tmpdir(),
          sessionId: "s",
          summarize: undefined as unknown as SmoothSummarizer,
          triggerTokens: 4,
        }),
    ).toThrow(/summarize/);
  });

  it("requires a trigger budget instead of assuming one", () => {
    const base = {
      dataDir: os.tmpdir(),
      sessionId: "s",
      summarize: () => Promise.resolve("x"),
    };
    // The type already forbids a controller without a budget; the runtime guard
    // covers JavaScript callers. No fixed default: a budget that is safe for one
    // model is wrong for another.
    const untyped = base as unknown as SmoothContextOptions;
    expect(() => new SmoothContextController(untyped)).toThrow(
      /triggerTokens or contextWindow/,
    );
    expect(
      () => new SmoothContextController({ ...base, contextWindow: 0 }),
    ).toThrow(/contextWindow/);
    expect(
      () =>
        new SmoothContextController({
          ...base,
          contextWindow: 8_000,
          outputReserve: 8_000,
        }),
    ).toThrow(/outputReserve/);
    expect(
      () =>
        new SmoothContextController({
          ...base,
          contextWindow: 20_000,
          triggerRatio: 1,
        }),
    ).toThrow(/triggerRatio/);
  });
});
