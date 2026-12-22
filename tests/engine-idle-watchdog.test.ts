import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    // Windows keeps the directory locked briefly after the Engine child exits.
    // Cleanup must not fail a run whose assertions already passed.
    try {
      await fs.rm(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    } catch {
      // A leftover temp dir is harmless; the OS reclaims it.
    }
  }
});

/**
 * A stand-in Engine RPC process that accepts the prompt and then stays alive
 * forever without ever emitting agent_settled. Uses only globals so the
 * temp-dir module system does not matter.
 */
const SILENT_PI = `
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let index = buffer.indexOf("\\n");
  while (index >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    index = buffer.indexOf("\\n");
    if (!line.trim()) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (parsed && typeof parsed.id === "string") {
      // Accept every command, then report no further activity at all.
      const accept = () => report({ type: "response", id: parsed.id, success: true });
      if (parsed.type === "prompt") onPrompt(accept);
      else accept();
    }
  }
});
// Keep the process alive with no further output.
setInterval(() => {}, 1000);
function report(event) {
  process.stdout.write(JSON.stringify(event) + "\\n");
}
`;

async function makeSilentEngineRoot(onPrompt = "accept()"): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-idle-engine-"));
  roots.push(root);
  await fs.writeFile(
    path.join(root, "rpc-entry.js"),
    `${SILENT_PI}\nfunction onPrompt(accept) {${onPrompt}}\n`,
    "utf8",
  );
  return root;
}

it("fails a run closed when Engine accepts the prompt and then goes silent", async () => {
  const engineRoot = await makeSilentEngineRoot();
  const projectRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-idle-proj-"),
  );
  roots.push(projectRoot);

  const adapter = new EngineAdapter({
    projectRoot,
    engineRoot,
    model: {
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:1/v1",
      modelId: "fixture",
      apiKey: "sk-fixture",
    },
    persistSession: false,
    enableTools: false,
  });

  try {
    expect(adapter.status.available, adapter.status.reason).toBe(true);
    const started = Date.now();
    // Without the watchdog this await never returns: the host waited on
    // agent_settled forever, leaving the run stuck in "running".
    const result = await adapter.run({
      message: "hello",
      timeoutMs: 30_000,
      idleTimeoutMs: 6_000,
    });
    const elapsed = Date.now() - started;

    expect(result.settled).toBe(false);
    expect(result.error ?? "").toMatch(/no activity/i);
    expect(result.error ?? "").toMatch(/agent_settled/);
    // It must give up on the idle budget, not on the 30s command timeout.
    expect(elapsed).toBeLessThan(25_000);
  } finally {
    await adapter.dispose();
  }
}, 60_000);

it("does not count the time in which the Host works on a tool call", async () => {
  const engineRoot = await makeSilentEngineRoot();
  const projectRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-idle-proj-"),
  );
  roots.push(projectRoot);
  let working = true;
  const adapter = new EngineAdapter({
    projectRoot,
    engineRoot,
    model: {
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:1/v1",
      modelId: "fixture",
      apiKey: "sk-fixture",
    },
    persistSession: false,
    enableTools: false,
    mcpTools: {
      url: "http://127.0.0.1:1/call",
      token: "fixture",
      tools: [],
      busy: () => working,
    },
  });
  const work = setTimeout(() => {
    working = false;
  }, 4_000);
  try {
    const result = await adapter.run({
      message: "hello",
      timeoutMs: 30_000,
      idleTimeoutMs: 1_000,
    });
    expect(working).toBe(false);
    expect(result.error ?? "").toMatch(/no activity/i);
  } finally {
    clearTimeout(work);
    await adapter.dispose();
  }
}, 60_000);

/** How a run ends with an Engine that is told what to do with its second prompt. */
async function runWith(onPrompt: string) {
  const engineRoot = await makeSilentEngineRoot(`
    if (!globalThis.hasStarted) {
      globalThis.hasStarted = true;
      accept();
      report({ type: "agent_settled" });
      return;
    }
    ${onPrompt}`);
  const projectRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-idle-proj-"),
  );
  roots.push(projectRoot);
  const adapter = new EngineAdapter({
    projectRoot,
    engineRoot,
    model: {
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:1/v1",
      modelId: "fixture",
      apiKey: "sk-fixture",
    },
    persistSession: false,
    enableTools: false,
  });
  try {
    // The time that its process takes to start is not measured.
    await adapter.run({ message: "hello", timeoutMs: 30_000 });
    const { events, error } = await adapter.run({
      message: "hello",
      timeoutMs: 1_000,
      idleTimeoutMs: 1_000,
    });
    return { events: events.map(({ type }) => type), error };
  } finally {
    await adapter.dispose();
  }
}

it("gives Engine more time, but not any time, to write the summary of a compaction", async () => {
  const start = 'report({ type: "compaction_start" });';
  const end = (then = "") =>
    `setTimeout(() => { report({ type: "compaction_end" }); ${then} }, 4000);`;
  // Engine compacts during a run, or before it accepts the prompt.
  const [during, endless, before, neverAccepted] = await Promise.all([
    runWith(`accept(); ${start} ${end()}`),
    runWith(`accept(); ${start}`),
    runWith(`${start} ${end("accept();")}`),
    runWith(start),
  ]);
  const events = ["compaction_start", "compaction_end"];
  // The silence after it counts as before.
  expect(during).toEqual({
    events,
    error: expect.stringContaining("no activity for 1s"),
  });
  expect(before).toEqual(during);
  expect(endless).toEqual({
    events: ["compaction_start"],
    error: expect.stringContaining("no activity for 6s"),
  });
  expect(neverAccepted).toEqual({
    events: ["compaction_start"],
    error: "Timed out waiting for Engine RPC response to prompt",
  });
}, 60_000);
