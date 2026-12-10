import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildPermissionExtension,
  EngineAdapter,
} from "../src/runtime/engine-adapter.js";

const roots: string[] = [];
const servers: http.Server[] = [];
const adapters: EngineAdapter[] = [];

afterEach(async () => {
  for (const adapter of adapters.splice(0)) await adapter.dispose();
  for (const server of servers.splice(0))
    await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const dir of roots.splice(0))
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** Provider fixture that records the Authorization header of each request. */
async function startProvider(seen: string[]): Promise<string> {
  const server = http.createServer((request, response) => {
    seen.push(String(request.headers.authorization ?? ""));
    request.resume();
    request.on("end", () => {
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
    throw new Error("fixture provider did not bind");
  return `http://127.0.0.1:${address.port}/v1`;
}

describe("Engine API key handling", () => {
  it("escapes literal keys so Engine does not interpolate or execute them", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-key-"));
    roots.push(dir);
    const file = path.join(dir, "ext.mjs");
    await fs.writeFile(
      file,
      buildPermissionExtension({
        projectRoot: dir,
        permissionMode: "auto",
        includeCompatibilityTools: false,
        mutatingVaultTools: [],
      }),
    );
    process.env.TSUNAMI_ENGINE_API_KEY = "sk-should-be-scrubbed";
    const ext = (await import(pathToFileURL(file).href)) as {
      escapeConfigLiteral: (value: string) => string;
    };
    // Shell tools copy process.env; the key must be gone once Engine loads us.
    expect(process.env.TSUNAMI_ENGINE_API_KEY).toBeUndefined();
    expect(ext.escapeConfigLiteral("sk-plain")).toBe("sk-plain");
    expect(ext.escapeConfigLiteral("a$HOME")).toBe("a$$HOME");
    expect(ext.escapeConfigLiteral("!rm -rf")).toBe("$!rm -rf");
  });

  it("still authenticates the provider after scrubbing the env var", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-key-engine-"),
    );
    roots.push(root);
    const projectRoot = path.join(root, "project");
    await fs.mkdir(projectRoot, { recursive: true });
    const seen: string[] = [];
    const key = "sk-test$PATH!x";
    const adapter = new EngineAdapter({
      projectRoot,
      engineRoot: process.env.TSUNAMI_ENGINE_ROOT ?? path.resolve("engine"),
      agentDir: path.join(root, "agent"),
      model: {
        protocol: "openai-chat",
        baseUrl: await startProvider(seen),
        modelId: "fixture",
        apiKey: key,
      },
      persistSession: false,
      approveProject: true,
    });
    adapters.push(adapter);
    expect(adapter.status.available, adapter.status.reason).toBe(true);
    const result = await adapter.run({ message: "ping", timeoutMs: 60_000 });
    expect(result.accepted, result.error).toBe(true);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toBe(`Bearer ${key}`);
  }, 120_000);
});
