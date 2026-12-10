import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";
import type { ProviderProtocol } from "../src/shared/contracts.js";

type Protocol = Extract<
  ProviderProtocol,
  "openai-chat" | "openai-responses" | "anthropic"
>;

const expectedPath: Record<Protocol, string> = {
  "openai-chat": "/v1/chat/completions",
  "openai-responses": "/v1/responses",
  anthropic: "/v1/messages",
};

function writeSse(
  response: http.ServerResponse,
  events: Array<Record<string, unknown>>,
  anthropic: boolean,
): void {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) {
    if (anthropic) response.write(`event: ${String(event.type)}\n`);
    response.write(`data: ${JSON.stringify(event)}\n\n`);
  }
  if (!anthropic) response.write("data: [DONE]\n\n");
  response.end();
}

function chatEvents(turn: number): Array<Record<string, unknown>> {
  if (turn === 1)
    return [
      {
        id: "chat_first",
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_chat",
                  type: "function",
                  function: {
                    name: "write_file",
                    arguments: '{"path":"result.txt",',
                  },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      {
        id: "chat_first",
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  function: { arguments: '"content":"chat wrote\\n"}' },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      },
    ];
  return [
    {
      id: "chat_final",
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: "chat final" },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    },
  ];
}

function responseEvents(turn: number): Array<Record<string, unknown>> {
  const response = {
    id: `resp_${turn}`,
    status: "completed",
    output: [],
    usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
  };
  if (turn === 1) {
    const item = {
      id: "fc_responses",
      type: "function_call",
      call_id: "call_responses",
      name: "write_file",
      arguments: '{"path":"result.txt","content":"responses wrote\\n"}',
      status: "completed",
    };
    return [
      {
        type: "response.output_item.added",
        sequence_number: 0,
        output_index: 0,
        item: { ...item, arguments: "", status: "in_progress" },
      },
      {
        type: "response.function_call_arguments.delta",
        sequence_number: 1,
        output_index: 0,
        item_id: item.id,
        delta: '{"path":"result.txt",',
      },
      {
        type: "response.function_call_arguments.delta",
        sequence_number: 2,
        output_index: 0,
        item_id: item.id,
        delta: '"content":"responses wrote\\n"}',
      },
      {
        type: "response.output_item.done",
        sequence_number: 3,
        output_index: 0,
        item,
      },
      { type: "response.completed", sequence_number: 4, response },
    ];
  }
  const item = {
    id: "msg_responses",
    type: "message",
    role: "assistant",
    status: "completed",
    content: [
      { type: "output_text", text: "responses final", annotations: [] },
    ],
  };
  return [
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
      delta: "responses final",
    },
    {
      type: "response.output_item.done",
      sequence_number: 2,
      output_index: 0,
      item,
    },
    { type: "response.completed", sequence_number: 3, response },
  ];
}

function anthropicEvents(turn: number): Array<Record<string, unknown>> {
  const tool = turn === 1;
  const block = tool
    ? {
        type: "tool_use",
        id: "toolu_anthropic",
        name: "write_file",
        input: {},
      }
    : { type: "text", text: "" };
  const delta = tool
    ? {
        type: "input_json_delta",
        partial_json: '{"path":"result.txt","content":"anthropic wrote\\n"}',
      }
    : { type: "text_delta", text: "anthropic final" };
  return [
    {
      type: "message_start",
      message: {
        id: `msg_anthropic_${turn}`,
        type: "message",
        role: "assistant",
        content: [],
        model: "fixture",
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: tool ? "tool_use" : "end_turn" },
      usage: { output_tokens: 2 },
    },
    { type: "message_stop" },
  ];
}

