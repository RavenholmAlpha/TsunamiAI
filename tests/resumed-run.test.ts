import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import {
  hostArguments,
  isAlive,
  launchHostProcess,
} from "../src/desktop/host-process.js";
import {
  listSciReports,
  readSciReport,
} from "../src/runtime/sci/sci-report-store.js";
import { RuntimeStore } from "../src/runtime/store.js";
import type { Message } from "../src/shared/contracts.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 30_000 });

/** What the model was sent in one request, without the system prompt. */
interface Asked {
  tools: string[];
  said: Array<{ role: string; text: string; pictures: number }>;
}

const cleanups: Array<() => Promise<unknown>> = [];
let root: string;
let dataDir: string;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ts-")));
  dataDir = path.join(root, "data");
  await fs.mkdir(dataDir);
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 10 }),
  );
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A model that does not come to the end of an answer where answer returns nothing. */
async function model(answer: (asked: Asked) => object | undefined) {
  const requests: Asked[] = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const { tools = [], messages } = JSON.parse(body) as {
        tools?: Array<{ function: { name: string } }>;
        messages: Array<{
          role: string;
          content: string | Array<{ type: string; text?: string }> | null;
        }>;
      };
      const asked: Asked = {
        tools: tools.map((tool) => tool.function.name).sort(),
        said: messages
          .filter(({ role }) => role !== "system")
          .map(({ role, content }) => {
            const parts =
              typeof content === "string"
                ? [{ type: "text", text: content }]
                : (content ?? []);
            return {
              role,
              text: parts.map(({ text }) => text ?? "").join(""),
              pictures: parts.filter(({ type }) => type === "image_url").length,
            };
          }),
      };
      requests.push(asked);
      response.writeHead(200, { "content-type": "text/event-stream" });
      const send = (choice: object) =>
        response.write(
          `data: ${JSON.stringify({ choices: [{ index: 0, ...choice }] })}\n\n`,
        );
      const delta = answer(asked);
      if (!delta) {
        send({ delta: { content: "The phase " } });
        return;
      }
      send({
        delta,
        finish_reason: "tool_calls" in delta ? "tool_calls" : "stop",
      });
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  return { requests, baseUrl: `http://127.0.0.1:${port}/v1` };
}

const call = (name: string, args: object) => ({
  tool_calls: [
    {
      index: 0,
      id: `call_${crypto.randomUUID()}`,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    },
  ],
});

/** A Host process of its own, as in the app, which can be lost at any time. */
async function startHost() {
  const { pid } = await launchHostProcess(
    process.execPath,
    [
      "--import",
      "tsx",
      path.resolve("tests/host-recovery.fixture.ts"),
      ...hostArguments(dataDir),
    ],
    { detached: false, log: () => undefined },
  );
  const client = new HostClient(dataDir);
  const lose = async () => {
    client.close();
    if (pid && isAlive(pid)) {
      if (process.platform === "win32") {
        try {
          execFileSync("taskkill", ["/pid", String(pid), "/t", "/f"], {
            stdio: "ignore",
            windowsHide: true,
          });
        } catch {
          // Already exited.
        }
      } else {
        process.kill(pid, "SIGKILL");
      }
    }
    await vi.waitFor(() => expect(isAlive(pid ?? 0)).toBe(false), 10_000);
    await fs.rm(path.join(dataDir, "host.json"), { force: true });
  };
  cleanups.push(lose);
  await vi.waitFor(() => client.request("hostStatus"), {
    timeout: 30_000,
    interval: 100,
  });
  const toolStarts = new Map<string, number>();
  const toolEnds = new Map<string, number>();
  const deltas = new Map<string, number>();
  const failures = new Map<string, string>();
  client.onEvent(({ type, runId, payload }) => {
    if (!runId) return;
    if (type === "engine.tool_execution_start")
      toolStarts.set(runId, (toolStarts.get(runId) ?? 0) + 1);
    else if (type === "engine.tool_execution_end")
      toolEnds.set(runId, (toolEnds.get(runId) ?? 0) + 1);
    else if (type === "assistant.delta")
      deltas.set(runId, (deltas.get(runId) ?? 0) + 1);
    else if (type === "run.failed")
      failures.set(
        runId,
        String(
          (payload as { error?: unknown } | undefined)?.error ?? "run.failed",
        ),
      );
  });
  const settled = (runId: string) =>
    (deltas.get(runId) ?? 0) > 0 &&
    (toolEnds.get(runId) ?? 0) >= (toolStarts.get(runId) ?? 0);
  return { client, lose, settled, failures };
}

