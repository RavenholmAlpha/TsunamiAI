import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type { ContextUsage, RunEvent } from "../src/shared/contracts.js";

const roots: string[] = [];
const hosts: RuntimeHost[] = [];
const clients: HostClient[] = [];
const servers: http.Server[] = [];
/**
 * Gated fixture responses. afterEach releases them before the servers close, so
 * a failed assertion can never leave a fixture request holding a socket open.
 */
const releases: Array<() => void> = [];
afterEach(async () => {
  for (const release of releases.splice(0)) release();
  for (const client of clients.splice(0)) client.close();
  for (const host of hosts.splice(0)) await host.stop();
  for (const server of servers.splice(0))
    await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

it("runs Smooth and native sessions independently through Host, reporting context by category", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-smooth-host-"));
  roots.push(root);
  const server = http.createServer((request, response) => {
    if (request.url !== "/v1/chat/completions") {
      response.writeHead(404);
      response.end();
      return;
    }
    request.resume();
    request.on("end", () => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        'data: {"choices":[{"delta":{"content":"ack"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("fixture server not listening");
  const dataDir = path.join(root, "data");
  const host = new RuntimeHost(dataDir, 3_600_000);
  hosts.push(host);
  // The embedded Vault bundle uses Electron's native SQLite ABI in this checkout.
  // Isolate the context test from that optional integration; keep Host and Engine real.
  host.vault.initialize = () => ({
    available: false,
    message: "fixture Vault disabled",
  });
  await host.start();
  const client = new HostClient(dataDir);
  clients.push(client);
  await client.connect();
  const project = (await client.request("createProject", {
    rootPath: root,
  })) as { id: string };
  await client.request("saveProvider", {
    id: "smooth-fixture",
    name: "Fixture",
    protocol: "openai-chat",
    modelId: "fixture",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    contextWindow: 32_000,
    apiKey: "fixture",
    tools: false,
  });
  const smooth = (await client.request("createSession", {
    projectId: project.id,
    contextMode: "smooth",
  })) as { id: string; contextMode: string };
  expect(smooth.contextMode).toBe("smooth");
  const native = (await client.request("createSession", {
    projectId: project.id,
  })) as { id: string; contextMode: string };
  expect(native.contextMode).toBe("native");
  const run = (await client.request("sendMessage", {
    sessionId: smooth.id,
    prompt: "A specific first request",
    providerId: "smooth-fixture",
  })) as { runId: string };
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Smooth run did not finish")),
      30_000,
    );
    const unsub = client.onEvent((event) => {
      if (
        event.runId === run.runId &&
        (event.type === "run.finished" || event.type === "run.failed")
      ) {
        clearTimeout(timer);
        unsub();
        event.type === "run.finished"
          ? resolve()
          : reject(new Error(JSON.stringify(event.payload)));
      }
    });
  });
  const report = (await client.request("sessionContext", {
    sessionId: smooth.id,
  })) as ContextUsage;
  expect(report.mode).toBe("smooth");
  expect(report.contextWindow).toBe(32_000);
  expect(report.categories.user).toBeGreaterThan(0);
  expect(report.categories.assistant).toBeGreaterThan(0);
  expect(report.categories.system).toBeGreaterThan(0);
  const second = (await client.request("sendMessage", {
    sessionId: smooth.id,
    prompt: "Another request",
    providerId: "smooth-fixture",
  })) as { runId: string };
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Second Smooth run did not finish")),
      30_000,
    );
    const unsub = client.onEvent((event) => {
      if (
        event.runId === second.runId &&
        (event.type === "run.finished" || event.type === "run.failed")
      ) {
        clearTimeout(timer);
        unsub();
        event.type === "run.finished"
          ? resolve()
          : reject(new Error(JSON.stringify(event.payload)));
      }
    });
  });
  const nativeReport = (await client.request("sessionContext", {
    sessionId: native.id,
  })) as ContextUsage;
  expect(nativeReport.mode).toBe("native");
  const nativeRun = (await client.request("sendMessage", {
    sessionId: native.id,
    prompt: "Native mode still responds",
    providerId: "smooth-fixture",
  })) as { runId: string };
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Native run did not finish")),
      30_000,
    );
    const unsub = client.onEvent((event) => {
      if (
        event.runId !== nativeRun.runId ||
        !["run.finished", "run.failed"].includes(event.type)
      )
        return;
      clearTimeout(timer);
      unsub();
      event.type === "run.finished"
        ? resolve()
        : reject(new Error(JSON.stringify(event.payload)));
    });
  });
  expect(
    (
      (await client.request("sessionContext", {
        sessionId: native.id,
      })) as ContextUsage
    ).categories.user,
  ).toBeGreaterThan(0);
}, 45_000);

