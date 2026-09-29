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
      process.stdout.write(JSON.stringify({ type: "response", id: parsed.id, success: true }) + "\\n");
    }
  }
});
// Keep the process alive with no further output.
setInterval(() => {}, 1000);
`;

async function makeSilentEngineRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-idle-engine-"));
  roots.push(root);
  await fs.writeFile(path.join(root, "rpc-entry.js"), SILENT_PI, "utf8");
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
