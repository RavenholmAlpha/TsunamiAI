import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";
import {
  DEFAULT_VAULT_TOOLS_CONFIG,
  vaultToolsPrompt,
} from "../src/runtime/vault-tools.js";

const roots: string[] = [];
const servers: http.Server[] = [];
const adapters: EngineAdapter[] = [];

afterEach(async () => {
  for (const adapter of adapters.splice(0)) await adapter.dispose();
  for (const server of servers.splice(0))
    await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const dir of roots.splice(0)) {
    try {
      await fs.rm(dir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    } catch {
      // Windows may hold the dir briefly after Engine exits; harmless.
    }
  }
});

/** Provider that records every request body Engine sends upstream. */
async function recordingProvider(sink: string[]): Promise<string> {
  const server = http.createServer((request, response) => {
    if (!request.url?.endsWith("/chat/completions")) {
      response.writeHead(404);
      response.end();
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      sink.push(Buffer.concat(chunks).toString("utf8"));
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "ack" }, finish_reason: "stop" }] })}\n\n`,
      );
      response.write("data: [DONE]\n\n");
      response.end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address !== "object")
    throw new Error("recording provider did not bind");
  return `http://127.0.0.1:${address.port}/v1`;
}

async function runWithPrompt(systemPrompt: string): Promise<string[]> {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-vault-prompt-"),
  );
  roots.push(root);
  const projectRoot = path.join(root, "project");
  await fs.mkdir(projectRoot, { recursive: true });
  const bodies: string[] = [];
  const baseUrl = await recordingProvider(bodies);
  const adapter = new EngineAdapter({
    projectRoot,
    engineRoot: process.env.TSUNAMI_ENGINE_ROOT ?? path.resolve("engine"),
    agentDir: path.join(root, "agent"),
    model: {
      protocol: "openai-chat",
      baseUrl,
      modelId: "fixture",
      apiKey: "fixture",
    },
    persistSession: false,
    approveProject: true,
    systemPrompt,
  });
  adapters.push(adapter);
  expect(adapter.status.available, adapter.status.reason).toBe(true);
  const result = await adapter.run({ message: "ping", timeoutMs: 60_000 });
  expect(result.accepted, result.error).toBe(true);
  return bodies;
}

describe("Vault usage guidance reaches the model", () => {
  it("sends the vault_* instructions to the provider", async () => {
    const guidance = vaultToolsPrompt(DEFAULT_VAULT_TOOLS_CONFIG);
    expect(guidance, "generator produced guidance").not.toBe("");
    const bodies = await runWithPrompt(`You are TSUNAMI.\n\n${guidance}`);
    const sent = bodies.find((body) => body.includes("vault_snapshot"));
    // Registering tools makes them callable; this is the evidence the model is
    // actually told when to reach for them.
    expect(sent, "Engine forwarded the guidance upstream").toBeDefined();
    expect(sent).toContain("vault_claim_scope");
    expect(sent).toContain("vault_commit");
    expect(sent).toContain("shared, traceable memory");
  }, 120_000);

  it("sends no guidance when promptGuidance is disabled", async () => {
    const guidance = vaultToolsPrompt({
      ...DEFAULT_VAULT_TOOLS_CONFIG,
      promptGuidance: false,
    });
    expect(guidance).toBe("");
    const bodies = await runWithPrompt("You are TSUNAMI.");
    expect(bodies.length, "Engine sent a request").toBeGreaterThan(0);
    expect(bodies.some((body) => body.includes("vault_snapshot"))).toBe(false);
  }, 120_000);
});