async function runProtocol(protocol: Protocol): Promise<void> {
  const bodies: Array<Record<string, unknown>> = [];
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), `tsunami-engine-${protocol}-`),
  );
  const projectRoot = path.join(root, "project with spaces");
  await fs.mkdir(projectRoot);
  const server = http.createServer((request, response) => {
    if (
      new URL(request.url ?? "/", "http://127.0.0.1").pathname !==
      expectedPath[protocol]
    ) {
      response.writeHead(404);
      response.end();
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      assert(body && typeof body === "object" && !Array.isArray(body));
      bodies.push(body as Record<string, unknown>);
      const turn = bodies.length;
      writeSse(
        response,
        protocol === "openai-chat"
          ? chatEvents(turn)
          : protocol === "openai-responses"
            ? responseEvents(turn)
            : anthropicEvents(turn),
        protocol === "anthropic",
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  const adapter = new EngineAdapter({
    projectRoot,
    agentDir: path.join(root, "agent"),
    model: {
      protocol,
      modelId: "fixture",
      // Engine's Anthropic adapter appends /v1/messages to the API root, while
      // its OpenAI adapters append /chat/completions or /responses to /v1.
      baseUrl: `http://127.0.0.1:${address.port}${protocol === "anthropic" ? "" : "/v1"}`,
      apiKey: "fixture-secret",
    },
    persistSession: true,
    sessionId: `protocol-${protocol}`,
    permissionMode: "yolo",
    includeCompatibilityTools: true,
  });
  try {
    assert.equal(adapter.status.available, true, adapter.status.reason);
    const result = await adapter.run({
      message: `Write result.txt with the ${protocol} result, then report success.`,
      timeoutMs: 60_000,
    });
    assert.equal(result.accepted, true, result.error);
    assert.equal(result.settled, true, result.error);
    assert.equal(result.error, undefined);
    assert.match(
      result.assistantText,
      new RegExp(
        `${protocol === "openai-chat" ? "chat" : protocol === "openai-responses" ? "responses" : "anthropic"} final`,
      ),
    );
    assert.equal(
      bodies.length,
      2,
      `${protocol} did not complete a tool round trip`,
    );
    assert.match(
      await fs.readFile(path.join(projectRoot, "result.txt"), "utf8"),
      /wrote\n/,
    );
    assert.ok(
      result.events.some((event) => event.type === "tool_execution_start"),
    );
    assert.ok(
      result.events.some((event) => event.type === "tool_execution_end"),
    );
    assert.ok(result.events.some((event) => event.type === "agent_settled"));
    const second = JSON.stringify(bodies[1]);
    assert.match(second, /Wrote result\.txt/);
    console.log(
      JSON.stringify({
        protocol,
        requests: bodies.length,
        events: result.events.length,
        text: result.assistantText,
      }),
    );
  } finally {
    await adapter.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}

for (const protocol of [
  "openai-chat",
  "openai-responses",
  "anthropic",
] as const)
  await runProtocol(protocol);

async function runAuthFailure(): Promise<void> {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-engine-error-"),
  );
  const projectRoot = path.join(root, "project");
  await fs.mkdir(projectRoot);
  const server = http.createServer((_request, response) => {
    response.writeHead(401, { "content-type": "application/json" });
    response.end(
      JSON.stringify({ error: { message: "fixture auth failure" } }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  const adapter = new EngineAdapter({
    projectRoot,
    agentDir: path.join(root, "agent"),
    model: {
      protocol: "openai-chat",
      modelId: "fixture",
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      apiKey: "wrong-key",
    },
    persistSession: false,
  });
  try {
    const result = await adapter.run({
      message: "Say hello",
      timeoutMs: 30_000,
    });
    assert.equal(result.accepted, false);
    assert.match(result.error ?? "", /401|auth failure|error/i);
    const errorText = result.events
      .map((event) => JSON.stringify(event.raw))
      .join("\n");
    assert.match(errorText, /401|auth failure|stopReason.*error|errorMessage/i);
    assert.equal(result.assistantText, "");
    console.log(
      JSON.stringify({
        protocol: "openai-chat",
        error: "401",
        events: result.events.length,
      }),
    );
  } finally {
    await adapter.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}

await runAuthFailure();
