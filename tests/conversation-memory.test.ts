import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type { Message, RunEvent } from "../src/shared/contracts.js";
import { writeFakeKernel } from "./sci-kernel-fixture.js";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 30_000 });

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Said {
  role: string;
  text: string;
  pictures: number;
}

/**
 * A conversation in a Host of its own. The model answers with the words that answer returns, or
 * refuses with the status that it returns.
 */
async function conversation(
  answer: (
    said: Said[],
  ) => string | number | { cutOff: string } | Promise<string>,
) {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "ts-memory-")),
  );
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 10 }),
  );
  const requests: Said[][] = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", async () => {
      const { messages } = JSON.parse(body) as {
        messages: Array<{
          role: string;
          content: string | Array<{ type: string; text?: string }> | null;
        }>;
      };
      const said = messages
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
        });
      requests.push(said);
      const reply = await answer(said);
      if (typeof reply === "number") {
        response.writeHead(reply, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "overloaded" } }));
        return;
      }
      const [content, finish_reason] =
        typeof reply === "string" ? [reply, "stop"] : [reply.cutOff, "length"];
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason }] })}\n\ndata: [DONE]\n\n`,
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}/v1`;

  const rootPath = path.join(root, "project");
  await fs.mkdir(rootPath);
  const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
  await host.start();
  cleanups.push(() => host.stop());
  const client = new HostClient(host.dataDir);
  cleanups.push(async () => client.close());
  const events: RunEvent[] = [];
  client.onEvent((event) => events.push(event));
  const project = (await client.request("createProject", {
    rootPath,
    permissionMode: "yolo",
  })) as { id: string };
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
  const { id: sessionId } = (await client.request("createSession", {
    projectId: project.id,
  })) as { id: string };

  const send = async (prompt: string, more: object = {}) => {
    const { runId } = (await client.request("sendMessage", {
      sessionId,
      prompt,
      permissionMode: "yolo",
      providerId: "fixture",
      ...more,
    })) as { runId: string };
    return runId;
  };
  const ended = (runId: string) =>
    vi.waitFor(
      () =>
        expect(
          events.find(
            (event) =>
              event.runId === runId &&
              ["run.finished", "run.failed"].includes(event.type),
          )?.type,
        ).toBeDefined(),
      45_000,
    );
  const ask = async (prompt: string, more: object = {}) => {
    const runId = await send(prompt, more);
    await ended(runId);
    return runId;
  };
  const rows = async (id = sessionId) =>
    (
      (await client.request("listSessionMessages", {
        projectId: project.id,
        sessionId: id,
      })) as { items: Message[] }
    ).items.map(({ role, text }) => `${role}: ${text}`);
  return {
    root,
    client,
    host,
    projectId: project.id,
    rootPath,
    sessionId,
    requests,
    events,
    baseUrl,
    send,
    ask,
    rows,
  };
}

/** What the user has said in a request to the model. */
const ofUser = (said: Said[] | undefined) =>
  said?.filter(({ role }) => role === "user").map(({ text }) => text) ?? [];

/** Holds the search of the library for a message that says "wait", as a large library does. */
const SLOW_LIBRARY = `if (method !== "route" || !params.query.includes("wait")) reply({ channels: {} })`;

const PICTURE =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** A conversation in which messages that say "wait" can be stopped before the model gets them. */
async function slowConversation() {
  const at = await conversation((said) => `Answer ${said.length}`);
  await at.client.request("setSetting", {
    key: "sciPythonPath",
    value: await writeFakeKernel(path.join(at.root, "kernel"), SLOW_LIBRARY),
  });
  const stopEarly = async (prompt: string, more: object = {}) => {
    const before = at.requests.length;
    const runId = await at.send(prompt, more);
    await vi.waitFor(
      () =>
        expect(
          at.events.some(
            (event) => event.runId === runId && event.type === "run.started",
          ),
        ).toBe(true),
      30_000,
    );
    await at.client.request("abortRun", { runId });
    expect(at.requests).toHaveLength(before);
  };
  return { ...at, stopEarly };
}

