import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";
import {
  buildSmoothProjectionExtension,
  SMOOTH_PROJECTION_EXTENSION_FILE,
  validateSmoothProjectionOptions,
} from "../src/runtime/smooth-projection.js";

const roots: string[] = [];
const adapters: EngineAdapter[] = [];
const servers: http.Server[] = [];
let importCounter = 0;

afterEach(async () => {
  for (const adapter of adapters.splice(0)) await adapter.dispose();
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  vi.restoreAllMocks();
});

type ContextHandler = (
  event: { type: string; messages: unknown[] },
  context?: { signal?: AbortSignal },
) => Promise<{ messages?: unknown[] } | undefined>;

interface LoadedExtension {
  stateFile: string;
  handler: ContextHandler;
}

/**
 * Load the generated extension exactly as Engine does: write the file the builder
 * produces, import it, and keep the handler it registers.
 */
async function loadExtension(
  windowTurns: number,
  budget: { contextWindow: number; outputReserve: number } = {
    contextWindow: 128_000,
    outputReserve: 8_192,
  },
): Promise<LoadedExtension> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-smooth-"));
  roots.push(dir);
  const stateFile = path.join(dir, "smooth-state.json");
  const file = path.join(dir, SMOOTH_PROJECTION_EXTENSION_FILE);
  await fs.writeFile(
    file,
    buildSmoothProjectionExtension({
      stateFile,
      contextWindow: budget.contextWindow,
      outputReserve: budget.outputReserve,
      windowTurns,
    }),
    "utf8",
  );
  const handlers = new Map<string, ContextHandler>();
  const engine = {
    on: (name: string, handler: ContextHandler) => {
      handlers.set(name, handler);
      return () => {};
    },
  };
  importCounter += 1;
  const loaded = (await import(
    pathToFileURL(file).href + "?case=" + String(importCounter)
  )) as { default: (host: unknown) => void };
  loaded.default(engine);
  const handler = handlers.get("context_with_system");
  if (!handler)
    throw new Error("extension did not register context_with_system");
  return { stateFile, handler };
}

async function writeState(stateFile: string, state: unknown): Promise<void> {
  await fs.writeFile(stateFile, JSON.stringify(state), "utf8");
}

async function project(
  extension: LoadedExtension,
  messages: unknown[],
): Promise<unknown[] | undefined> {
  const result = await extension.handler({
    type: "context_with_system",
    messages,
  });
  return result?.messages;
}

function textOf(message: unknown): string {
  const content = (message as { content?: unknown } | undefined)?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((block) =>
        typeof (block as { text?: unknown }).text === "string"
          ? String((block as { text: string }).text)
          : "",
      )
      .join("");
  return "";
}

function mentions(messages: readonly unknown[], marker: string): boolean {
  return messages.some((message) => JSON.stringify(message).includes(marker));
}

function roleOf(message: unknown): string {
  return String((message as { role?: unknown } | undefined)?.role ?? "");
}

/** Messages that carry the machine-generated bridge block. */
function bridgeCarriers(messages: readonly unknown[]): unknown[] {
  return messages.filter((message) =>
    textOf(message).includes("<smooth-context"),
  );
}

/** Independent pairing check: a tool result must follow its own tool call. */
function orphanedResults(messages: readonly unknown[]): string[] {
  const calls = new Set<string>();
  const orphaned: string[] = [];
  for (const message of messages) {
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
      orphaned.push(resultId);
  }
  return orphaned;
}

function systemMessage(text: string): unknown {
  return { role: "system", content: text, timestamp: 1 };
}

function userMessage(text: string, timestamp: number): unknown {
  return { role: "user", content: text, timestamp };
}

function assistantMessage(blocks: unknown[], timestamp: number): unknown {
  return { role: "assistant", content: blocks, timestamp };
}

function toolResultMessage(
  id: string,
  text: string,
  timestamp: number,
): unknown {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName: "read",
    content: [{ type: "text", text }],
    timestamp,
  };
}

function toolCall(id: string): unknown {
  return { type: "toolCall", id, name: "read", arguments: { path: "a" } };
}

