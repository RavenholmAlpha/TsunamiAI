import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";

let requests = 0;
const server = http.createServer((request, response) => {
  if (!request.url?.endsWith("/chat/completions")) {
    response.writeHead(404);
    response.end();
    return;
  }
  request.resume();
  request.on("end", () => {
    requests += 1;
    const event =
      requests === 1
        ? {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "pi_write",
                      function: {
                        name: "write",
                        arguments: JSON.stringify({
                          path: "engine-result.txt",
                          content: "engine rpc result\n",
                        }),
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          }
        : {
            choices: [
              {
                delta: { content: "Engine RPC completed the fixture." },
                finish_reason: "stop",
              },
            ],
          };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(`data: ${JSON.stringify(event)}\n\n`);
    response.write("data: [DONE]\n\n");
    response.end();
  });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address === "object");
const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-engine-fixture-"));
const project = path.join(root, "project");
await fs.mkdir(project, { recursive: true });
const adapter = new EngineAdapter({
  projectRoot: project,
  engineRoot: process.env.TSUNAMI_ENGINE_ROOT ?? path.resolve("engine"),
  agentDir: path.join(root, "agent"),
  model: {
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    modelId: "fixture",
    apiKey: "fixture",
  },
  persistSession: false,
  approveProject: true,
});
try {
  assert.equal(adapter.status.available, true, adapter.status.reason);
  const result = await adapter.run({
    message: "Write engine-result.txt with the fixture result.",
    timeoutMs: 60_000,
  });
  assert.equal(result.accepted, true, result.error);
  assert.equal(result.settled, true, result.error);
  assert.match(result.assistantText, /Engine RPC completed/);
  assert.equal(
    (await fs.readFile(path.join(project, "engine-result.txt"), "utf8")).replace(
      /\r\n/g,
      "\n",
    ),
    "engine rpc result\n",
  );
  console.log(
    JSON.stringify({
      ok: true,
      requests,
      events: result.events.length,
      assistantText: result.assistantText,
    }),
  );
} finally {
  await adapter.dispose();
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