describe("a message that was stopped before the model got it", () => {
  it.each(["execute", "solve"])(
    "reaches it with the next message, with its picture (%s)",
    async (mode) => {
      const { client, projectId, sessionId, requests, ask, stopEarly } =
        await slowConversation();
      await ask("The electron has 5 GeV. Which xi is needed?", { mode });
      const picture = (await client.request("attachData", {
        name: "beam.png",
        mimeType: "image/png",
        dataBase64: PICTURE,
        projectId,
        sessionId,
      })) as { id: string };
      await stopEarly("Correction, wait: the electron has 10 GeV", {
        mode,
        attachmentIds: [picture.id],
      });
      await stopEarly("And, wait: the pulse has 30 fs", { mode });
      await ask("Now the same for chi = 1", { mode });
      const now = requests.at(-1)?.at(-1);
      expect(now).toMatchObject({ role: "user", pictures: 1 });
      expect(now?.text).toMatch(
        /stopped or failed[\s\S]*Correction, wait: the electron has 10 GeV[\s\S]*And, wait: the pulse has 30 fs[\s\S]*Now the same for chi = 1$/,
      );
      // Once is enough: the model knows them now.
      await ask("And for chi = 2", { mode });
      expect(requests.at(-1)?.at(-1)?.text).not.toContain("wait");
      expect(JSON.stringify(requests.at(-1)).match(/10 GeV/g)).toHaveLength(1);
    },
  );

  it("is given once if it was stopped twice", async () => {
    const { requests, ask, stopEarly } = await slowConversation();
    await stopEarly("Which xi, wait?");
    await stopEarly("Which xi, wait?");
    await ask("Which chi?");
    expect(
      requests
        .at(-1)
        ?.at(-1)
        ?.text.match(/Which xi/g),
    ).toHaveLength(1);
  });

  it("goes into a branch with its picture, and as text if its conversation is gone", async () => {
    const { client, projectId, sessionId, requests, ask, stopEarly } =
      await slowConversation();
    await ask("First question");
    const picture = (await client.request("attachData", {
      name: "beam.png",
      mimeType: "image/png",
      dataBase64: PICTURE,
      projectId,
      sessionId,
    })) as { id: string };
    await stopEarly("What is in this picture, wait?", {
      attachmentIds: [picture.id],
    });
    const branch = async () =>
      ((await client.request("forkSession", { sessionId })) as { id: string })
        .id;
    const [first, second] = [await branch(), await branch()];
    await ask("Go on", { sessionId: first });
    expect(requests.at(-1)?.at(-1)).toMatchObject({ pictures: 1 });
    await client.request("deleteSession", { sessionId });
    await ask("Go on", { sessionId: second });
    expect(requests.at(-1)?.at(-1)?.text).toContain("What is in this picture");
  });

  it("is known in a branch that was made while its run still worked", async () => {
    let release = (_: string) => {};
    const gate = new Promise<string>((resolve) => {
      release = resolve;
    });
    let answers = 0;
    const { client, sessionId, requests, events, send, ask } =
      await conversation(() => (answers++ ? "Later" : gate));
    const first = await send("The electron has 10 GeV");
    await vi.waitFor(() => expect(requests).toHaveLength(1), 30_000);
    const { id } = (await client.request("forkSession", { sessionId })) as {
      id: string;
    };
    release("Known");
    await vi.waitFor(
      () =>
        expect(
          events.some(
            (event) => event.runId === first && event.type === "run.finished",
          ),
        ).toBe(true),
      30_000,
    );
    await ask("And for chi = 2", { sessionId: id });
    expect(ofUser(requests.at(-1)).join()).toContain("10 GeV");
  });

  it("does not make the next ones fail if it was too long for the model", async () => {
    const { client, projectId, requests, baseUrl, ask } = await conversation(
      () => "Fine",
    );
    await client.request("saveProvider", {
      id: "small",
      name: "Small",
      protocol: "openai-chat",
      modelId: "fixture",
      baseUrl,
      contextWindow: 32_000,
      apiKey: "fixture",
      tools: false,
      enabled: true,
    });
    const { id } = (await client.request("createSession", {
      projectId,
      contextMode: "smooth",
    })) as { id: string };
    const at = { sessionId: id, providerId: "small" };
    await ask("First question", at);
    await ask(`Look at this log: ${"lorem ipsum ".repeat(18_000)}`, at);
    await ask("Forget it, what is 1 + 1?", at);
    const said = requests.at(-1)?.at(-1)?.text ?? "";
    expect(said).toMatch(/Look at this log: lorem ipsum[\s\S]*left out/);
    expect(said).toMatch(/what is 1 \+ 1\?$/);
  });

  it("is not given again if the model has got it in other words", async () => {
    const { rootPath, requests, ask } = await conversation((said) =>
      said.at(-1)?.text.endsWith("xi = 3") ? 401 : "Fine",
    );
    const skill = path.join(rootPath, ".agents/skills/demo");
    await fs.mkdir(skill, { recursive: true });
    await fs.writeFile(
      path.join(skill, "SKILL.md"),
      "---\nname: demo\ndescription: demo skill\n---\nDo the demo.\n",
    );
    await ask("First question");
    await ask("/skill:demo for xi = 3");
    expect(requests.at(-1)?.at(-1)?.text).toContain("Do the demo.");
    await ask("Next question");
    expect(requests.at(-1)?.at(-1)?.text).toBe("Next question");
  });

  it("is not repeated beside itself if it is sent again", async () => {
    const { requests, client, ask, stopEarly } = await slowConversation();
    await stopEarly("Where is the phase stationary? (wait)");
    await client.request("setSetting", {
      key: "sciAutoGroundAllModes",
      value: "0",
    });
    await ask("Where is the phase stationary? (wait)");
    expect(requests.map(ofUser)).toEqual([
      ["Where is the phase stationary? (wait)"],
    ]);
  });

  it("is known in a branch as in its conversation", async () => {
    const { client, sessionId, requests, ask, stopEarly } =
      await slowConversation();
    const branch = async (keepUserTurns: number) =>
      (
        (await client.request("forkSession", {
          sessionId,
          keepUserTurns,
        })) as { id: string }
      ).id;
    await ask("First question");
    await stopEarly("Correction, wait: the electron has 10 GeV");
    await ask("Third question");
    await ask("Another third question", { sessionId: await branch(2) });
    const [first, now, ...more] = ofUser(requests.at(-1));
    expect([first, more]).toEqual(["First question", []]);
    expect(now).toMatch(/10 GeV[\s\S]*Another third question$/);
    await ask("Fourth question", { sessionId: await branch(3) });
    expect(ofUser(requests.at(-1))).toEqual([
      "First question",
      expect.stringMatching(/10 GeV[\s\S]*Third question$/),
      "Fourth question",
    ]);
  });
});

