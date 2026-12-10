import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

it("uses the Codex OAuth credential with Engine's Codex responses protocol", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-codex-engine-"),
  );
  roots.push(root);
  const token = [
    Buffer.from('{"alg":"none"}').toString("base64url"),
    Buffer.from(
      JSON.stringify({
        "https://api.openai.com/auth": { chatgpt_account_id: "test-account" },
      }),
    ).toString("base64url"),
    "signature",
  ].join(".");
  const requests: Array<{ path: string; authorization: string | undefined }> =
    [];
  const server = http.createServer((request, response) => {
    requests.push({
      path: request.url ?? "",
      authorization: request.headers.authorization,
    });
    response.writeHead(200, { "content-type": "text/event-stream" });
    const item = {
      id: "msg_fixture",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [
        { type: "output_text", text: "Codex fixture OK", annotations: [] },
      ],
    };
    for (const event of [
      {
        type: "response.output_item.added",
        sequence_number: 0,
        output_index: 0,
        item: { ...item, status: "in_progress", content: [] },
      },
      {
        type: "response.output_text.delta",
        sequence_number: 1,
        output_index: 0,
        item_id: item.id,
        content_index: 0,
        delta: "Codex fixture OK",
      },
      {
        type: "response.output_item.done",
        sequence_number: 2,
        output_index: 0,
        item,
      },
      {
        type: "response.completed",
        sequence_number: 3,
        response: {
          id: "resp_fixture",
          status: "completed",
          output: [item],
          usage: { input_tokens: 4, output_tokens: 3, total_tokens: 7 },
        },
      },
    ])
      response.write(`data: ${JSON.stringify(event)}\n\n`);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No fixture address");
  const adapter = new EngineAdapter({
    projectRoot: root,
    model: {
      protocol: "openai-codex",
      baseUrl: `http://127.0.0.1:${address.port}`,
      modelId: "gpt-5.6-luna",
      oauthCredential: {
        type: "oauth",
        access: token,
        refresh: "fixture-refresh",
        expires: Date.now() + 3600000,
      },
    },
    persistSession: false,
    enableTools: false,
  });
  try {
    const result = await adapter.run({ message: "Say OK", timeoutMs: 30_000 });
    expect(result.accepted, result.error).toBe(true);
    expect(result.settled, result.error).toBe(true);
    expect(result.assistantText).toContain("Codex fixture OK");
    expect(requests).toContainEqual({
      path: "/codex/responses",
      authorization: `Bearer ${token}`,
    });
  } finally {
    await adapter.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 40_000);