// ---------------------------------------------------------------------------
// Smooth compaction acceptance through the real Host and the real Engine RPC.
//
// The fixture provider is fake, so no real model tokens are spent, but every
// other participant is real: the Runtime Host, its smooth context controller,
// Engine's JSONL session, the generated projection extension inside Engine, and the
// context meter the UI progress bar reads.
// ---------------------------------------------------------------------------

/** Context window the fixture provider advertises; the Host derives the trigger from it. */
const SMOOTH_WINDOW = 32_000;
/** Tokens the controller and the projection both reserve for the answer. */
const SMOOTH_OUTPUT_RESERVE = 8_192;
const SMOOTH_INPUT_BUDGET = SMOOTH_WINDOW - SMOOTH_OUTPUT_RESERVE;
/** Host trigger budget: floor((contextWindow - outputReserve) * 0.6). */
const SMOOTH_TRIGGER = Math.floor(SMOOTH_INPUT_BUDGET * 0.6);
/** Seeded turns must cross the trigger and still fit Engine's own input budget. */
const SEED_TURN_COUNT = 6;
const SEED_MESSAGE_CHARS = 5_500;
const SUMMARY_MARKER = "SMOOTH_HOST_SUMMARY_MARKER";
const SUMMARY_TEXT =
  SUMMARY_MARKER +
  " covers the two oldest seeded turns of this session; every later turn stays verbatim.";
const FIXTURE_PROVIDER_ID = "smooth-compaction-fixture";
const FIXTURE_REPLY = "fixture reply";

interface FixtureRequest {
  /** "engine" is Engine's own agent request; "summary" is the Host's background summarizer. */
  kind: "engine" | "summary";
  body: Record<string, unknown>;
}

interface FixtureProvider {
  server: http.Server;
  baseUrl: string;
  requests: FixtureRequest[];
  engineRequests: () => FixtureRequest[];
  summaryRequests: () => FixtureRequest[];
  releaseSummaries: () => void;
}

/**
 * Fake OpenAI-chat provider for both real Engine and the Host's summarizer.
 *
 * Engine requests are answered immediately. Summarizer requests are held until the
 * test releases them, which is what lets the test prove that the foreground
 * turn finishes while the background round is still in flight.
 */
async function startFixtureProvider(): Promise<FixtureProvider> {
  const requests: FixtureRequest[] = [];
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = http.createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404);
      response.end();
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<
          string,
          unknown
        >;
      } catch {
        response.writeHead(400);
        response.end();
        return;
      }
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const first: unknown = messages[0];
      const firstContent =
        typeof first === "object" && first !== null
          ? (first as { content?: unknown }).content
          : undefined;
      // The Host's summarizer prompt is the only system message that starts
      // this way; Engine's leading message is its own system prompt.
      const isSummary =
        typeof firstContent === "string" &&
        firstContent.startsWith(
          "Summarize the chronological coding-agent transcript",
        );
      requests.push({ kind: isSummary ? "summary" : "engine", body });
      if (!isSummary) {
        writeSse(response, FIXTURE_REPLY);
        return;
      }
      void gate.then(() => writeSse(response, SUMMARY_TEXT));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("fixture provider did not bind");
  return {
    server,
    baseUrl: "http://127.0.0.1:" + String(address.port) + "/v1",
    requests,
    engineRequests: () => requests.filter((entry) => entry.kind === "engine"),
    summaryRequests: () => requests.filter((entry) => entry.kind === "summary"),
    releaseSummaries: () => release?.(),
  };
}

