import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { groupTranscript } from "../src/renderer/conversation.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { brokenOff, RuntimeStore } from "../src/runtime/store.js";
import type { Message, RunEvent } from "../src/shared/contracts.js";

/** What a run had said stays in the session if it never gets to its final answer. */
const cleanups: Array<() => Promise<unknown>> = [];
let root: string;

beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-unfinished-")),
  );
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function open() {
  const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
  await host.start();
  cleanups.push(() => host.stop());
  const client = new HostClient(host.dataDir);
  cleanups.push(async () => client.close());
  const events: RunEvent[] = [];
  client.onEvent((event) => events.push(event));
  await client.request("hostStatus");
  return { client, events };
}

/** The n-th request to the model is answered by the n-th function. */
async function model(
  ...answers: Array<(response: http.ServerResponse) => void>
): Promise<string> {
  const server = http.createServer((request, response) => {
    request.resume();
    request.on("end", () => answers.shift()?.(response));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const address = server.address();
  if (!address || typeof address !== "object") throw new Error("No model port");
  return `http://127.0.0.1:${address.port}/v1`;
}

const say =
  (...parts: string[]) =>
  (response: http.ServerResponse) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const content of parts)
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
      );
  };

const breakOff =
  (...parts: string[]) =>
  (response: http.ServerResponse) => {
    say(...parts)(response);
    setTimeout(() => response.destroy(), 300);
  };

const finish = (content: string) => (response: http.ServerResponse) => {
  say(content)(response);
  response.end(
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
  );
};

const callTool =
  (name: string, args: object) => (response: http.ServerResponse) => {
    const call = {
      index: 0,
      id: "call-1",
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] }, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
    );
  };

async function ask(client: HostClient, baseUrl: string) {
  const rootPath = path.join(root, "project");
  await fs.mkdir(rootPath);
  const project = (await client.request("createProject", { rootPath })) as {
    id: string;
  };
  await client.request("saveProvider", {
    id: "fixture",
    name: "Fixture",
    protocol: "openai-chat",
    baseUrl,
    modelId: "fixture",
    contextWindow: 32_768,
    apiKey: "fixture",
    tools: true,
    enabled: true,
  });
  const session = (await client.request("createSession", {
    projectId: project.id,
    mode: "execute",
  })) as { id: string };
  const run = (await client.request("sendMessage", {
    sessionId: session.id,
    projectId: project.id,
    prompt: "Where is the phase stationary?",
    mode: "execute",
    permissionMode: "ask",
    providerId: "fixture",
  })) as { runId: string };
  return { projectId: project.id, sessionId: session.id, runId: run.runId };
}

const said = async (
  client: HostClient,
  ids: { projectId: string; sessionId: string },
) =>
  (
    (await client.request("listSessionMessages", ids)) as { items: Message[] }
  ).items
    .filter((message) => message.role === "assistant" && !message.toolName)
    .map((message) => message.text);

const spoken = (events: RunEvent[]) =>
  events
    .filter((event) => event.type === "assistant.delta")
    .map((event) => event.payload.text)
    .join("");

it("keeps what was said when the user stops the run", async () => {
  const { client, events } = await open();
  const ids = await ask(
    client,
    await model(say("The phase ", "is stationary")),
  );
  await expect
    .poll(() => spoken(events), { timeout: 45_000 })
    .toBe("The phase is stationary");
  await client.request("abortRun", { runId: ids.runId });
  await expect
    .poll(() => events.find((event) => event.type === "run.cancelled"))
    .toMatchObject({ runId: ids.runId, sessionId: ids.sessionId });
  expect(await said(client, ids)).toEqual([
    "The phase is stationary\n\n（已停止，回答没有完成。）",
  ]);
}, 90_000);

it("shows that the stop ended a call in the row of the call, above what was said", async () => {
  const { client, events } = await open();
  const ids = await ask(
    client,
    await model((response) => {
      say("I write it down.")(response);
      const call = {
        index: 0,
        id: "call-1",
        type: "function",
        function: { name: "write", arguments: '{"path":"a.md","content":"0"}' },
      };
      response.end(
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] }, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
      );
    }),
  );
  // The call waits for the user's leave.
  await expect
    .poll(() => events.some((event) => event.type === "approval.created"), {
      timeout: 45_000,
    })
    .toBe(true);
  await client.request("abortRun", { runId: ids.runId });
  /** What the conversation shows: a text, or the rows of a list of tool calls. */
  const shown = async () =>
    groupTranscript(
      (
        (await client.request("listSessionMessages", ids)) as {
          items: Message[];
        }
      ).items,
    ).map((block) =>
      block.kind === "activity"
        ? block.calls.map(
            ({ call, result }) => `${call.toolName}: ${result?.toolState}`,
          )
        : block.kind === "message" && block.message.text,
    );
  await expect
    .poll(shown, { timeout: 10_000 })
    .toEqual([
      "Where is the phase stationary?",
      ["write: cancelled"],
      "I write it down.\n\n（已停止，回答没有完成。）",
    ]);
}, 90_000);