/** A conversation with the model in a project of its own. */
async function converse(client: HostClient, baseUrl: string) {
  const rootPath = path.join(root, "project");
  await fs.mkdir(rootPath);
  const project = (await client.request("createProject", {
    rootPath,
    permissionMode: "yolo",
  })) as { id: string };
  await client.request("setSetting", {
    key: "sciAutoGroundAllModes",
    value: "0",
  });
  await client.request("saveProvider", {
    id: "fixture",
    name: "Fixture",
    protocol: "openai-chat",
    baseUrl,
    modelId: "fixture",
    contextWindow: 200_000,
    apiKey: "fixture",
    tools: true,
    images: true,
    enabled: true,
  });
  const session = (await client.request("createSession", {
    projectId: project.id,
  })) as { id: string };
  return { projectId: project.id, sessionId: session.id, rootPath };
}

async function ask(
  client: HostClient,
  sessionId: string,
  prompt: string,
  more: object = {},
): Promise<string> {
  const { runId } = (await client.request("sendMessage", {
    sessionId,
    prompt,
    permissionMode: "yolo",
    providerId: "fixture",
    ...more,
  })) as { runId: string };
  return runId;
}

it.each([
  ["explore", "now"],
  ["sci-verifier", "now"],
  ["explore", "by the version before, without its restrictions"],
])(
  "offers a sub-agent (%s, stored %s) the tools that it had before its Host was lost",
  async (role, stored) => {
    const order = "Ask an agent about the phase.";
    const { requests, baseUrl } = await model(({ said }) =>
      said.some(({ text }) => text === order)
        ? call("agent", {
            description: "phase",
            prompt: "Where is the phase stationary?",
            subagent_type: role,
          })
        : undefined,
    );
    const ofAgent = () =>
      requests.filter(({ said }) => said.every(({ text }) => text !== order));
    const before = await startHost();
    const { sessionId } = await converse(before.client, baseUrl);
    await ask(before.client, sessionId, order);
    await vi.waitFor(() => expect(ofAgent()).toHaveLength(1), 45_000);
    await before.lose();
    if (stored !== "now") {
      const store = new RuntimeStore(dataDir);
      const [agent] = store.listSubagents() as Array<{ runId: string }>;
      const { overrides: _, ...config } = store.getRunConfig(agent!.runId)!;
      store.setRunConfig(agent!.runId, config);
      store.close();
    }
    await startHost();
    await vi.waitFor(() => expect(ofAgent()).toHaveLength(2), 45_000);
    const [first, resumed] = ofAgent();
    expect(first?.tools).toContain("read");
    expect(first?.tools).not.toContain("write");
    expect(resumed?.tools).toEqual(first?.tools);
  },
);

const question = "Where is the phase of the emission integral stationary?";
const interrupted = "The previous run of this task was interrupted";

it("asks a question again, with its picture, that was lost before its first answer", async () => {
  const { requests, baseUrl } = await model(() => undefined);
  let { client, lose } = await startHost();
  const { projectId, sessionId } = await converse(client, baseUrl);
  const picture = (await client.request("attachData", {
    name: "phase.png",
    mimeType: "image/png",
    dataBase64:
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    projectId,
    sessionId,
  })) as { id: string };
  const runId = await ask(client, sessionId, question, {
    attachmentIds: [picture.id],
  });
  for (const times of [1, 2]) {
    await vi.waitFor(() => expect(requests).toHaveLength(times), 45_000);
    await lose();
    ({ client, lose } = await startHost());
    await client.request("resumeRun", { runId });
  }
  await vi.waitFor(() => expect(requests).toHaveLength(3), 45_000);
  expect(requests[0]?.said).toEqual([
    { role: "user", text: question, pictures: 1 },
  ]);
  expect(requests.slice(1)).toEqual([requests[0], requests[0]]);
});