function writeSse(response: http.ServerResponse, text: string): void {
  if (response.writableEnded || response.destroyed) return;
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(
    "data: " +
      JSON.stringify({
        choices: [{ delta: { content: text }, finish_reason: "stop" }],
      }) +
      "\n\ndata: [DONE]\n\n",
  );
}

interface SeedTurn {
  user: string;
  assistant: string;
}

/** Deterministic filler that starts with a marker unique to one seeded message. */
function fixtureText(marker: string, chars: number): string {
  const sentence =
    "Recorded fixture transcript line for the smooth context acceptance run. ";
  let text = marker + "\n";
  while (text.length < chars) text += sentence;
  return text.slice(0, chars);
}

function seedTurns(): SeedTurn[] {
  const turns: SeedTurn[] = [];
  for (let index = 0; index < SEED_TURN_COUNT; index += 1) {
    const turn = index + 1;
    turns.push({
      user: fixtureText(
        "SEED_TURN_" + String(turn) + "_USER",
        SEED_MESSAGE_CHARS,
      ),
      assistant: fixtureText(
        "SEED_TURN_" + String(turn) + "_ASSISTANT",
        SEED_MESSAGE_CHARS,
      ),
    });
  }
  return turns;
}

/**
 * Write the Engine JSONL session an earlier run would have left behind.
 *
 * Engine owns this file. The Host points the adapter at the same directory and asks
 * Engine for the exact session id, so Engine opens this transcript and keeps appending
 * to it. Pre-seeding is what lets the fixture cross a 32k window's trigger
 * without spending real model tokens.
 */
async function writeSeedTranscript(input: {
  sessionDir: string;
  sessionId: string;
  cwd: string;
  turns: SeedTurn[];
}): Promise<void> {
  const base = Date.now() - 3_600_000;
  const records: string[] = [
    JSON.stringify({
      type: "session",
      version: 3,
      id: input.sessionId,
      timestamp: new Date(base).toISOString(),
      cwd: input.cwd,
    }),
    JSON.stringify({
      type: "model_change",
      id: "seed-model",
      parentId: null,
      timestamp: new Date(base).toISOString(),
      provider: "tsunami-openai-chat",
      modelId: "fixture",
    }),
    // Engine persists its own leading system entry (content plus named sections) on
    // the first run, so a transcript Engine really wrote has one. Without it the
    // projection preflight would have no leading message to carry the state.
    JSON.stringify({
      type: "message",
      id: "seed-system",
      parentId: "seed-model",
      timestamp: new Date(base).toISOString(),
      message: {
        role: "system",
        content: "",
        sections: { preamble: "Seeded fixture preamble placeholder." },
        timestamp: base,
      },
    }),
  ];
  let parentId: string | null = "seed-system";
  let clock = base;
  for (let index = 0; index < input.turns.length; index += 1) {
    const turn = input.turns[index];
    if (!turn) continue;
    const number = index + 1;
    const userId = "seed-" + String(number) + "-user";
    const assistantId = "seed-" + String(number) + "-assistant";
    clock += 1_000;
    records.push(
      JSON.stringify({
        type: "message",
        id: userId,
        parentId,
        timestamp: new Date(clock).toISOString(),
        message: { role: "user", content: turn.user, timestamp: clock },
      }),
    );
    parentId = userId;
    clock += 1_000;
    records.push(
      JSON.stringify({
        type: "message",
        id: assistantId,
        parentId,
        timestamp: new Date(clock).toISOString(),
        message: {
          role: "assistant",
          content: [{ type: "text", text: turn.assistant }],
          api: "openai-completions",
          provider: "tsunami-openai-chat",
          model: "fixture",
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 0,
            },
          },
          stopReason: "stop",
          timestamp: clock,
        },
      }),
    );
    parentId = assistantId;
  }
  await fs.mkdir(input.sessionDir, { recursive: true });
  await fs.writeFile(
    path.join(input.sessionDir, input.sessionId + ".jsonl"),
    records.join("\n") + "\n",
    "utf8",
  );
}

