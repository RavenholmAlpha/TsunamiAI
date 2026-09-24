import assert from "node:assert/strict";
import http from "node:http";
import { ProviderRegistry } from "../src/runtime/providers.js";
import { SecretStore } from "../src/runtime/secrets.js";
import type { ProviderConfig } from "../src/shared/contracts.js";

const server = http.createServer((request, response) => {
  const url = request.url ?? "";
  request.resume();
  request.on("end", () => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (url.endsWith("/chat/completions")) {
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "chat" } }] })}\n\n`,
      );
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "chat_call", function: { name: "read_file", arguments: JSON.stringify({ path: "README.md" }) } }] } }] })}\n\n`,
      );
    } else if (url.endsWith("/responses")) {
      response.write(
        `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "responses" })}\n\n`,
      );
      response.write(
        `data: ${JSON.stringify({ type: "response.output_item.added", item: { type: "function_call", call_id: "responses_call", name: "read_file" } })}\n\n`,
      );
      response.write(
        `data: ${JSON.stringify({ type: "response.function_call_arguments.delta", item_id: "responses_call", delta: JSON.stringify({ path: "README.md" }) })}\n\n`,
      );
    } else if (url.endsWith("/messages")) {
      response.write(
        `data: ${JSON.stringify({ type: "content_block_start", content_block: { type: "tool_use", id: "anthropic_call", name: "read_file" } })}\n\n`,
      );
      response.write(
        `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "anthropic" } })}\n\n`,
      );
      response.write(
        `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "input_json_delta", partial_json: JSON.stringify({ path: "README.md" }) } })}\n\n`,
      );
    }
    response.write("data: [DONE]\n\n");
    response.end();
  });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address === "object");
const secrets = new SecretStore(process.cwd());
const registry = new ProviderRegistry(secrets);
const base: Omit<ProviderConfig, "id" | "name" | "protocol"> = {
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
  const cases: Array<{
    protocol: ProviderConfig["protocol"];
    expectedText: string;
  }> = [
    { protocol: "openai-chat", expectedText: "chat" },
    { protocol: "openai-responses", expectedText: "responses" },
    { protocol: "anthropic", expectedText: "anthropic" },
  ];
  const results: string[] = [];
  for (const item of cases) {
    const provider: ProviderConfig = {
      ...base,
      id: item.protocol,
      name: item.protocol,
      protocol: item.protocol,
    };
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
    assert.equal(result.text, item.expectedText);
    assert.equal(result.toolCalls[0]?.name, "read_file");
    results.push(`${item.protocol}:ok`);
  }
  console.log(JSON.stringify({ ok: true, results }));
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