describe("smooth context projection extension", () => {
  it("drops only turns the state file proves are summarized and carries the bridge in the system prompt", async () => {
    const extension = await loadExtension(4);
    await writeState(extension.stateFile, {
      phase: "global",
      summary: "GLOBAL_SUMMARY_MARKER",
      cutoffTimestamp: 15,
    });
    const messages = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("OLD_TURN_MARKER", 10),
      assistantMessage([{ type: "text", text: "OLD_ANSWER_MARKER" }], 11),
      userMessage("MID_TURN_MARKER", 20),
      assistantMessage([{ type: "text", text: "MID_ANSWER_MARKER" }], 21),
      userMessage("NEW_TURN_MARKER", 30),
    ];

    const projected = (await project(extension, messages)) ?? [];

    // Engine reads the prompt and initial tools from the leading system message.
    expect(roleOf(projected[0])).toBe("system");
    expect(textOf(projected[0])).toContain("SYS_PROMPT_MARKER");
    expect(textOf(projected[0])).toContain('<smooth-context phase="global"');
    expect(textOf(projected[0])).toContain('cutoff-timestamp="15"');
    expect(textOf(projected[0])).toContain("GLOBAL_SUMMARY_MARKER");
    expect(textOf(projected[0])).toContain('dropped-turns="1"');
    // No synthetic user turn: the bridge never fakes user input.
    const carriers = bridgeCarriers(projected);
    expect(carriers).toHaveLength(1);
    expect(roleOf(carriers[0])).toBe("system");
    expect(
      projected.some(
        (message) =>
          roleOf(message) === "user" &&
          textOf(message).includes("TSUNAMI smooth context state"),
      ),
    ).toBe(false);
    // Covered turn dropped, uncovered turns kept verbatim.
    expect(mentions(projected, "OLD_TURN_MARKER")).toBe(false);
    expect(mentions(projected, "OLD_ANSWER_MARKER")).toBe(false);
    expect(mentions(projected, "MID_TURN_MARKER")).toBe(true);
    expect(mentions(projected, "MID_ANSWER_MARKER")).toBe(true);
    expect(mentions(projected, "NEW_TURN_MARKER")).toBe(true);
    expect(orphanedResults(projected)).toEqual([]);
  });

  it("keeps a tool call and its result together inside one kept turn", async () => {
    const extension = await loadExtension(2);
    await writeState(extension.stateFile, {
      phase: "global",
      summary: "GLOBAL_SUMMARY_MARKER",
      cutoffTimestamp: 15,
    });
    const messages = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("OLD_TURN_MARKER", 10),
      assistantMessage([{ type: "text", text: "OLD_ANSWER_MARKER" }], 11),
      userMessage("TOOL_TURN_MARKER", 20),
      assistantMessage([toolCall("c7")], 21),
      toolResultMessage("c7", "TOOL_RESULT_MARKER", 22),
    ];

    const projected = (await project(extension, messages)) ?? [];

    expect(mentions(projected, "TOOL_TURN_MARKER")).toBe(true);
    expect(mentions(projected, "TOOL_RESULT_MARKER")).toBe(true);
    expect(mentions(projected, "c7")).toBe(true);
    expect(mentions(projected, "OLD_TURN_MARKER")).toBe(false);
    expect(orphanedResults(projected)).toEqual([]);
  });

  it("begins every request the same way until the next summary, so that the model can reuse what it has read", async () => {
    const extension = await loadExtension(4);
    await writeState(extension.stateFile, {
      phase: "transition",
      summary: "SUMMARY_MARKER",
      cutoffTimestamp: 15,
    });
    const messages = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("OLD_TURN_MARKER", 10),
      userMessage("TASK_MARKER", 20),
      assistantMessage([toolCall("c1")], 21),
      toolResultMessage("c1", "RESULT_MARKER", 22),
    ];
    const first = (await project(extension, messages)) ?? [];
    const second =
      (await project(extension, [
        ...messages,
        assistantMessage([toolCall("c2")], 23),
        toolResultMessage("c2", "NEXT_RESULT_MARKER", 24),
      ])) ?? [];

    expect(textOf(first[0])).toContain("SUMMARY_MARKER");
    expect(second.slice(0, first.length)).toEqual(first);
    expect(second).toHaveLength(first.length + 2);
  });

  it("lets only a request with hardly any room left wait for a summary written during a run", async () => {
    // 80 % of this window is 1,000 tokens.
    const extension = await loadExtension(4, {
      contextWindow: 9_442,
      outputReserve: 8_192,
    });
    const deadline = Date.now() + 60_000;
    await writeState(extension.stateFile, {
      phase: "transition",
      summary: "",
      pending: {
        epoch: 1,
        cutoffTimestamp: 15,
        windowTurns: 1,
        cutoffEntryId: "u2",
        startedAt: Date.now(),
        deadline,
        duringRun: true,
      },
    });
    const request = (totalTokens: number, signal?: AbortSignal) =>
      extension.handler(
        {
          type: "context_with_system",
          messages: [
            systemMessage("SYS_PROMPT_MARKER"),
            userMessage("TASK_MARKER", 10),
            userMessage("KEPT_MARKER", 20),
            {
              ...(assistantMessage([toolCall("c1")], 21) as object),
              usage: { totalTokens },
            },
            toolResultMessage("c1", "x".repeat(40), 22),
          ],
        },
        { signal },
      );
    const waits = (answer: Promise<unknown>) =>
      Promise.race([
        answer.then(() => false),
        new Promise((resolve) => setTimeout(() => resolve(true), 600)),
      ]);

    // Without a projection Engine sends everything it has.
    expect(await request(900)).toBeUndefined();

    const cancelled = new AbortController();
    const given = request(1_000, cancelled.signal);
    expect(await waits(given)).toBe(true);
    cancelled.abort();
    await given;

    const held = request(1_000);
    expect(await waits(held)).toBe(true);
    await writeState(extension.stateFile, {
      phase: "transition",
      summary: "SUMMARY_MARKER",
      cutoffTimestamp: 15,
    });
    const messages = (await held)?.messages ?? [];
    expect(mentions(messages, "SUMMARY_MARKER")).toBe(true);
    expect(mentions(messages, "TASK_MARKER")).toBe(false);
    expect(mentions(messages, "KEPT_MARKER")).toBe(true);
  });

  it("waits rather than send again what an earlier summary stands for", async () => {
    // By the usual estimate this window has room for 5,000 characters.
    const extension = await loadExtension(4, {
      contextWindow: 9_442,
      outputReserve: 8_192,
    });
    const summary = { phase: "transition", summary: "SUMMARY_MARKER" };
    await writeState(extension.stateFile, {
      ...summary,
      cutoffTimestamp: 15,
      pending: {
        epoch: 2,
        cutoffTimestamp: 25,
        windowTurns: 1,
        cutoffEntryId: "u3",
        startedAt: Date.now(),
        deadline: Date.now() + 60_000,
        duringRun: true,
      },
    });
    const request = project(extension, [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("OLD_TURN_MARKER", 10),
      userMessage(`LONG_MARKER ${"x".repeat(6_000)}`, 20),
      userMessage("TASK_MARKER", 25),
      {
        ...(assistantMessage([toolCall("c1")], 26) as object),
        usage: { totalTokens: 500 },
      },
      toolResultMessage("c1", "RESULT_MARKER", 27),
    ]);
    setTimeout(
      () =>
        writeState(extension.stateFile, { ...summary, cutoffTimestamp: 25 }),
      600,
    );
    const messages = (await request) ?? [];
    expect(mentions(messages, "SUMMARY_MARKER")).toBe(true);
    expect(mentions(messages, "LONG_MARKER")).toBe(false);
    expect(mentions(messages, "TASK_MARKER")).toBe(true);
  });

  it("keeps a turn that starts before the boundary but is not fully covered", async () => {
    const extension = await loadExtension(4);
    await writeState(extension.stateFile, {
      phase: "transition",
      summary: "TRANSITION_SUMMARY_MARKER",
      cutoffTimestamp: 100,
    });
    const messages = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("OLD_TURN_MARKER", 10),
      assistantMessage([{ type: "text", text: "OLD_ANSWER_MARKER" }], 11),
      userMessage("SPANNING_TURN_MARKER", 50),
      assistantMessage([toolCall("c3")], 400),
    ];

    const projected = (await project(extension, messages)) ?? [];

    // The answer arrived after the boundary, so the whole turn stays.
    expect(mentions(projected, "SPANNING_TURN_MARKER")).toBe(true);
    expect(mentions(projected, "c3")).toBe(true);
    expect(mentions(projected, "OLD_TURN_MARKER")).toBe(false);
    expect(mentions(projected, "OLD_ANSWER_MARKER")).toBe(false);
    expect(orphanedResults(projected)).toEqual([]);
  });

  it("clamps a transition window at the cutoff timestamp", async () => {
    const extension = await loadExtension(8);
    await writeState(extension.stateFile, {
      phase: "transition",
      summary: "TRANSITION_SUMMARY_MARKER",
      cutoffTimestamp: 250,
    });
    const messages = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("BEFORE_CUTOFF_MARKER", 100),
      assistantMessage([{ type: "text", text: "BEFORE_ANSWER_MARKER" }], 101),
      userMessage("AFTER_CUTOFF_MARKER", 300),
    ];

    const projected = (await project(extension, messages)) ?? [];

    expect(textOf(projected[0])).toContain('phase="transition"');
    expect(textOf(projected[0])).toContain('cutoff-timestamp="250"');
    expect(textOf(projected[0])).toContain("TRANSITION_SUMMARY_MARKER");
    expect(mentions(projected, "AFTER_CUTOFF_MARKER")).toBe(true);
    expect(mentions(projected, "BEFORE_CUTOFF_MARKER")).toBe(false);
    expect(mentions(projected, "BEFORE_ANSWER_MARKER")).toBe(false);
  });

  it("retains every turn after the cutoff even when windowTurns is 1", async () => {
    const extension = await loadExtension(1);
    await writeState(extension.stateFile, {
      phase: "transition",
      summary: "TRANSITION_SUMMARY_MARKER",
      cutoffTimestamp: 15,
    });
    const messages = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("TURN_A_MARKER", 10),
      assistantMessage([{ type: "text", text: "TURN_A_ANSWER_MARKER" }], 11),
      userMessage("TURN_B_MARKER", 20),
      assistantMessage([{ type: "text", text: "TURN_B_ANSWER_MARKER" }], 21),
      userMessage("TURN_C_MARKER", 30),
      assistantMessage([toolCall("c5")], 31),
      toolResultMessage("c5", "TURN_C_TOOL_RESULT_MARKER", 32),
      userMessage("TURN_D_MARKER", 40),
    ];

    const projected = (await project(extension, messages)) ?? [];

    // Only the turn strictly older than the cutoff is summarized and dropped.
    expect(mentions(projected, "TURN_A_MARKER")).toBe(false);
    expect(mentions(projected, "TURN_A_ANSWER_MARKER")).toBe(false);
    // B, C and D are unsummarized ledger and stay verbatim, whatever
    // windowTurns says: the ceiling is enforced by the run gate, never by
    // trimming the request.
    expect(mentions(projected, "TURN_B_MARKER")).toBe(true);
    expect(mentions(projected, "TURN_C_MARKER")).toBe(true);
    expect(mentions(projected, "TURN_D_MARKER")).toBe(true);
    expect(mentions(projected, "c5")).toBe(true);
    expect(mentions(projected, "TURN_C_TOOL_RESULT_MARKER")).toBe(true);
    expect(textOf(projected[0])).toContain('dropped-turns="1"');
    expect(orphanedResults(projected)).toEqual([]);
  });

  it("treats each tool cycle as a segment when one user turn drives many calls", async () => {
    const extension = await loadExtension(2);
    await writeState(extension.stateFile, {
      phase: "transition",
      summary: "CYCLE_SUMMARY_MARKER",
      // One millisecond below cycle 5's call: the first four cycles and the
      // user message are covered, cycles 5 and 6 stay verbatim.
      cutoffTimestamp: 59,
    });
    const messages: unknown[] = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("USER_ONLY_MARKER", 10),
    ];
    for (let index = 1; index <= 6; index += 1) {
      messages.push(
        assistantMessage([toolCall("c" + String(index))], 10 + index * 10),
      );
      messages.push(
        toolResultMessage(
          "c" + String(index),
          "TOOL_RESULT_" + String(index) + "_MARKER",
          10 + index * 10 + 1,
        ),
      );
    }
    messages.push(
      assistantMessage([{ type: "text", text: "FINAL_MARKER" }], 80),
    );

    const projected = (await project(extension, messages)) ?? [];

    // One user message plus six cycles is seven segments, not one turn: the
    // window keeps the last two whole cycles.
    expect(textOf(projected[0])).toContain("CYCLE_SUMMARY_MARKER");
    expect(mentions(projected, "USER_ONLY_MARKER")).toBe(false);
    expect(mentions(projected, "TOOL_RESULT_4_MARKER")).toBe(false);
    expect(mentions(projected, "c4")).toBe(false);
    expect(mentions(projected, "c5")).toBe(true);
    expect(mentions(projected, "TOOL_RESULT_5_MARKER")).toBe(true);
    expect(mentions(projected, "c6")).toBe(true);
    expect(mentions(projected, "TOOL_RESULT_6_MARKER")).toBe(true);
    expect(mentions(projected, "FINAL_MARKER")).toBe(true);
    expect(orphanedResults(projected)).toEqual([]);
  });

  it("shows only the recent turns while a pending transition is live", async () => {
    const extension = await loadExtension(4);
    const now = Date.now();
    await writeState(extension.stateFile, {
      phase: "transition",
      summary: "COVERED_SUMMARY_MARKER",
      cutoffTimestamp: 15,
      pending: {
        epoch: 7,
        cutoffTimestamp: 25,
        windowTurns: 1,
        cutoffEntryId: "u2",
        startedAt: now,
        deadline: now + 60_000,
      },
    });
    const messages = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("TURN_A_MARKER", 10),
      assistantMessage([{ type: "text", text: "TURN_A_ANSWER_MARKER" }], 11),
      userMessage("TURN_B_MARKER", 20),
      assistantMessage([{ type: "text", text: "TURN_B_ANSWER_MARKER" }], 21),
      userMessage("TURN_C_MARKER", 30),
      assistantMessage([toolCall("c8")], 31),
      toolResultMessage("c8", "TURN_C_TOOL_RESULT_MARKER", 32),
    ];

    const projected = (await project(extension, messages)) ?? [];

    // The summarized prefix and the frozen prefix both leave the request.
    expect(mentions(projected, "TURN_A_MARKER")).toBe(false);
    expect(mentions(projected, "TURN_B_MARKER")).toBe(false);
    // The pending window keeps the newest turn with its tool pair intact.
    expect(mentions(projected, "TURN_C_MARKER")).toBe(true);
    expect(mentions(projected, "c8")).toBe(true);
    expect(mentions(projected, "TURN_C_TOOL_RESULT_MARKER")).toBe(true);
    const bridge = textOf(projected[0]);
    expect(bridge).toContain("COVERED_SUMMARY_MARKER");
    expect(bridge).toContain('pending-messages="2"');
    expect(bridge).toContain('dropped-messages="2"');
    expect(bridge).toContain("epoch 7");
    expect(orphanedResults(projected)).toEqual([]);
  });

  it("never omits a turn a pending window did not freeze", async () => {
    const extension = await loadExtension(4);
    const now = Date.now();
    await writeState(extension.stateFile, {
      phase: "transition",
      summary: "COVERED_SUMMARY_MARKER",
      cutoffTimestamp: 15,
      pending: {
        epoch: 3,
        // Only turn A is frozen; turns B and C are newer than the boundary.
        cutoffTimestamp: 15,
        windowTurns: 1,
        cutoffEntryId: "u1",
        startedAt: now,
        deadline: now + 60_000,
      },
    });
    const messages = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("TURN_A_MARKER", 10),
      assistantMessage([{ type: "text", text: "TURN_A_ANSWER_MARKER" }], 11),
      userMessage("TURN_B_MARKER", 20),
      assistantMessage([{ type: "text", text: "TURN_B_ANSWER_MARKER" }], 21),
      userMessage("TURN_C_MARKER", 30),
    ];

    const projected = (await project(extension, messages)) ?? [];

    // windowTurns is 1, but a turn the round never froze is never dropped.
    expect(mentions(projected, "TURN_B_MARKER")).toBe(true);
    expect(mentions(projected, "TURN_C_MARKER")).toBe(true);
    expect(mentions(projected, "TURN_A_MARKER")).toBe(false);
  });

  it("puts the frozen prefix back once a pending window has expired", async () => {
    const extension = await loadExtension(4);
    const now = Date.now();
    await writeState(extension.stateFile, {
      phase: "transition",
      summary: "COVERED_SUMMARY_MARKER",
      cutoffTimestamp: 15,
      pending: {
        epoch: 9,
        cutoffTimestamp: 25,
        windowTurns: 1,
        cutoffEntryId: "u2",
        startedAt: now - 120_000,
        deadline: now - 60_000,
      },
    });
    const messages = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("TURN_A_MARKER", 10),
      assistantMessage([{ type: "text", text: "TURN_A_ANSWER_MARKER" }], 11),
      userMessage("TURN_B_MARKER", 20),
      assistantMessage([{ type: "text", text: "TURN_B_ANSWER_MARKER" }], 21),
      userMessage("TURN_C_MARKER", 30),
    ];

    const projected = (await project(extension, messages)) ?? [];

    // No silent loss: the frozen prefix is verbatim again, and the block only
    // claims what the published summary covers.
    expect(mentions(projected, "TURN_B_MARKER")).toBe(true);
    expect(mentions(projected, "TURN_C_MARKER")).toBe(true);
    expect(mentions(projected, "TURN_A_MARKER")).toBe(false);
    expect(textOf(projected[0])).toContain('pending-messages="0"');
    expect(textOf(projected[0])).not.toContain("frozen for summarization");
  });

  it("refuses a pending block that cannot be trusted", async () => {
    const extension = await loadExtension(4);
    await writeState(extension.stateFile, {
      phase: "transition",
      summary: "COVERED_SUMMARY_MARKER",
      pending: { epoch: "7", cutoffTimestamp: 25, windowTurns: 1, deadline: 1 },
    });
    const messages = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("TURN_A_MARKER", 10),
      assistantMessage([{ type: "text", text: "TURN_A_ANSWER_MARKER" }], 11),
      userMessage("TURN_B_MARKER", 20),
    ];

    // A malformed block is refused outright rather than guessed at.
    expect(await project(extension, messages)).toBeUndefined();
  });

  it("accepts a pending-only state before anything has been summarized", async () => {
    const extension = await loadExtension(2);
    const now = Date.now();
    await writeState(extension.stateFile, {
      phase: "transition",
      summary: "",
      pending: {
        epoch: 1,
        cutoffTimestamp: 25,
        windowTurns: 1,
        cutoffEntryId: "u2",
        startedAt: now,
        deadline: now + 60_000,
      },
    });
    const messages = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("TURN_A_MARKER", 10),
      assistantMessage([{ type: "text", text: "TURN_A_ANSWER_MARKER" }], 11),
      userMessage("TURN_B_MARKER", 20),
      assistantMessage([{ type: "text", text: "TURN_B_ANSWER_MARKER" }], 21),
      userMessage("TURN_C_MARKER", 30),
    ];

    const projected = (await project(extension, messages)) ?? [];

    expect(mentions(projected, "TURN_A_MARKER")).toBe(false);
    expect(mentions(projected, "TURN_B_MARKER")).toBe(false);
    expect(mentions(projected, "TURN_C_MARKER")).toBe(true);
    expect(textOf(projected[0])).toContain('pending-messages="4"');
    expect(textOf(projected[0])).not.toContain("<summary>");
  });
});
describe("smooth context projection fail-safe", () => {
  it("returns Engine's own context when the state declares no summary boundary", async () => {
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    const extension = await loadExtension(4);
    await writeState(extension.stateFile, {
      phase: "global",
      summary: "GLOBAL_SUMMARY_MARKER",
    });
    const messages = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("OLD_TURN_MARKER", 10),
      assistantMessage([{ type: "text", text: "OLD_ANSWER_MARKER" }], 11),
      userMessage("NEW_TURN_MARKER", 20),
    ];

    // Without a boundary nothing is provably summarized, so nothing may be
    // dropped and no state block is injected either.
    expect(await project(extension, messages)).toBeUndefined();
    expect(stderr).toHaveBeenCalled();

    // Control: the same fixture projects once a boundary is declared, so the
    // refusal comes from the missing coverage proof, not from the fixture.
    const control = await loadExtension(4);
    await writeState(control.stateFile, {
      phase: "global",
      summary: "GLOBAL_SUMMARY_MARKER",
      cutoffTimestamp: 15,
    });
    const projected = (await project(control, messages)) ?? [];
    expect(mentions(projected, "OLD_TURN_MARKER")).toBe(false);
    expect(mentions(projected, "NEW_TURN_MARKER")).toBe(true);
  });

  it("refuses an over-budget projection instead of trimming unsummarized turns", async () => {
    const extension = await loadExtension(4, {
      contextWindow: 200,
      outputReserve: 50,
    });
    await writeState(extension.stateFile, {
      phase: "global",
      summary: "BIG_SUMMARY_MARKER",
      cutoffTimestamp: 15,
    });
    const messages = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("OLD_TURN_MARKER", 10),
      assistantMessage([{ type: "text", text: "OLD_ANSWER_MARKER" }], 11),
      userMessage("HUGE_TURN_MARKER" + "x".repeat(8_000), 20),
    ];

    // The unsummarized turn cannot fit the budget and is not trimmed.
    expect(await project(extension, messages)).toBeUndefined();

    // Control: with a normal budget the same fixture projects the whole turn.
    const control = await loadExtension(4);
    await writeState(control.stateFile, {
      phase: "global",
      summary: "BIG_SUMMARY_MARKER",
      cutoffTimestamp: 15,
    });
    const projected = (await project(control, messages)) ?? [];
    expect(mentions(projected, "HUGE_TURN_MARKER")).toBe(true);
    expect(mentions(projected, "OLD_TURN_MARKER")).toBe(false);
  });

  it("never drops history without a non-empty summary", async () => {
    const extension = await loadExtension(4);
    await writeState(extension.stateFile, {
      phase: "global",
      summary: "   ",
      cutoffTimestamp: 15,
    });
    const messages = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("OLD_TURN_MARKER", 10),
      assistantMessage([{ type: "text", text: "OLD_ANSWER_MARKER" }], 11),
      userMessage("NEW_TURN_MARKER", 20),
    ];

    expect(await project(extension, messages)).toBeUndefined();

    // Control: a real summary makes the same state project and drop the turn.
    const control = await loadExtension(4);
    await writeState(control.stateFile, {
      phase: "global",
      summary: "GLOBAL_SUMMARY_MARKER",
      cutoffTimestamp: 15,
    });
    const projected = (await project(control, messages)) ?? [];
    expect(mentions(projected, "OLD_TURN_MARKER")).toBe(false);
    expect(mentions(projected, "NEW_TURN_MARKER")).toBe(true);
  });

  it("returns no projection, and says why, when the state file is missing or unusable", async () => {
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    const extension = await loadExtension(4);
    const messages = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("ONLY_TURN_MARKER", 10),
    ];

    expect(await project(extension, messages)).toBeUndefined();

    await fs.writeFile(extension.stateFile, "{ not json", "utf8");
    expect(await project(extension, messages)).toBeUndefined();

    await writeState(extension.stateFile, { phase: "stitching", summary: "x" });
    expect(await project(extension, messages)).toBeUndefined();

    await writeState(extension.stateFile, {
      phase: "transition",
      summary: "x",
    });
    expect(await project(extension, messages)).toBeUndefined();

    await writeState(extension.stateFile, { phase: "global", summary: 7 });
    expect(await project(extension, messages)).toBeUndefined();

    expect(stderr).toHaveBeenCalled();
  });

  it("extends the window back to a tool call whose result is still in the window", async () => {
    const extension = await loadExtension(3);
    // Every message is strictly older than the cutoff, so the turn boundaries
    // alone would separate the tool call from its result.
    await writeState(extension.stateFile, {
      phase: "global",
      summary: "GLOBAL_SUMMARY_MARKER",
      cutoffTimestamp: 20,
    });
    const messages = [
      systemMessage("SYS_PROMPT_MARKER"),
      userMessage("OLD_TURN_MARKER", 5),
      assistantMessage([{ type: "text", text: "OLD_ANSWER_MARKER" }], 6),
      userMessage("CALL_TURN_MARKER", 10),
      assistantMessage([toolCall("c9")], 11),
      {
        role: "custom",
        customType: "fixture",
        content: "CUSTOM_TURN_START_MARKER",
        timestamp: 12,
      },
      toolResultMessage("c9", "TOOL_RESULT_MARKER", 13),
      assistantMessage([{ type: "text", text: "FINAL_ANSWER_MARKER" }], 14),
    ];

    const projected = (await project(extension, messages)) ?? [];

    // The retained result pulls its covered tool call back into the window.
    expect(mentions(projected, "c9")).toBe(true);
    expect(mentions(projected, "TOOL_RESULT_MARKER")).toBe(true);
    expect(mentions(projected, "CALL_TURN_MARKER")).toBe(true);
    expect(mentions(projected, "OLD_TURN_MARKER")).toBe(false);
    expect(orphanedResults(projected)).toEqual([]);
  });
});