const RUN_END_TYPES = [
  "run.finished",
  "run.failed",
  "run.cancelled",
  "run.interrupted",
  "run.unknown",
];

async function waitForEvent(
  events: readonly RunEvent[],
  match: (event: RunEvent) => boolean,
  timeoutMs: number,
  label: string,
): Promise<RunEvent> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const found = events.find(match);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(
    "Timed out after " + String(timeoutMs) + "ms waiting for " + label,
  );
}

async function sendTurn(
  client: HostClient,
  events: readonly RunEvent[],
  sessionId: string,
  prompt: string,
): Promise<string> {
  const run = (await client.request("sendMessage", {
    sessionId,
    prompt,
    providerId: FIXTURE_PROVIDER_ID,
  })) as { runId: string };
  const settled = await waitForEvent(
    events,
    (event) => event.runId === run.runId && RUN_END_TYPES.includes(event.type),
    120_000,
    "run for " + prompt,
  );
  if (settled.type !== "run.finished")
    throw new Error(
      prompt + " " + settled.type + ": " + JSON.stringify(settled.payload),
    );
  return run.runId;
}

async function waitForSummaryRequest(
  provider: FixtureProvider,
  timeoutMs: number,
): Promise<FixtureRequest> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const found = provider.summaryRequests()[0];
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for the background summary request");
}

function detach<T>(list: T[], item: T): void {
  const index = list.indexOf(item);
  if (index >= 0) list.splice(index, 1);
}

function requestText(request: FixtureRequest | undefined): string {
  return JSON.stringify(request?.body.messages ?? null);
}

/** Read the smooth state file, or undefined when nothing is published yet. */
async function readJsonIfPresent(
  file: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(file, "utf8"));
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

