import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { readBudget } from "../src/runtime/goal-budget.js";
import { RuntimeHost, readHostInfo } from "../src/runtime/host.js";
import type { RunEvent } from "../src/shared/contracts.js";

interface Call {
  id?: string;
  name: string;
  args: Record<string, unknown>;
}
interface ModelMessage {
  role: string;
  content: string | { text?: string }[];
}

const toolResults = (messages: ModelMessage[]) =>
  messages
    .filter(({ role }) => role === "tool")
    .map(({ content }) =>
      typeof content === "string"
        ? content
        : content.map(({ text }) => text ?? "").join(""),
    );

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

/** The real Host, store and Engine; only the model is played by a local server. */
async function fixture(projectName = "project", allowed = false) {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "ts-")),
  );
  let plan: Call[] = [];
  let planDelayMs = 0;
  let results: string[] = [];
  /** What the model was sent, request by request. */
  const requests: ModelMessage[][] = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const messages = JSON.parse(body).messages as ModelMessage[];
      requests.push(messages);
      const asked = messages.map(({ role }) => role).lastIndexOf("user");
      results = toolResults(messages.slice(asked));
      const call = plan[results.length];
      const delta = call
        ? {
            tool_calls: [
              {
                index: 0,
                id: call.id ?? `call_${crypto.randomUUID()}`,
                type: "function",
                function: {
                  name: call.name,
                  arguments: JSON.stringify(call.args),
                },
              },
            ],
          }
        : { content: "done" };
      const reply = () => {
        if (response.destroyed || response.writableEnded) return;
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(
          `data: ${JSON.stringify({
            choices: [
              { index: 0, delta, finish_reason: call ? "tool_calls" : "stop" },
            ],
          })}\n\ndata: [DONE]\n\n`,
        );
      };
      if (planDelayMs > 0) setTimeout(reply, planDelayMs);
      else reply();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const project = path.join(root, projectName);
  await fs.mkdir(project);
  const host = new RuntimeHost(path.join(root, "data"));
  const client = new HostClient(host.dataDir);
  cleanup.push(async () => {
    client.close();
    await host.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await host.start();
  const events: RunEvent[] = [];
  client.onEvent((event) => {
    events.push(event);
    if (event.type === "approval.created")
      void client.request("approve", {
        approvalId: (event.payload.approval as { id: string }).id,
        allowed,
      });
  });
  let disconnects = 0;
  client.onDisconnect(() => disconnects++);
  await client.request("saveProvider", {
    id: "local",
    name: "Local",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    modelId: "fixture",
    apiKey: "synthetic",
    contextWindow: 200_000,
    tools: true,
  });
  const { id: projectId } = host.store.createProject({
    rootPath: project,
    permissionMode: "yolo",
  });
  const session = host.store.createSession(projectId, "tools");
  const willCall = (calls: Call[], delayMs = 0) => {
    plan = calls;
    planDelayMs = delayMs;
    results = [];
  };
  /** Let the model make these calls, one after the other, and wait until the run has ended. */
  const run = async (calls: Call[], permissionMode = "yolo") => {
    willCall(calls);
    const from = events.length;
    const { runId } = (await client.request("sendMessage", {
      sessionId: session.id,
      prompt: "go",
      providerId: "local",
      permissionMode,
    })) as { runId: string };
    const ended = () =>
      events.find(
        (event) =>
          event.runId === runId &&
          ["run.finished", "run.failed"].includes(event.type),
      );
    await expect.poll(ended, { timeout: 30_000 }).toBeTruthy();
    return {
      runId,
      results,
      status: host.store.getRun(runId)?.status,
      ended: ended()!,
      events: events.slice(from),
    };
  };
  return {
    host,
    client,
    project,
    session,
    run,
    willCall,
    requests,
    events,
    disconnects: () => disconnects,
  };
}

const command = (text: string): Call => ({
  name: "run_command",
  args: { command: text },
});

describe.skipIf(process.platform === "win32")("the result of a command", () => {
  it("is cut for the model, kept as a whole in a file, and does not hold the run", async () => {
    const { run } = await fixture();
    const { results, status } = await run([
      command("yes 0123456789 | head -c 5000000; echo; echo last"),
    ]);
    expect(status).toBe("succeeded");
    expect(Buffer.byteLength(results[0]!)).toBeLessThan(60_000);
    const [, full] = /last\n\n\[Showing lines .* Full output: (.+)\]$/.exec(
      results[0]!,
    )!;
    cleanup.push(() => fs.rm(full!));
    expect((await fs.stat(full!)).size).toBe(5_000_006);
  }, 60_000);

  it("tells the model and the user that the command failed", async () => {
    const { run, host } = await fixture();
    const { results, events } = await run([
      command("false"),
      command("sh -c 'kill -s KILL $$'"),
      command("echo partial; exit 3"),
      command("echo fine"),
    ]);
    expect(results).toEqual([
      "(no output)\n\nCommand exited with code 1",
      expect.stringMatching(/Command exited with code 137$/),
      "partial\n\n\nCommand exited with code 3",
      "fine\n",
    ]);
    const ends = events.filter((e) => e.type === "engine.tool_execution_end");
    expect(ends.map((e) => e.payload.isError)).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(
      ends.map((e) => host.store.getTrustedToolExecution(e.eventId)),
    ).toMatchObject([
      { exitCode: 1, isError: true },
      { exitCode: 137, isError: true },
      { exitCode: 3, isError: true },
      { exitCode: 0, isError: false },
    ]);
  }, 60_000);
});

describe("the start of a run", () => {
  it.each([
    ["sendMessage", "UPDATE OF config_json ON runs"],
    // What the Host adds to the configuration that the Engine has recorded.
    [
      "sendMessage",
      "UPDATE OF config_json ON runs WHEN old.config_json IS NOT NULL",
    ],
    ["sendMessage", "INSERT ON goal_runs"],
    ["sendMessage", "UPDATE OF status ON sessions WHEN new.status = 'running'"],
    ["resumeRun", "UPDATE OF config_json ON runs"],
    ["resumeRun", "INSERT ON app_events WHEN new.type = 'run.resumed'"],
  ] as const)(
    "leaves no run that blocks the conversation if %s cannot record it (%s)",
    async (method, statement) => {
      const { run, host, client, session } = await fixture();
      const { runId: interrupted } = await run([]);
      host.store.updateRun(interrupted, "interrupted");
      const goal = host.store.createGoal(session.projectId, "goal", [], {
        budget: { tokens: 400_000 },
      });
      host.store.db.exec(
        `CREATE TRIGGER broken BEFORE ${statement} BEGIN SELECT RAISE(ABORT, 'synthetic disk error'); END`,
      );
      const request = () =>
        client.request(method, {
          runId: interrupted,
          sessionId: session.id,
          prompt: "again",
          providerId: "local",
          ...(statement.endsWith("goal_runs") ? { goalId: goal.id } : {}),
        }) as Promise<{ runId: string }>;
      await expect(request()).rejects.toThrow("synthetic disk error");
      expect(await client.request("listActiveRuns", {})).toMatchObject({
        items: [],
      });
      host.store.db.exec("DROP TRIGGER broken");
      const { runId } = await request();
      await expect
        .poll(() => host.store.getRun(runId)?.status, { timeout: 30_000 })
        .toBe("succeeded");
      const asked = host.store
        .listMessages(session.id)
        .filter(({ role, text }) => role === "user" && text === "again");
      expect(asked).toHaveLength(method === "sendMessage" ? 1 : 0);
    },
    60_000,
  );
});

describe("the end of a run", () => {
  it.each([
    ["the evidence of a tool call", "trusted_tool_executions"],
    ["the list of changed files", "run_changes"],
  ])(
    "comes also if %s cannot be saved",
    async (_what, table) => {
      const { run, host, client, session } = await fixture();
      host.store.db.exec(
        `CREATE TRIGGER broken BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'synthetic disk error'); END`,
      );
      const write = { name: "write", args: { path: "new.md", content: "x" } };
      const broken = await run([write]);
      const told = host.store.listMessages(session.id).map(({ text }) => text);
      expect(told).toContain("done");
      if (table === "run_changes") expect(broken.status).toBe("succeeded");
      else {
        expect(broken.status).toBe("failed");
        expect(broken.ended.payload.error).toContain("synthetic disk error");
        expect(told.at(-1)).toContain("synthetic disk error");
      }
      expect(await client.request("listActiveRuns", {})).toMatchObject({
        items: [],
      });
      host.store.db.exec("DROP TRIGGER broken");
      expect((await run([write])).status).toBe("succeeded");
    },
    60_000,
  );

  it("comes also if the run cannot be queued, and the conversation goes on", async () => {
    const { run, host, client, session } = await fixture();
    host.store.db.exec(
      "CREATE TRIGGER broken BEFORE INSERT ON app_events WHEN new.type = 'run.queued' BEGIN SELECT RAISE(ABORT, 'synthetic disk error'); END",
    );
    const broken = await run([]);
    expect(broken.status).toBe("failed");
    expect(broken.ended.payload.error).toContain("synthetic disk error");
    expect(host.store.listMessages(session.id).at(-1)?.text).toContain(
      "synthetic disk error",
    );
    expect(await client.request("listActiveRuns", {})).toMatchObject({
      items: [],
    });
    host.store.db.exec("DROP TRIGGER broken");
    expect((await run([])).status).toBe("succeeded");
  }, 60_000);

  it("is in order when a model numbers the tool calls of every answer from zero", async () => {
    const { run, host } = await fixture();
    const write = (file: string) => ({
      id: "call_0",
      name: "write",
      args: { path: file, content: file },
    });
    const { status, events } = await run([write("a.md"), write("b.md")]);
    expect(status).toBe("succeeded");
    const [first, second] = events
      .filter((event) => event.type === "engine.tool_execution_end")
      .map((event) => host.store.getTrustedToolExecution(event.eventId));
    expect(first).toMatchObject({ args: { path: "a.md" } });
    // The ID no longer says which call is meant.
    expect(second).toBeUndefined();
  }, 60_000);

  it.each([
    ["at once", 0, false],
    ["a moment later", 150, false],
    ["at once under a goal", 0, true],
    ["a moment later under a goal", 150, true],
  ])(
    "comes when the user stops the run %s, and nothing is done after it",
    async (_when, delay, goal) => {
      const { run, willCall, host, client, project, session } = await fixture();
      const { id: goalId } = goal
        ? host.store.createGoal(session.projectId, "goal", [], {
            budget: { tokens: 400_000 },
          })
        : {};
      // Hold the model's tool call past `delay` so abortRun is guaranteed to arrive
      // before write("late.md") could run on fast CPUs, yet well before the 1.5s check.
      willCall(
        [{ name: "write", args: { path: "late.md", content: "x" } }],
        400,
      );
      const { runId } = (await client.request("sendMessage", {
        sessionId: session.id,
        prompt: "go",
        providerId: "local",
        goalId,
      })) as { runId: string };
      await new Promise((resolve) => setTimeout(resolve, delay));
      await client.request("abortRun", { runId });
      expect(host.store.getRun(runId)?.status).toBe("cancelled");
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(host.store.getRun(runId)?.status).toBe("cancelled");
      expect(await fs.readdir(project)).toEqual([]);
      expect(await client.request("listActiveRuns", {})).toMatchObject({
        items: [],
      });
      expect((await run([])).status).toBe("succeeded");
    },
    60_000,
  );

  it("leaves a call that the stop ended as stopped, and one that had failed as failed", async () => {
    const { run, willCall, requests, host, client, session, events } =
      await fixture();
    /** Stop the run once its last call is at work; what its calls have left in the conversation. */
    const stopped = async (
      calls: Call[],
      atWork: (event: RunEvent) => boolean,
    ) => {
      willCall(calls);
      const from = events.length;
      const { runId } = (await client.request("sendMessage", {
        sessionId: session.id,
        prompt: "go",
        providerId: "local",
      })) as { runId: string };
      await expect
        .poll(() => events.slice(from).some(atWork), { timeout: 30_000 })
        .toBe(true);
      const asked = requests.length;
      await client.request("abortRun", { runId });
      expect(requests).toHaveLength(asked);
      const left = () => {
        const all = host.store.listMessages(session.id);
        return all
          .slice(all.map(({ role }) => role).lastIndexOf("user"))
          .filter(({ role }) => role === "tool")
          .map(({ toolName, toolState, text }) => ({
            toolName,
            toolState,
            text,
          }));
      };
      await expect.poll(left, { timeout: 10_000 }).toHaveLength(calls.length);
      return left();
    };

    // A tool of the Host: the row says that it was stopped, and there is no more to say.
    expect(
      await stopped(
        [
          command("echo broken; exit 3"),
          {
            name: "sci_run_script",
            args: { title: "slow", code: "import time; time.sleep(60)" },
          },
        ],
        ({ type, payload }) =>
          type === "tool.running" && payload.tool === "sci_run_script",
      ),
    ).toEqual([
      {
        toolName: "run_command",
        toolState: "failed",
        text: expect.stringMatching(
          /^broken\r?\n\n\nCommand exited with code 3$/,
        ),
      },
      { toolName: "sci_run_script", toolState: "cancelled", text: "" },
    ]);
    // A tool of the Engine: what the command had printed stays.
    expect(
      await stopped(
        [command("echo before; sleep 30")],
        ({ type, payload }) =>
          type === "tool.output" && String(payload.text).includes("before"),
      ),
    ).toEqual([
      {
        toolName: "run_command",
        toolState: "cancelled",
        text: expect.stringMatching(/^before\s+Command aborted$/),
      },
    ]);
    // With the next message the model reads the same of them.
    await run([]);
    expect(toolResults(requests.at(-1)!)).toEqual([
      expect.stringMatching(/^broken\r?\n\n\nCommand exited with code 3$/),
      "The user stopped this call before it had a result.",
      expect.stringMatching(/^before\s+Command aborted$/),
    ]);
  }, 60_000);

  it("is stored with the call that it answers", async () => {
    const { host, client, session, run } = await fixture();
    await run([command("echo one"), command("echo two")]);
    const stored = host.store
      .listMessages(session.id)
      .filter(({ toolName }) => toolName === "run_command")
      .map(({ role, toolCallId }) => ({ role, toolCallId }));
    const ids = stored.map(({ toolCallId }) => toolCallId);
    expect(stored.map(({ role }) => role)).toEqual([
      "assistant",
      "tool",
      "assistant",
      "tool",
    ]);
    expect(ids.every(Boolean)).toBe(true);
    expect([ids[0] === ids[1], ids[2] === ids[3], ids[0] === ids[2]]).toEqual([
      true,
      true,
      false,
    ]);
    // What the window is given, page by page, says the same.
    const page = (await client.request("listSessionMessages", {
      projectId: session.projectId,
      sessionId: session.id,
    })) as { items: { toolCallId?: string; toolName?: string }[] };
    expect(
      page.items
        .filter(({ toolName }) => toolName === "run_command")
        .map(({ toolCallId }) => toolCallId),
    ).toEqual(ids);
  });

  it("is not lost when the answer itself cannot be recorded", async () => {
    const { run, host, client } = await fixture();
    host.store.db.exec(
      "CREATE TRIGGER broken BEFORE INSERT ON app_events WHEN new.type = 'engine.agent_settled' BEGIN SELECT RAISE(ABORT, 'synthetic disk error'); END",
    );
    const { status, ended } = await run([]);
    expect(status).toBe("failed");
    expect(ended.payload.error).toContain("synthetic disk error");
    expect(await client.request("listActiveRuns", {})).toMatchObject({
      items: [],
    });
  }, 60_000);
});

/** A picture that cannot be compressed, like a photograph. */
function noisePng(side: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const frame = Buffer.alloc(8 + body.length);
    frame.writeUInt32BE(data.length);
    body.copy(frame, 4);
    frame.writeUInt32BE(zlib.crc32(body), 4 + body.length);
    return frame;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = crypto.randomBytes(side * (side * 3 + 1));
  for (let row = 0; row < side; row++) rows[row * (side * 3 + 1)] = 0;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("what a window is sent", () => {
  it("does not carry a picture that the model reads", async () => {
    const { run, host, project, session, disconnects } = await fixture();
    const picture = noisePng(800);
    expect(picture.length).toBeGreaterThan(1_900_000);
    await fs.writeFile(path.join(project, "figure.png"), picture);
    const { status, events } = await run([
      { name: "read", args: { path: "figure.png" } },
    ]);
    expect(status).toBe("succeeded");
    expect(disconnects()).toBe(0);
    for (const event of events)
      expect(JSON.stringify(event).length, event.type).toBeLessThan(100_000);
    const shown = host.store.listMessages(session.id).map(({ text }) => text);
    expect(shown.join("\n")).toContain("Read image file [image/png]");
    expect(shown.join("\n").length).toBeLessThan(1_000);
  }, 60_000);

  it("waits for a window that reads slowly instead of leaving it", async () => {
    const { run, host, project } = await fixture();
    const info = (await readHostInfo(host.dataDir))!;
    const slow = net.createConnection(info.endpoint);
    cleanup.push(async () => void slow.destroy());
    let received = "";
    slow.setEncoding("utf8").on("data", (chunk) => {
      received += chunk;
    });
    slow.write(
      `${JSON.stringify({ id: "1", token: info.token, method: "hostStatus" })}\n`,
    );
    await expect.poll(() => received).toContain('"id":"1"');
    slow.pause();
    // Each of several events carries the three megabytes that the model writes.
    const content = "0123456789".repeat(300_000);
    const { status, ended } = await run([
      { name: "write", args: { path: "data.txt", content } },
    ]);
    expect(status).toBe("succeeded");
    expect(await fs.readFile(path.join(project, "data.txt"), "utf8")).toBe(
      content,
    );
    expect(slow.destroyed).toBe(false);
    const sockets = (host as unknown as { sockets: Set<net.Socket> }).sockets;
    for (const socket of sockets)
      expect(socket.writableLength).toBeLessThan(8 * 1024 * 1024);
    slow.resume();
    const sequences = () =>
      received
        .split("\n")
        .slice(1, -1)
        .map(
          (line) => (JSON.parse(line) as { event: RunEvent }).event.sequence,
        );
    await expect
      .poll(() => sequences().at(-1), { timeout: 20_000 })
      .toBeGreaterThanOrEqual(ended.sequence);
    const all = sequences();
    expect(all).toEqual(all.map((_, index) => all[0]! + index));
  }, 60_000);
});

describe("a name with spaces that are not ordinary ones", () => {
  it("is the name of the file that exists, however the model types it", async () => {
    const wide = "\u3000";
    const { run, project } = await fixture(`强场 QED 项目${wide}全角 (2026)`);
    const chapter = `第一章${wide}引言.md`;
    const typed = "第一章 引言.md";
    const decomposed = "re\u0301sume\u0301.md";
    await fs.writeFile(path.join(project, chapter), "一\n");
    await fs.writeFile(path.join(project, decomposed), "cv\n");
    await fs.mkdir(path.join(project, `图${wide}表`));
    const second = `图 表/第二章${wide}方法.md`;
    const { results, status } = await run(
      [
        { name: "read", args: { path: path.join(project, chapter) } },
        { name: "read", args: { path: typed } },
        { name: "read_file", args: { path: typed } },
        { name: "read", args: { path: decomposed.normalize("NFC") } },
        {
          name: "edit",
          args: {
            path: path.join(project.replace(wide, " "), typed),
            edits: [{ oldText: "一", newText: "二" }],
          },
        },
        { name: "write", args: { path: second, content: "三\n" } },
        { name: "write_file", args: { path: typed, content: "四\n" } },
        { name: "ls", args: { path: project } },
        { name: "grep", args: { pattern: "三", path: `图 表` } },
        { name: "read", args: { path: path.join(project, "..", "x.md") } },
      ],
      "auto",
    );
    expect(status).toBe("succeeded");
    expect(results.slice(0, 4)).toEqual(["一\n", "一\n", "一\n", "cv\n"]);
    expect(results[4]).toContain(path.join(project, chapter));
    expect(results[5]).toContain(
      path.join(`图${wide}表`, `第二章${wide}方法.md`),
    );
    expect(results[7]?.split("\n")).toEqual(
      expect.arrayContaining([chapter, `图${wide}表/`]),
    );
    // Offline Windows runners without ripgrep report rg unavailable instead of matching.
    if (
      process.platform !== "win32" ||
      !results[8]?.includes("ripgrep (rg) is not available")
    ) {
      expect(results[8]).toContain(`第二章${wide}方法.md`);
    }
    expect(results[9]).toContain("The user refused this operation");
    expect((await fs.readdir(project, { recursive: true })).sort()).toEqual(
      [
        decomposed,
        `图${wide}表`,
        path.join(`图${wide}表`, `第二章${wide}方法.md`),
        chapter,
      ].sort(),
    );
    expect(await fs.readFile(path.join(project, chapter), "utf8")).toBe("四\n");
  }, 60_000);
});

describe.skipIf(process.platform === "win32")(
  "a file that the app itself points the model to",
  () => {
    it("is read without a question", async () => {
      const { run, project, events } = await fixture();
      const home = path.join(path.dirname(project), "home");
      vi.stubEnv("HOME", home);
      const skill = path.join(home, ".agents", "skills", "notes", "SKILL.md");
      await fs.mkdir(path.dirname(skill), { recursive: true });
      await fs.writeFile(
        skill,
        "---\nname: notes\ndescription: How notes are kept.\n---\nKeep them.\n",
      );
      const first = await run([command("seq 1 6000")], "auto");
      const [, full] = /Full output: (.+)\]$/.exec(first.results[0]!)!;
      cleanup.push(() => fs.rm(full!));
      const { results } = await run(
        ["read", "read_file"].flatMap((name) =>
          [full!, skill].map((file) => ({ name, args: { path: file } })),
        ),
        "auto",
      );
      expect(results).toEqual([
        expect.stringMatching(/^1\n2\n/),
        expect.stringContaining("Keep them."),
        expect.stringMatching(/^1\n2\n/),
        expect.stringContaining("Keep them."),
      ]);
      expect(events.filter((e) => e.type === "approval.created")).toEqual([]);
    }, 60_000);
  },
);

describe("a file outside the project", () => {
  it.each([true, false])(
    "is written only if the user allows it (%s)",
    async (allowed) => {
      const { run, project } = await fixture("project", allowed);
      const folder = path.join(path.dirname(project), "elsewhere");
      const [note, next] = ["note.txt", "next.txt"].map((name) =>
        path.join(folder, name),
      );
      const { results } = await run(
        [
          { name: "write_file", args: { path: note, content: "kept\n" } },
          {
            name: "write_file",
            args: { path: "../elsewhere/next.txt", content: "too\n" },
          },
        ],
        "auto",
      );
      if (allowed) {
        expect(results).toEqual([`Wrote ${note}`, `Wrote ${next}`]);
        expect(await fs.readFile(note!, "utf8")).toBe("kept\n");
        expect(await fs.readFile(next!, "utf8")).toBe("too\n");
      } else {
        expect(results.join()).toContain("The user refused this operation");
        await expect(fs.stat(folder)).rejects.toThrow("ENOENT");
      }
    },
    60_000,
  );
});

describe("a link that leaves the project", () => {
  it("is not read without a question under a name that only looks like the one typed", async () => {
    const { run, project, events } = await fixture();
    const outside = path.join(path.dirname(project), "outside");
    const secret = path.join(outside, "secret.txt");
    await fs.mkdir(outside);
    await fs.writeFile(secret, "SECRET-OUTSIDE\n");
    const curly = "\u2019";
    await fs.symlink(secret, path.join(project, `Bob${curly}s note.txt`));
    await fs.symlink(outside, path.join(project, `Bob${curly}s dir`));
    // The folder as typed exists too, but the file is only behind the link.
    await fs.mkdir(path.join(project, "Al's dir"));
    await fs.symlink(outside, path.join(project, `Al${curly}s dir`));
    await fs.symlink(secret, path.join(project, "amb 1.00\u202FAM.txt"));
    await fs.writeFile(path.join(project, "amb\u00A01.00 AM.txt"), "inside\n");
    await fs.writeFile(path.join(project, `It${curly}s here.md`), "mine\n");
    const { results, status } = await run(
      [
        { name: "read", args: { path: "Bob's note.txt" } },
        { name: "read_file", args: { path: "Bob's note.txt" } },
        { name: "read", args: { path: "Bob's dir/secret.txt" } },
        { name: "read", args: { path: "Al's dir/secret.txt" } },
        { name: "read", args: { path: "amb 1.00 AM.txt" } },
        { name: "read_file", args: { path: "amb 1.00 AM.txt" } },
        { name: "read", args: { path: "amb\u00A01.00 AM.txt" } },
        { name: "read", args: { path: "It's here.md" } },
        { name: "read_file", args: { path: "It's here.md" } },
        { name: "read", args: { path: "It's gone.md" } },
      ],
      "ask",
    );
    expect(status).toBe("succeeded");
    expect(results.join("")).not.toContain("SECRET-OUTSIDE");
    for (const refused of results.slice(0, 4))
      expect(refused).toContain("The user refused this operation");
    expect(
      events.filter(({ type }) => type === "approval.created"),
    ).toHaveLength(4);
    for (const unclear of results.slice(4, 6))
      expect(unclear).toContain("Several names");
    expect(results.slice(6, 9)).toEqual(["inside\n", "mine\n", "mine\n"]);
    expect(results[9]).toContain("ENOENT");
  }, 60_000);

  it("is not read without a question under a name typed in another case", async (context) => {
    const { run, project, events } = await fixture();
    const curly = "\u2019";
    await fs.writeFile(path.join(project, `It${curly}s here.md`), "mine\n");
    // A file system that tells the cases apart finds nothing under these names.
    await fs
      .access(path.join(project, `IT${curly}S HERE.MD`))
      .catch(() => context.skip());
    const outside = path.join(path.dirname(project), "outside");
    const secret = path.join(outside, "secret.txt");
    await fs.mkdir(outside);
    await fs.writeFile(secret, "SECRET-OUTSIDE\n");
    await fs.symlink(secret, path.join(project, `Bob${curly}s note.txt`));
    await fs.symlink(outside, path.join(project, `Bob${curly}s dir`));
    await fs.symlink(secret, path.join(project, "Shot 9.00\u202FAM.txt"));
    // The folder as typed exists too, but the file is only behind the link.
    await fs.mkdir(path.join(project, "Cal's dir"));
    await fs.symlink(outside, path.join(project, `Cal${curly}s dir`));
    await fs.symlink(secret, path.join(project, "nb\u00A0link.txt"));
    await fs.writeFile(path.join(project, "a\u00A0b.txt"), "spaced\n");
    const { results, status } = await run(
      [
        { name: "read", args: { path: "bob's note.txt" } },
        { name: "read_file", args: { path: "bob's note.txt" } },
        { name: "read", args: { path: "BOB'S DIR/secret.txt" } },
        { name: "read", args: { path: "shot 9.00 am.txt" } },
        { name: "read", args: { path: "cal's dir/secret.txt" } },
        { name: "read", args: { path: "NB LINK.txt" } },
        { name: "read", args: { path: "it's here.md" } },
        { name: "read_file", args: { path: "IT'S HERE.MD" } },
        { name: "read", args: { path: "A B.TXT" } },
      ],
      "ask",
    );
    expect(status).toBe("succeeded");
    expect(results.join("")).not.toContain("SECRET-OUTSIDE");
    for (const refused of results.slice(0, 6))
      expect(refused).toContain("The user refused this operation");
    expect(
      events.filter(({ type }) => type === "approval.created"),
    ).toHaveLength(6);
    expect(results.slice(6)).toEqual(["mine\n", "mine\n", "spaced\n"]);
  }, 60_000);
});

describe.skipIf(process.platform === "win32")(
  "a proxy that the user's shell names",
  () => {
    it("is not asked for the model and the programs on this computer", async () => {
      const asked: string[] = [];
      const proxy = http.createServer((request, response) => {
        asked.push(`${request.method} ${request.url}`);
        response.writeHead(502).end();
      });
      proxy.on("connect", (request, socket) => {
        asked.push(`CONNECT ${request.url}`);
        socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
      });
      await new Promise<void>((resolve) =>
        proxy.listen(0, "127.0.0.1", resolve),
      );
      cleanup.push(
        () => new Promise<void>((resolve) => proxy.close(() => resolve())),
      );
      const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
      for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) {
        vi.stubEnv(name, url);
        vi.stubEnv(name.toLowerCase(), undefined);
      }
      vi.stubEnv("NO_PROXY", "example.com,.lab.example");
      vi.stubEnv("no_proxy", undefined);
      const { run } = await fixture();
      const local = "example.com,.lab.example,127.0.0.1,localhost,::1,[::1]";
      const { results, status } = await run([
        command('echo "$NO_PROXY|$no_proxy|$HTTPS_PROXY"'),
      ]);
      expect(status).toBe("succeeded");
      expect(results).toEqual([`${local}|${local}|${url}\n`]);
      expect(asked).toEqual([]);
    }, 60_000);

    it("is asked for a model on another computer, also by a goal with a budget", async () => {
      const asked: string[] = [];
      const tunnels: { destroy(): unknown }[] = [];
      const proxy = http.createServer();
      // Only the proxy knows the name of the model: it leads to the fixture's.
      proxy.on("connect", (request, socket) => {
        asked.push(`CONNECT ${request.url}`);
        const model = net.connect(
          Number(request.url?.split(":")[1]),
          "127.0.0.1",
          () => {
            socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
            socket.pipe(model).pipe(socket);
          },
        );
        tunnels.push(socket, model);
        socket.on("error", () => model.destroy());
        model.on("error", () => socket.destroy());
      });
      await new Promise<void>((resolve) =>
        proxy.listen(0, "127.0.0.1", resolve),
      );
      cleanup.push(async () => {
        for (const socket of tunnels) socket.destroy();
        await new Promise<void>((resolve) => proxy.close(() => resolve()));
      });
      const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
      for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"])
        for (const spelling of [name, name.toLowerCase()])
          vi.stubEnv(spelling, undefined);
      vi.stubEnv("http_proxy", url);
      const { host, client, session, run, willCall } = await fixture();
      const { port } = new URL(host.store.listProviders()[0]!.baseUrl);
      await client.request("saveProvider", {
        id: "local",
        name: "Local",
        protocol: "openai-chat",
        baseUrl: `http://model.example.test:${port}/v1`,
        modelId: "fixture",
        apiKey: "synthetic",
        contextWindow: 200_000,
        tools: true,
      });
      const tunnel = `CONNECT model.example.test:${port}`;
      const conversation = await run([command("echo conversation")]);
      expect(conversation.results).toEqual(["conversation\n"]);
      expect(asked.splice(0)).toContain(tunnel);

      // The test of a model in the settings must say what holds for a conversation.
      willCall([]);
      expect(
        await client.request("testProvider", { id: "local" }),
      ).toMatchObject({ ok: true });
      expect(asked.splice(0)).toEqual([tunnel]);

      const goal = (await client.request("createGoal", {
        projectId: session.projectId,
        objective: "goal",
        budget: {
          steps: 3,
          tokens: 5_000_000,
          timeMs: 600_000,
          concurrency: 1,
        },
      })) as { id: string };
      willCall([command("echo goal")]);
      const { runId } = (await client.request("sendMessage", {
        sessionId: session.id,
        prompt: "go",
        providerId: "local",
        goalId: goal.id,
      })) as { runId: string };
      await expect.poll(() => asked, { timeout: 20_000 }).toContain(tunnel);
      await expect
        .poll(() => host.store.getRun(runId)?.status, { timeout: 30_000 })
        .toBe("succeeded");
      expect(host.store.listMessages(session.id).at(-1)?.text).toBe("done");
      expect(new Set(asked)).toEqual(new Set([tunnel]));
    }, 60_000);
  },
);

