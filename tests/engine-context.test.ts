import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";

const roots: string[] = [];
const adapters: EngineAdapter[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  for (const adapter of adapters.splice(0)) await adapter.dispose();
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

describe("Engine RPC context propagation", () => {
  it("sends TSUNAMI system prompt, AGENTS.md context, and managed skills to the model", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-engine-context-"),
    );
    roots.push(root);
    const project = path.join(root, "project");
    const skill = path.join(root, "managed-skill");
    await fs.mkdir(project, { recursive: true });
    await fs.mkdir(skill, { recursive: true });
    await fs.writeFile(
      path.join(project, "AGENTS.md"),
      "# Project rules\nAGENTS_CONTEXT_MARKER\n",
    );
    await fs.writeFile(
      path.join(skill, "SKILL.md"),
      "---\nname: fixture-skill\ndescription: SKILL_DESCRIPTION_MARKER\n---\n\nUse this skill when asked.\n",
    );

    let requestBody = "";
    const server = http.createServer((request, response) => {
      if (!request.url?.endsWith("/chat/completions")) {
        response.writeHead(404);
        response.end();
        return;
      }
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        requestBody = Buffer.concat(chunks).toString("utf8");
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(
          "data: " +
            JSON.stringify({
              choices: [
                {
                  delta: { content: "context received" },
                  finish_reason: "stop",
                },
              ],
            }) +
            "\n\ndata: [DONE]\n\n",
        );
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    expect(address && typeof address === "object").toBe(true);
    if (!address || typeof address !== "object") return;

    const adapter = new EngineAdapter({
      projectRoot: project,
      engineRoot: path.resolve("engine"),
      agentDir: path.join(root, "agent"),
      model: {
        protocol: "openai-chat",
        baseUrl: "http://127.0.0.1:" + address.port + "/v1",
        modelId: "fixture",
        apiKey: "fixture",
      },
      systemPrompt: "TSUNAMI_SYSTEM_MARKER",
      skillPaths: [skill],
      persistSession: false,
      approveProject: true,
    });
    adapters.push(adapter);

    const result = await adapter.run({
      message: "Say hello.",
      timeoutMs: 30_000,
    });

    expect(result.accepted, result.error).toBe(true);
    expect(result.settled, result.error).toBe(true);
    expect(requestBody).toContain("TSUNAMI_SYSTEM_MARKER");
    expect(requestBody).toContain("AGENTS_CONTEXT_MARKER");
    expect(requestBody).toContain("SKILL_DESCRIPTION_MARKER");
  }, 45_000);
});