describe("smooth projection options", () => {
  it("rejects unusable options and resolves the state file", () => {
    expect(validateSmoothProjectionOptions(undefined).ok).toBe(false);
    expect(
      validateSmoothProjectionOptions({
        stateFile: " ",
        contextWindow: 100,
        outputReserve: 1,
        windowTurns: 1,
      }).ok,
    ).toBe(false);
    expect(
      validateSmoothProjectionOptions({
        stateFile: "s.json",
        contextWindow: 0,
        outputReserve: 0,
        windowTurns: 1,
      }).ok,
    ).toBe(false);
    expect(
      validateSmoothProjectionOptions({
        stateFile: "s.json",
        contextWindow: 100,
        outputReserve: 100,
        windowTurns: 1,
      }).ok,
    ).toBe(false);
    expect(
      validateSmoothProjectionOptions({
        stateFile: "s.json",
        contextWindow: 100,
        outputReserve: 1,
        windowTurns: 0,
      }).ok,
    ).toBe(false);

    const validated = validateSmoothProjectionOptions({
      stateFile: "smooth-state.json",
      contextWindow: 100,
      outputReserve: 1,
      windowTurns: 2,
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(path.isAbsolute(validated.value.stateFile)).toBe(true);
    expect(validated.value.windowTurns).toBe(2);
  });
});

interface SmoothHarness {
  adapter: EngineAdapter;
  requests: string[];
  stateFile: string;
  agentDir: string;
}

/** A Engine adapter over the local smoke provider, recording every request body. */
async function startSmoothHarness(options: {
  windowTurns: number;
  contextWindow?: number;
  outputReserve?: number;
}): Promise<SmoothHarness> {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-smooth-adapter-"),
  );
  roots.push(root);
  const projectRoot = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const stateFile = path.join(root, "smooth-state.json");
  await fs.mkdir(projectRoot, { recursive: true });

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
          "\n\ndata: [DONE]\n\n",
      );
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address !== "object")
    throw new Error("fixture provider did not bind");

  const adapter = new EngineAdapter({
    projectRoot,
    engineRoot: path.resolve("engine"),
    agentDir,
    model: {
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:" + address.port + "/v1",
      modelId: "fixture",
      apiKey: "fixture",
    },
    persistSession: false,
    approveProject: true,
    smoothProjection: {
      stateFile,
      contextWindow: options.contextWindow ?? 128_000,
      outputReserve: options.outputReserve ?? 8_192,
      windowTurns: options.windowTurns,
    },
  });
  adapters.push(adapter);
  return { adapter, requests, stateFile, agentDir };
}