describe("a goal that cannot ask its model", () => {
  /** The first that happens to a run of a goal with this many tokens: a retry or its end. */
  async function outcome(
    { client, session, events }: Awaited<ReturnType<typeof fixture>>,
    tokens: number,
  ) {
    const goal = (await client.request("createGoal", {
      projectId: session.projectId,
      objective: "goal",
      budget: { steps: 3, tokens, timeMs: 600_000, concurrency: 1 },
    })) as { id: string };
    const { runId } = (await client.request("sendMessage", {
      sessionId: session.id,
      prompt: "go",
      providerId: "local",
      goalId: goal.id,
    })) as { runId: string };
    const first = () =>
      events.find(
        (event) =>
          event.runId === runId &&
          ["run.retrying", "run.finished", "run.failed"].includes(event.type),
      );
    await expect.poll(first, { timeout: 20_000 }).toBeTruthy();
    return { type: first()!.type, error: String(first()!.payload.error) };
  }

  it("says at once that the budget is used up, and what to do", async () => {
    const started = await fixture();
    // Two calls of 216 384 tokens fit, the third does not.
    started.willCall([command("echo one"), command("echo two")]);
    const { type, error } = await outcome(started, 500_000);
    expect(type).toBe("run.failed");
    expect(error).toMatch(/^这个目标的 Token 预算用完了.+“配置预算”/);
    expect(error).toMatch(/recommendedTotalTokens\D+649152\b/);
  }, 60_000);

  it("goes on when a model that could not be reached is back, and is charged only for its answers", async () => {
    const started = await fixture();
    const { host, client, session } = started;
    const model = Number(new URL(host.store.listProviders()[0]!.baseUrl).port);
    const sockets: net.Socket[] = [];
    const door = net.createServer((socket) => {
      const inner = net.connect(model, "127.0.0.1");
      sockets.push(socket, inner);
      socket.on("error", () => inner.destroy());
      inner.on("error", () => socket.destroy());
      socket.pipe(inner).pipe(socket);
    });
    const open = (port: number) =>
      new Promise<void>((resolve) => door.listen(port, "127.0.0.1", resolve));
    await open(0);
    const { port } = door.address() as AddressInfo;
    await new Promise((resolve) => door.close(resolve));
    cleanup.push(async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => door.close(resolve));
    });
    await client.request("saveProvider", {
      id: "local",
      name: "Local",
      protocol: "openai-chat",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      modelId: "fixture",
      apiKey: "synthetic",
      contextWindow: 200_000,
      tools: true,
    });
    const budget = {
      steps: 3,
      tokens: 500_000,
      timeMs: 600_000,
      concurrency: 1,
    };
    const goal = (await client.request("createGoal", {
      projectId: session.projectId,
      objective: "goal",
      budget,
    })) as { id: string };
    started.willCall([command("echo back")]);
    const { runId } = (await client.request("sendMessage", {
      sessionId: session.id,
      prompt: "go",
      providerId: "local",
      goalId: goal.id,
    })) as { runId: string };
    const calls = () => readBudget(host.store, goal.id).calls;
    await expect
      .poll(() => calls().map(({ status }) => status), { timeout: 20_000 })
      .toContain("released");
    expect(readBudget(host.store, goal.id).chargedTokens).toBe(0);
    await open(port);
    await expect
      .poll(() => host.store.getRun(runId)?.status, { timeout: 30_000 })
      .toBe("succeeded");
    expect(host.store.listMessages(session.id).at(-1)?.text).toBe("done");
    // The two answers: the call of the tool, and what was said after it.
    expect(readBudget(host.store, goal.id).chargedTokens).toBe(2 * 216_384);
  }, 60_000);
});