it("keeps what was said when the model fails", async () => {
  const { client, events } = await open();
  const ids = await ask(
    client,
    await model(breakOff("The phase ", "is stationary"), (response) => {
      response.writeHead(400, { "content-type": "application/json" });
      response.end('{"error":{"message":"no more credit"}}');
    }),
  );
  await expect
    .poll(() => events.some((event) => event.type === "run.failed"), {
      timeout: 60_000,
    })
    .toBe(true);
  const [answer, reason, ...more] = await said(client, ids);
  expect(answer).toBe("The phase is stationary");
  expect(reason).toMatch(
    /^模型没有完成这次回答。原因见下。\n\n.*no more credit/,
  );
  expect(more).toEqual([]);
}, 90_000);

it("keeps what was said when the Host was lost, and explains the end", async () => {
  const store = new RuntimeStore(path.join(root, "data"));
  const project = store.createProject({ rootPath: root, name: "project" });
  const lost = (prompt: string, ...events: Array<[string, object]>) => {
    const session = store.createSession(project.id, prompt);
    store.addMessage(session.id, "user", prompt);
    const run = store.createRun(session.id);
    store.updateRun(run.id, "running");
    for (const [type, payload] of events)
      store.emit({
        type,
        projectId: project.id,
        sessionId: session.id,
        runId: run.id,
        payload: payload as Record<string, unknown>,
      });
    return { projectId: project.id, sessionId: session.id, runId: run.id };
  };
  const speaking = lost(
    "speaking",
    ["assistant.delta", { text: "I look it up." }],
    ["tool.prepared", { toolCallId: "1", tool: "read" }],
    ["tool.succeeded", { toolCallId: "1", tool: "read" }],
    ["assistant.delta", { text: "The ph" }],
    ["run.retrying", { attempt: 1 }],
    ["assistant.delta", { text: "The phase " }],
    ["assistant.delta", { text: "is stationary" }],
    ["run.retrying", { attempt: 2 }],
  );
  const silent = lost("silent", ["run.started", {}]);
  const acting = lost(
    "acting",
    ["tool.prepared", { toolCallId: "1", tool: "bash" }],
    ["tool.running", { toolCallId: "1", tool: "bash" }],
  );
  store.close();

  const { client } = await open();
  const interrupted = "（后台服务意外结束，这次任务没有完成。可以重新发送。）";
  expect(await said(client, speaking)).toEqual([
    `I look it up.\n\nThe phase is stationary\n\n${interrupted}`,
  ]);
  expect(await said(client, silent)).toEqual([interrupted]);
  expect(await said(client, acting)).toEqual([
    "（后台服务意外结束，当时有工具正在执行，无法确定它是否已经生效。请先检查结果，再决定是否重新发送。）",
  ]);
  const { events } = (await client.request("snapshot")) as {
    events: RunEvent[];
  };
  for (const { runId, sessionId } of [speaking, silent, acting])
    expect(
      events.filter(
        (event) =>
          event.runId === runId &&
          ["run.interrupted", "run.unknown"].includes(event.type),
      ),
    ).toMatchObject([{ sessionId }]);
}, 90_000);

it("takes the complete answer that came after a broken one", async () => {
  const { client, events } = await open();
  let unexpected = 0;
  const ids = await ask(
    client,
    await model(
      breakOff("The phase "),
      finish("The phase is stationary at zero."),
      (response) => {
        unexpected++;
        finish("Asked again.")(response);
      },
    ),
  );
  await expect
    .poll(
      () =>
        events
          .map((event) => event.type)
          .filter((type) => ["run.finished", "run.failed"].includes(type)),
      { timeout: 60_000 },
    )
    .toEqual(["run.finished"]);
  expect(events.filter((event) => event.type === "run.retrying")).toMatchObject(
    [{ ...ids, payload: { attempt: 1, error: "terminated" } }],
  );
  expect(await said(client, ids)).toEqual(["The phase is stationary at zero."]);
  expect(unexpected).toBe(0);
}, 90_000);

it("lets the model go on when the user refuses one of its tools", async () => {
  const { client, events } = await open();
  client.onEvent(({ type, payload }) => {
    if (type === "approval.created")
      void client.request("approve", {
        approvalId: payload.id,
        allowed: false,
      });
  });
  const ids = await ask(
    client,
    await model(
      callTool("write", { path: "answer.txt", content: "zero" }),
      finish("It is stationary at zero. I did not write a file."),
    ),
  );
  await expect
    .poll(() => events.some((event) => event.type === "run.finished"), {
      timeout: 60_000,
    })
    .toBe(true);
  expect((await said(client, ids)).at(-1)).toBe(
    "It is stationary at zero. I did not write a file.",
  );
  await expect(
    fs.access(path.join(root, "project", "answer.txt")),
  ).rejects.toThrow("ENOENT");
}, 90_000);

it.each([
  ["Run:\n```python\nrate = 1", "Run:\n```python\nrate = 1\n```"],
  ["~~~\nA fence of ``` inside", "~~~\nA fence of ``` inside\n~~~"],
  ["Done:\n```\nrate = 1\n```", "Done:\n```\nrate = 1\n```"],
  ["$$\nW = 1", "$$\nW = 1"],
  [
    "1. Run this:\n\n   ```bash\n   python run.py",
    "1. Run this:\n\n   ```bash\n   python run.py\n   ```",
  ],
])("puts the note below a code block that is left open: %j", (text, closed) => {
  expect(brokenOff(text, "cutOff", "en-US")).toBe(
    `${closed}\n\n(The answer reached the output limit of the model and breaks off here. Send “continue” to go on.)`,
  );
});