describe("EngineAdapter smooth projection wiring", () => {
  it("loads the generated extension, disables Engine auto compaction, and projects the next request", async () => {
    const harness = await startSmoothHarness({ windowTurns: 1 });

    const first = await harness.adapter.run({
      message: "FIRST_TURN_MARKER",
      timeoutMs: 60_000,
    });
    expect(first.accepted, first.error).toBe(true);
    expect(first.settled, first.error).toBe(true);
    // No state file yet, so the extension leaves Engine's own context untouched.
    expect(
      harness.requests.some((body) => body.includes("FIRST_TURN_MARKER")),
    ).toBe(true);

    // The boundary is declared after the first turn and before the second one,
    // so the first turn is provably summarized and the in-flight one is not.
    await fs.writeFile(
      harness.stateFile,
      JSON.stringify({
        phase: "global",
        summary: "SMOOTH_SUMMARY_MARKER",
        cutoffTimestamp: Date.now(),
      }),
      "utf8",
    );
    const second = await harness.adapter.run({
      message: "SECOND_TURN_MARKER",
      timeoutMs: 60_000,
    });
    expect(second.accepted, second.error).toBe(true);
    expect(second.settled, second.error).toBe(true);

    const projected = harness.requests.find((body) =>
      body.includes("SECOND_TURN_MARKER"),
    );
    expect(projected, "Engine sent the second prompt").toBeDefined();
    expect(projected).toContain("SMOOTH_SUMMARY_MARKER");
    expect(projected).toContain("smooth-context");
    expect(projected).not.toContain("FIRST_TURN_MARKER");

    // Engine must not compact the transcript behind the projection's back.
    const state = await harness.adapter.getState();
    expect(state?.["autoCompactionEnabled"]).toBe(false);
    await expect(
      fs.access(path.join(harness.agentDir, SMOOTH_PROJECTION_EXTENSION_FILE)),
    ).resolves.toBeUndefined();
  }, 120_000);

  it("fails the run closed when the unsummarized region exceeds windowTurns", async () => {
    const harness = await startSmoothHarness({ windowTurns: 1 });

    const first = await harness.adapter.run({
      message: "FIRST_TURN_MARKER",
      timeoutMs: 60_000,
    });
    expect(first.accepted, first.error).toBe(true);
    const cutoff = Date.now();
    const second = await harness.adapter.run({
      message: "SECOND_TURN_MARKER",
      timeoutMs: 60_000,
    });
    expect(second.accepted, second.error).toBe(true);

    // The boundary covers only the first turn, so the second turn plus the
    // pending prompt are two unsummarized turns against windowTurns 1.
    await fs.writeFile(
      harness.stateFile,
      JSON.stringify({
        phase: "global",
        summary: "SMOOTH_SUMMARY_MARKER",
        cutoffTimestamp: cutoff,
      }),
      "utf8",
    );
    const sentBefore = harness.requests.length;
    const third = await harness.adapter.run({
      message: "THIRD_TURN_MARKER",
      timeoutMs: 60_000,
    });

    // Fail closed: the prompt is never sent and Engine never falls back to an
    // unprojected transcript.
    expect(third.accepted).toBe(false);
    expect(third.error ?? "").toMatch(/windowTurns/);
    expect(harness.requests.length).toBe(sentBefore);
    expect(
      harness.requests.some((body) => body.includes("THIRD_TURN_MARKER")),
    ).toBe(false);
  }, 120_000);

  it("projects the foreground with the provisional window while a round is blocked", async () => {
    const harness = await startSmoothHarness({ windowTurns: 1 });

    const first = await harness.adapter.run({
      message: "FIRST_TURN_MARKER",
      timeoutMs: 60_000,
    });
    expect(first.accepted, first.error).toBe(true);
    const second = await harness.adapter.run({
      message: "SECOND_TURN_MARKER",
      timeoutMs: 60_000,
    });
    expect(second.accepted, second.error).toBe(true);

    // A round froze everything the ledger holds so far and is still
    // summarizing it. The boundary is deliberately ahead of every existing
    // message: the pending window is what the foreground may show meanwhile.
    const now = Date.now();
    await fs.writeFile(
      harness.stateFile,
      JSON.stringify({
        phase: "transition",
        summary: "",
        pending: {
          epoch: 4,
          cutoffTimestamp: now + 60_000,
          windowTurns: 1,
          cutoffEntryId: "u3",
          startedAt: now,
          deadline: now + 120_000,
        },
      }),
      "utf8",
    );

    const sentBefore = harness.requests.length;
    const third = await harness.adapter.run({
      message: "THIRD_TURN_MARKER",
      timeoutMs: 60_000,
    });
    expect(third.accepted, third.error).toBe(true);
    expect(third.settled, third.error).toBe(true);

    const projected = harness.requests
      .slice(sentBefore)
      .find((body) => body.includes("THIRD_TURN_MARKER"));
    expect(projected, "Engine sent the third prompt").toBeDefined();
    expect(projected).toContain("THIRD_TURN_MARKER");
    expect(projected).toContain("frozen for summarization");
    expect(projected).toContain("epoch 4");
    // The frozen prefix is out of the request, but not out of the ledger.
    expect(projected).not.toContain("FIRST_TURN_MARKER");
    expect(projected).not.toContain("SECOND_TURN_MARKER");

    const verdict = await harness.adapter.preflightSmoothProjection({
      message: "FOURTH_TURN_MARKER",
    });
    expect(verdict?.status).toBe("projected");
    if (verdict?.status !== "projected") return;
    expect(verdict.pending).toBe(true);
    expect(verdict.pendingEpoch).toBe(4);
    expect(verdict.pendingMessages).toBeGreaterThan(0);
  }, 120_000);

  it("fails the run closed when an expired pending window leaves the frozen prefix in the request", async () => {
    // The input budget sits below what one oversized prompt costs, so the run
    // that cannot be projected is refused instead of being sent anyway.
    const harness = await startSmoothHarness({
      windowTurns: 4,
      contextWindow: 15_000,
      outputReserve: 500,
    });

    const first = await harness.adapter.run({
      message: "FIRST_TURN_MARKER",
      timeoutMs: 60_000,
    });
    expect(first.accepted, first.error).toBe(true);
    const second = await harness.adapter.run({
      message: "SECOND_TURN_MARKER",
      timeoutMs: 60_000,
    });
    expect(second.accepted, second.error).toBe(true);

    // The round that wrote this window died: the deadline has passed, so the
    // block licenses nothing and the frozen prefix is back in the request -
    // where it no longer fits. Failing closed beats dropping it silently.
    const now = Date.now();
    await fs.writeFile(
      harness.stateFile,
      JSON.stringify({
        phase: "transition",
        summary: "",
        pending: {
          epoch: 5,
          cutoffTimestamp: now - 10,
          windowTurns: 4,
          cutoffEntryId: "u3",
          startedAt: now - 600_000,
          deadline: now - 300_000,
        },
      }),
      "utf8",
    );

    const sentBefore = harness.requests.length;
    const third = await harness.adapter.run({
      message: "THIRD_TURN_MARKER" + "z".repeat(80_000),
      timeoutMs: 60_000,
    });

    expect(third.accepted).toBe(false);
    expect(third.error ?? "").toMatch(/input budget/);
    expect(third.error ?? "").toMatch(/expired/);
    expect(harness.requests.length).toBe(sentBefore);
  }, 120_000);
});