it("keeps every unfinished answer of a run once", async () => {
  const { baseUrl } = await model(() => undefined);
  let { client, lose } = await startHost();
  const { projectId, sessionId } = await converse(client, baseUrl);
  const spoken = () =>
    new Promise<void>((resolve) => {
      client.onEvent(({ type }) => type === "assistant.delta" && resolve());
    });
  const shown = async () =>
    (
      (await client.request("listSessionMessages", {
        projectId,
        sessionId,
      })) as { items: Message[] }
    ).items.map(({ text }) => text);
  const lost =
    "The phase\n\n（后台服务意外结束，这次任务没有完成。可以重新发送。）";

  let speaking = spoken();
  const runId = await ask(client, sessionId, question);
  for (const answers of [[lost], [lost, lost]]) {
    await speaking;
    await lose();
    ({ client, lose } = await startHost());
    expect(await shown()).toEqual([question, ...answers]);
    speaking = spoken();
    await client.request("resumeRun", { runId });
  }
  await speaking;
  await client.request("abortRun", { runId });
  await vi.waitFor(async () =>
    expect(await shown()).toEqual([
      question,
      lost,
      lost,
      "The phase\n\n（已停止，回答没有完成。）",
    ]),
  );
});

it("goes on where the Host was lost, once the model has taken the question up", async () => {
  const { requests, baseUrl } = await model(({ said }) =>
    said.at(-1)?.text === question
      ? call("write", { path: "notes.md", content: "phase" })
      : undefined,
  );
  const { client, lose, settled } = await startHost();
  const { sessionId } = await converse(client, baseUrl);
  const runId = await ask(client, sessionId, question);
  await vi.waitFor(
    () => expect(requests.length === 2 && settled(runId)).toBe(true),
    45_000,
  );
  await lose();
  const { client: next } = await startHost();
  await next.request("resumeRun", { runId, note: "The folder is writable." });
  await vi.waitFor(() => expect(requests).toHaveLength(3), 45_000);
  const before = requests[1]!.said;
  expect(before.map(({ role }) => role)).toEqual(["user", "assistant", "tool"]);
  expect(requests[2]!.said).toEqual([
    ...before,
    {
      role: "user",
      text: expect.stringMatching(
        new RegExp(`^${interrupted}.*The folder is writable\\.$`),
      ),
      pictures: 0,
    },
  ]);
});

it("asks a question that the version before has resumed without it", async () => {
  const { requests, baseUrl } = await model(({ said }) =>
    said.at(-1)?.text.startsWith(interrupted)
      ? call("write", { path: "notes.md", content: "Which task?" })
      : undefined,
  );
  let { client, lose, settled } = await startHost();
  const { sessionId } = await converse(client, baseUrl);
  const runId = await ask(client, sessionId, question);
  // It did not look for the message of the run, as if there were none.
  for (const [times, known] of [
    [1, false],
    [3, true],
  ] as const) {
    await vi.waitFor(
      () => expect(requests.length === times && settled(runId)).toBe(true),
      45_000,
    );
    await lose();
    const store = new RuntimeStore(dataDir);
    const [message] = store.listMessages(sessionId);
    store.db
      .prepare("UPDATE runs SET user_message_id = ?")
      .run(known ? message!.id : null);
    store.close();
    ({ client, lose, settled } = await startHost());
    await client.request("resumeRun", { runId });
  }
  await vi.waitFor(() => expect(requests).toHaveLength(4), 45_000);
  expect(
    requests.map(({ said }) => said.at(-1)?.text.slice(0, interrupted.length)),
  ).toEqual([
    question.slice(0, interrupted.length),
    interrupted,
    expect.any(String),
    question.slice(0, interrupted.length),
  ]);
});

