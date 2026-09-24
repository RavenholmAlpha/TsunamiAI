import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { ProviderRegistry } from "../src/runtime/providers.js";
import { SecretStore } from "../src/runtime/secrets.js";
import { RuntimeStore } from "../src/runtime/store.js";
import type { ProviderConfig } from "../src/shared/contracts.js";

const server = http.createServer((request, response) => {
  if (request.url !== "/v1/chat/completions") {
    response.writeHead(404);
    response.end();
    return;
  }
  let body = "";
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => {
    assert.match(body, /tools/);
    const toolEvent = {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call_fixture",
                function: {
                  name: "read_file",
                  arguments: JSON.stringify({ path: "README.md" }),
                },
              },
            ],
          },
        },
      ],
    };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(
      `data: ${JSON.stringify({ choices: [{ delta: { content: "fixture" } }] })}\n\n`,
    );
    response.write(`data: ${JSON.stringify(toolEvent)}\n\n`);
    response.write("data: [DONE]\n\n");
    response.end();
  });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address === "object");
const root = await fs.mkdtemp(
  path.join(os.tmpdir(), "tsunami-provider-smoke-"),
);
const store = new RuntimeStore(root);
const secrets = new SecretStore(root);
const registry = new ProviderRegistry(secrets);
const provider: ProviderConfig = {
  id: "fixture",
  name: "Fixture",
  protocol: "openai-chat",
  baseUrl: `http://127.0.0.1:${address.port}/v1`,
  modelId: "fixture",
  hasCredential: false,
  capabilities: {
    tools: true,
    images: false,
    reasoning: false,
    parallelTools: true,
  },
  enabled: true,
  updatedAt: new Date().toISOString(),
};
try {
  const result = await registry.complete(
    provider,
    [{ role: "user", content: "Use a tool" }],
    [
      {
        name: "read_file",
        description: "Read",
        parameters: { type: "object" },
      },
    ],
    new AbortController().signal,
    () => {},
  );
  assert.equal(result.text, "fixture");
  assert.equal(result.toolCalls[0]?.name, "read_file");
  console.log(
    JSON.stringify({
      ok: true,
      text: result.text,
      tool: result.toolCalls[0]?.name,
    }),
  );
} finally {
  store.close();
  await fs.rm(root, { recursive: true, force: true });
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