it("compacts a smooth session in the background, publishes the checkpoint, projects the next request and resumes after a Host restart", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-smooth-compaction-"),
  );
  roots.push(root);
  const fixture = await startFixtureProvider();
  servers.push(fixture.server);
  releases.push(fixture.releaseSummaries);
  const dataDir = path.join(root, "data");
  let host = new RuntimeHost(dataDir, 3_600_000);
  hosts.push(host);
  // The embedded Vault bundle uses Electron's native SQLite ABI in this
  // checkout. Isolate only that optional integration; Host and Engine stay real.
  host.vault.initialize = () => ({
    available: false,
    message: "fixture Vault disabled",
  });
  await host.start();
  let client = new HostClient(dataDir);
  clients.push(client);
  const events: RunEvent[] = [];
  client.onEvent((event) => events.push(event));
  await client.connect();

  const project = (await client.request("createProject", {
    rootPath: root,
  })) as { id: string; rootPath: string };
  await client.request("saveProvider", {
    id: FIXTURE_PROVIDER_ID,
    name: "Fixture",
    protocol: "openai-chat",
    modelId: "fixture",
    baseUrl: fixture.baseUrl,
    contextWindow: SMOOTH_WINDOW,
    apiKey: "fixture",
    tools: false,
  });
  const session = (await client.request("createSession", {
    projectId: project.id,
    title: "Smooth compaction",
    contextMode: "smooth",
  })) as { id: string; contextMode: string };
  expect(session.contextMode).toBe("smooth");

  const sessionDir = path.join(dataDir, "engine", session.id, "sessions");
  await writeSeedTranscript({
    sessionDir,
    sessionId: session.id,
    cwd: project.rootPath,
    turns: seedTurns(),
  });
  const stateFile = path.join(dataDir, "smooth", session.id + ".json");

  // 1. The progress report starts above the trigger with nothing summarized.
  const before = (await client.request("sessionContext", {
    sessionId: session.id,
    providerId: FIXTURE_PROVIDER_ID,
  })) as ContextUsage;
  expect(before.mode).toBe("smooth");
  expect(before.contextWindow).toBe(SMOOTH_WINDOW);
  expect(before.categories.summary).toBe(0);
  expect(before.categories.slidingWindow).toBe(
    before.categories.user +
      before.categories.tool +
      before.categories.assistant,
  );
  expect(before.total).toBeGreaterThanOrEqual(SMOOTH_TRIGGER);
  expect(before.total).toBeLessThan(SMOOTH_INPUT_BUDGET);

  // 2. The first foreground turn crosses the trigger. The background round
  //    asks the fixture provider for a summary and the fixture holds that
  //    response, so this turn can only finish if the foreground never waits
  //    for the round.
  const firstEngineRequests = fixture.engineRequests().length;
  await sendTurn(client, events, session.id, "First foreground turn");
  const triggered = await waitForEvent(
    events,
    (event) => event.type === "context.smooth.triggered",
    60_000,
    "context.smooth.triggered",
  );
  expect(triggered.payload).toMatchObject({
    kind: "triggered",
    generation: 1,
    frozenTurns: 2,
    retainedTurns: 4,
  });
  const summaryRequest = await waitForSummaryRequest(fixture, 60_000);
  // The round summarizes the frozen prefix, which is the seeded history.
  expect(JSON.stringify(summaryRequest.body.messages)).toContain(
    "SEED_TURN_1_USER",
  );
  expect(fixture.engineRequests().length).toBe(firstEngineRequests + 1);
  // The foreground run is over although the summarizer was never answered.
  expect(
    events.some((event) => event.type === "context.smooth.summarized"),
  ).toBe(false);
  // Whatever the state file says while the round runs, it must not claim to
  // stand for history the summarizer has not returned yet.
  const held = await readJsonIfPresent(stateFile);
  expect(String(held?.["summary"] ?? "")).toBe("");
  const started = events.find(
    (event) => event.type === "context.smooth.started",
  );
  expect(started?.payload).toMatchObject({ kind: "started", resumed: false });
  // The frozen prefix may leave the foreground request only together with a
  // machine generated state block: nothing is dropped silently.
  const firstText = requestText(fixture.engineRequests().at(-1));
  if (!firstText.includes("SEED_TURN_1_USER"))
    expect(firstText).toContain("<smooth-context");

  // The progress endpoint also accepts a legitimate first-round pending checkpoint.
  const pendingReport = (await client.request("sessionContext", {
    sessionId: session.id,
    providerId: FIXTURE_PROVIDER_ID,
  })) as ContextUsage;
  expect(pendingReport.phase).toBe("transition");
  expect(pendingReport.categories.summary).toBe(0);

  // 3. Releasing the held summary publishes the checkpoint.
  fixture.releaseSummaries();
  const summarized = await waitForEvent(
    events,
    (event) => event.type === "context.smooth.summarized",
    60_000,
    "context.smooth.summarized",
  );
  expect(summarized.payload).toMatchObject({
    kind: "summarized",
    generation: 1,
    accumulated: false,
    summaryChars: SUMMARY_TEXT.length,
  });
  const checkpoint = await readJsonIfPresent(stateFile);
  expect(checkpoint?.["phase"]).toBe("transition");
  expect(checkpoint?.["summary"]).toBe(SUMMARY_TEXT);
  expect(checkpoint?.["sessionId"]).toBe(session.id);
  expect(checkpoint?.["generation"]).toBe(1);
  expect(typeof checkpoint?.["cutoffTimestamp"]).toBe("number");
  expect(Number(checkpoint?.["cutoffTimestamp"])).toBeLessThan(Date.now());

  // 4. The progress report now shows the checkpoint instead of the covered turns.
  const after = (await client.request("sessionContext", {
    sessionId: session.id,
    providerId: FIXTURE_PROVIDER_ID,
  })) as ContextUsage;
  expect(after.phase).toBe("transition");
  expect(after.categories.summary).toBe(Math.ceil(SUMMARY_TEXT.length / 4));
  expect(after.categories.slidingWindow).toBe(
    after.categories.user + after.categories.tool + after.categories.assistant,
  );
  expect(after.categories.user).toBeLessThan(before.categories.user);
  expect(after.total).toBeLessThan(before.total);

  // 5. The next turn is projected: the bridge carries the summary and Engine no
  //    longer sends the prefix the summary stands for.
  const secondEngineRequests = fixture.engineRequests().length;
  await sendTurn(client, events, session.id, "Second foreground turn");
  expect(fixture.engineRequests().length).toBe(secondEngineRequests + 1);
  const projectedRequest = fixture.engineRequests().at(-1);
  const projectedMessages = (projectedRequest?.body.messages ?? []) as Array<{
    role?: string;
    content?: unknown;
  }>;
  expect(projectedMessages[0]?.role).toBe("system");
  const bridge = String(projectedMessages[0]?.content ?? "");
  expect(bridge).toContain('<smooth-context phase="transition"');
  expect(bridge).toContain(SUMMARY_MARKER);
  expect(bridge).toContain('dropped-turns="2"');
  expect(bridge).toContain('kept-turns="6"');
  const projectedText = requestText(projectedRequest);
  expect(projectedText).not.toContain("SEED_TURN_1");
  expect(projectedText).not.toContain("SEED_TURN_2");
  expect(projectedText).toContain("SEED_TURN_3_USER");
  expect(projectedText).toContain("SEED_TURN_6_ASSISTANT");
  expect(projectedText).toContain("First foreground turn");
  expect(projectedText).toContain("Second foreground turn");
  // The progress report after the projected turn is what a restarted Host has
  // to reproduce byte for byte.
  const settledReport = (await client.request("sessionContext", {
    sessionId: session.id,
    providerId: FIXTURE_PROVIDER_ID,
  })) as ContextUsage;

  // 6. A restarted Host resumes the published checkpoint instead of rewriting it.
  const engineRequestsBeforeRestart = fixture.engineRequests().length;
  client.close();
  detach(clients, client);
  await host.stop();
  detach(hosts, host);

  host = new RuntimeHost(dataDir, 3_600_000);
  hosts.push(host);
  host.vault.initialize = () => ({
    available: false,
    message: "fixture Vault disabled",
  });
  await host.start();
  client = new HostClient(dataDir);
  clients.push(client);
  const resumedEvents: RunEvent[] = [];
  client.onEvent((event) => resumedEvents.push(event));
  await client.connect();

  const recovered = (await client.request("sessionContext", {
    sessionId: session.id,
    providerId: FIXTURE_PROVIDER_ID,
  })) as ContextUsage;
  expect(recovered.phase).toBe("transition");
  expect(recovered.categories.summary).toBe(Math.ceil(SUMMARY_TEXT.length / 4));
  expect(recovered.total).toBe(settledReport.total);
  expect(recovered.categories).toEqual(settledReport.categories);

  await sendTurn(client, resumedEvents, session.id, "Third foreground turn");
  expect(fixture.engineRequests().length).toBe(engineRequestsBeforeRestart + 1);
  const resumedStarts = resumedEvents.filter(
    (event) => event.type === "context.smooth.started",
  );
  expect(resumedStarts.at(-1)?.payload).toMatchObject({
    kind: "started",
    resumed: true,
    phase: "transition",
    summaryChars: SUMMARY_TEXT.length,
  });
  // Nothing was summarized again: the resumed controller read the checkpoint.
  expect(
    resumedEvents.some((event) => event.type === "context.smooth.summarized"),
  ).toBe(false);
  const resumedText = requestText(fixture.engineRequests().at(-1));
  expect(resumedText).toContain(SUMMARY_MARKER);
  expect(resumedText).not.toContain("SEED_TURN_1");
  expect(resumedText).toContain("SEED_TURN_3_USER");
  expect(resumedText).toContain("Third foreground turn");
  expect(await readJsonIfPresent(stateFile)).toEqual(checkpoint);

  // Explicit user recovery clears the checkpoint and re-arms the controller.
  await client.request("resetSmoothContext", { sessionId: session.id });
  expect(await readJsonIfPresent(stateFile)).toBeUndefined();
}, 300_000);