it("goes on with the problem and the report of a solve run", async () => {
  const answers = [
    undefined,
    call("sci_report_init", {
      title: "Stationary phase",
      question: "Find the points with dS/dt = 0.",
    }),
    call("sci_report_upsert_step", {
      step_id: "step-001",
      title: "Derivative",
      method_choice_reason: "Definition",
      derivation_markdown: "S'(t) = 0",
    }),
    undefined,
    call("sci_report_finalize", { final_answer_bullets: ["t = 0"] }),
    undefined,
    { content: "It is stationary at t = 0." },
    undefined,
    call("sci_report_finalize", { final_answer_bullets: ["t = ±1"] }),
    { content: "Then at t = ±1." },
    undefined,
    call("sci_report_init", { title: "Oscillator", new_report: true }),
    { content: "E = n + 1/2" },
  ];
  const { requests, baseUrl } = await model(() => answers.shift());
  let { client, lose, settled, failures } = await startHost();
  const { sessionId, rootPath } = await converse(client, baseUrl);
  const reports = () =>
    listSciReports(rootPath)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(({ reportId }) => readSciReport(rootPath, reportId)!);
  const resume = async (runId: string) => {
    await lose();
    ({ client, lose, settled, failures } = await startHost());
    await client.request("resumeRun", { runId });
  };
  /** The last message of the n-th request to the model and of the one after the Host was lost. */
  const told = async (runId: string, n: number) => {
    await vi.waitFor(
      () => expect(requests.length === n && settled(runId)).toBe(true),
      45_000,
    );
    await resume(runId);
    await vi.waitFor(() => {
      const error = failures.get(runId);
      if (error)
        throw new Error(
          `Resumed run ${runId} failed after request ${n}: ${error}`,
        );
      expect(requests.length).toBeGreaterThan(n);
    }, 45_000);
    return requests
      .slice(n - 1, n + 1)
      .map(({ said }) => said.at(-1)!.text.replace(/, \d+ms\)/, ")"));
  };
  const ended = (runId: string) =>
    vi.waitFor(async () => {
      const { runs } = (await client.request("snapshot")) as {
        runs: Array<{ id: string; status: string }>;
      };
      expect(runs.find(({ id }) => id === runId)?.status).toBe("succeeded");
    }, 45_000);

  const first = await ask(client, sessionId, question, { mode: "solve" });
  // The libraries are still searched, so there is no report yet.
  expect(reports()).toEqual([]);
  await resume(first);
  const [asked, askedAgain] = await told(first, 1);
  expect(asked).toContain(`User problem:\n${question}`);
  expect(askedAgain).toBe(asked);
  const [, withStep] = await told(first, 4);
  expect(withStep).toContain("  - step-001 | Derivative");
  expect(withStep).toContain(`\n\n${interrupted}`);
  expect(withStep).not.toContain("User problem:");
  // What sci_report_init answered: the report is not one of earlier messages.
  expect(requests[2]?.said.at(-1)?.text).toContain("Stationary phase");
  expect(requests[2]?.said.at(-1)?.text).not.toContain("replaced_note");
  // The report is finalized, only the message about it is missing.
  await told(first, 6);
  await ended(first);
  expect(reports()).toMatchObject([
    {
      title: "Stationary phase",
      status: "completed",
      steps: [{ stepId: "step-001" }],
      summary: { finalAnswerBullets: ["t = 0"] },
    },
  ]);
  expect(reports()[0]?.followUps).toBeUndefined();

  const followUp = "And for a linear field?";
  const later = await ask(client, sessionId, followUp, { mode: "solve" });
  const [follows, followsAgain] = await told(later, 8);
  expect(follows).toContain(`User problem:\n${followUp}`);
  expect(followsAgain).toContain(interrupted);
  await ended(later);
  expect(reports()).toMatchObject([
    {
      title: "Stationary phase",
      status: "completed",
      summary: { finalAnswerBullets: ["t = ±1"] },
      followUps: [
        {
          question: followUp,
          before: { summary: { finalAnswerBullets: ["t = 0"] } },
        },
      ],
    },
  ]);

  // Another problem leaves the report as it was before its message.
  const { title, goal, status, steps, summary, followUps } = reports()[0]!;
  const other = await ask(client, sessionId, "And an oscillator?", {
    mode: "solve",
  });
  await told(other, 11);
  await ended(other);
  expect(reports()).toMatchObject([
    { title, goal, status, steps, summary, followUps },
    { title: "Oscillator", goal: { question: "And an oscillator?" } },
  ]);
});