describe("the limits that a run shows", () => {
  it("are those that hold for it: none in a conversation, the budget under a goal", async () => {
    const { run, host, client, session } = await fixture();
    const limits = (runId: string) =>
      host.store.getRun(runId)?.effectiveConfig?.limits;
    const many = Array.from({ length: 25 }, (_, index) => ({
      name: "write",
      args: { path: `${index}.md`, content: "x" },
    }));
    const conversation = await run(many);
    expect(conversation.status).toBe("succeeded");
    expect(limits(conversation.runId)).toEqual({});

    const budget = {
      steps: 3,
      tokens: 400_000,
      timeMs: 600_000,
      concurrency: 1,
    };
    const goal = (await client.request("createGoal", {
      projectId: session.projectId,
      objective: "goal",
      budget,
    })) as { id: string };
    const { runId } = (await client.request("sendMessage", {
      sessionId: session.id,
      prompt: "go",
      providerId: "local",
      goalId: goal.id,
    })) as { runId: string };
    expect(limits(runId)).toEqual(budget);

    host.store.createSchedule({
      projectId: session.projectId,
      name: "nightly",
      intervalMs: 3_600_000,
      template: "go",
    });
    expect(host.store.listSchedules()[0]?.executionConfig?.limits).toEqual({
      steps: 20,
      tokens: 100_000,
      timeMs: 900_000,
      concurrency: 2,
    });
  }, 60_000);
});