describe("an answer that the model service cuts off at its length limit", () => {
  const NOTE =
    "（回答达到了模型的输出长度上限，在这里被截断。发送“继续”可以接着写。）";

  it.each([
    ["says so below it", "The rate is W =", "The rate is W ="],
    [
      "closes a code block that it left open",
      "Run:\n```python\nrate = 1",
      "Run:\n```python\nrate = 1\n```",
    ],
  ])("%s", async (_, cutOff, kept) => {
    const { client, rows, ask } = await conversation(() => ({ cutOff }));
    await client.request("setSetting", { key: "language", value: "zh-CN" });
    await ask("Derive the emission rate");
    expect((await rows()).at(-1)).toBe(`assistant: ${kept}\n\n${NOTE}`);
  });

  it("says why there is none if nothing was written", async () => {
    const { events, ask } = await conversation(() => ({ cutOff: "" }));
    const runId = await ask("Derive the emission rate");
    const failed = events.find(
      (event) => event.runId === runId && event.type === "run.failed",
    );
    expect(JSON.stringify(failed)).toContain("reached its output limit");
  });
});

describe("the report of a solved problem", () => {
  const ANSWER = "The rate is\n\n$$ W = 1 $$\n\nper unit of time.";

  it("shows a formula of the answer once, where the model wrote it", async () => {
    const { client, projectId, ask } = await conversation(() => ANSWER);
    await ask("Which rate?", { mode: "solve" });
    const { reports } = (await client.request("sciReportsList", {
      projectId,
    })) as { reports: Array<{ reportId: string }> };
    const { report } = (await client.request("sciReportRead", {
      projectId,
      reportId: reports[0]?.reportId,
    })) as {
      report: {
        steps: Array<{ derivationMarkdown: string; equations: unknown[] }>;
      };
    };
    const [step] = report.steps;
    expect(step?.derivationMarkdown).toContain("$$ W = 1 $$");
    expect(step?.equations ?? []).toEqual([]);
  });

  it("is in a branch at once, and not in one without its message", async () => {
    const { client, projectId, sessionId, ask } = await conversation(
      () => ANSWER,
    );
    await ask("Which rate?", { mode: "solve" });
    const reportsOfBranch = async (keepUserTurns: number) => {
      const { id } = (await client.request("forkSession", {
        sessionId,
        keepUserTurns,
      })) as { id: string };
      const { reports } = (await client.request("sciReportsList", {
        projectId,
        sessionId: id,
      })) as { reports: Array<{ title: string }> };
      return reports.map(({ title }) => title);
    };
    expect(await reportsOfBranch(1)).toHaveLength(1);
    expect(await reportsOfBranch(0)).toEqual([]);
  });
});
