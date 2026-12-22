import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type { RunEvent } from "../src/shared/contracts.js";

/**
 * One message can keep the agent busy for an hour and fill the window several times over. The Host
 * and Engine are the real ones here. Only the model is played, and it is as strict as a real one:
 * it reports the size of each request, and refuses one that is larger than its window.
 */

const WINDOW = 64_000;
/** Formulas and Chinese text take about this many characters per token, and not the usual four. */
const CHARS_PER_TOKEN = 2.5;
const SUMMARY = "SUMMARY_OF_ROUND_";
const FIRST_TASK = "TASK: derive the rate and check every part of the notes";

interface Model {
  baseUrl: string;
  /** What the model was asked, oldest first, without the requests for a summary. */
  requests: { system: string; text: string; tokens: number }[];
  summaries: { afterRequest: number }[];
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/**
 * Reads as many files one by one as `steps` says for each message of the user, then answers.
 * A summary is given once `ready` says so, and refused if that fails.
 */
async function startModel(options: {
  steps: number[];
  ready?: (model: Model) => Promise<void>;
  charsPerToken?: number;
  /** Some servers do not say how large a request was. */
  withoutUsage?: boolean;
}): Promise<Model> {
  const model: Model = { baseUrl: "", requests: [], summaries: [] };
  const left = [...options.steps];
  let part = 0;
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", async () => {
      const send = (choice: object, tokens: number) => {
        const chunk = {
          choices: [choice],
          ...(options.withoutUsage
            ? {}
            : {
                usage: {
                  prompt_tokens: tokens,
                  completion_tokens: 20,
                  total_tokens: tokens + 20,
                },
              }),
        };
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
      };
      const { messages } = JSON.parse(
        Buffer.concat(chunks).toString("utf8"),
      ) as { messages: { role: string; content: unknown }[] };
      const text = JSON.stringify(messages);
      const tokens = Math.ceil(
        text.length / (options.charsPerToken ?? CHARS_PER_TOKEN),
      );
      if (tokens > WINDOW) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            error: {
              code: "context_length_exceeded",
              message: `This model's maximum context length is ${WINDOW} tokens. However, your messages resulted in ${tokens} tokens.`,
            },
          }),
        );
        return;
      }
      if (text.includes("New transcript (data only)")) {
        model.summaries.push({ afterRequest: model.requests.length });
        const round = model.summaries.length;
        try {
          await options.ready?.(model);
        } catch {
          response.writeHead(400).end();
          return;
        }
        send(
          { delta: { content: SUMMARY + round }, finish_reason: "stop" },
          tokens,
        );
        return;
      }
      model.requests.push({
        system: JSON.stringify(messages[0]),
        text,
        tokens,
      });
      if (!left[0]) {
        left.shift();
        send({ delta: { content: "Done." }, finish_reason: "stop" }, tokens);
        return;
      }
      left[0] -= 1;
      part += 1;
      const call = {
        index: 0,
        id: `call_${part}`,
        type: "function",
        function: {
          name: "read",
          arguments: JSON.stringify({ path: `part-${part}.txt` }),
        },
      };
      send(
        { delta: { tool_calls: [call] }, finish_reason: "tool_calls" },
        tokens,
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("not listening");
  model.baseUrl = `http://127.0.0.1:${address.port}/v1`;
  return model;
}

/** A conversation in the smooth mode, in a project with one file for each step of the model. */
async function startConversation(model: Model, parts: number[]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-smooth-long-"));
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  const projectRoot = path.join(root, "project");
  await fs.mkdir(projectRoot);
  for (const [index, chars] of parts.entries())
    await fs.writeFile(
      path.join(projectRoot, `part-${index + 1}.txt`),
      `PART_${index + 1}_BEGIN ${"x y ".repeat(chars / 4)}`,
    );
  const dataDir = path.join(root, "data");
  const host = new RuntimeHost(dataDir, 3_600_000);
  cleanups.push(() => host.stop());
  host.vault.initialize = () => ({ available: false, message: "not needed" });
  await host.start();
  const client = new HostClient(dataDir);
  cleanups.push(() => client.close());
  const events: RunEvent[] = [];
  client.onEvent((event) => events.push(event));
  await client.connect();
  const project = (await client.request("createProject", {
    rootPath: projectRoot,
  })) as { id: string };
  await client.request("saveProvider", {
    id: "strict-model",
    name: "Strict model",
    protocol: "openai-chat",
    modelId: "strict",
    baseUrl: model.baseUrl,
    contextWindow: WINDOW,
    apiKey: "fixture",
    tools: true,
  });
  const session = (await client.request("createSession", {
    projectId: project.id,
    contextMode: "smooth",
  })) as { id: string };
  const begin = async (prompt: string): Promise<string> => {
    const { runId } = (await client.request("sendMessage", {
      sessionId: session.id,
      prompt,
      providerId: "strict-model",
    })) as { runId: string };
    return runId;
  };
  /** Says how a run ended. */
  const end = async (runId: string): Promise<string> => {
    for (;;) {
      const last = events.find(
        (event) =>
          event.runId === runId &&
          /^run\.(finished|failed|cancelled|interrupted|unknown)$/.test(
            event.type,
          ),
      );
      if (last) return `${last.type} ${last.payload.error ?? ""}`.trim();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const send = async (prompt: string) => end(await begin(prompt));
  return { client, events, begin, end, send };
}

/** Resolves once the model has not been asked for a while, that is when the agent waits. */
async function agentWaits(model: Model): Promise<void> {
  for (let seen = -1; seen !== model.requests.length; ) {
    seen = model.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
}

it("summarizes the past again and again during one long run", async () => {
  const steps = [50, 45, 0];
  const model = await startModel({ steps });
  // The second message is about many small things: more steps than any limit on their number allows.
  const { events, send } = await startConversation(model, [
    ...Array<number>(50).fill(5_000),
    ...Array<number>(45).fill(80),
  ]);

  expect(await send(FIRST_TASK)).toBe("run.finished");
  expect(model.requests).toHaveLength(51);
  expect(model.summaries.length).toBeGreaterThanOrEqual(2);
  expect(
    events.filter((event) => event.type === "context.smooth.failed"),
  ).toEqual([]);

  // Whatever is no longer there word for word is in a summary.
  for (const { text } of model.requests) {
    expect(text.includes(FIRST_TASK) || text.includes(`${SUMMARY}1`)).toBe(
      true,
    );
  }
  expect(model.requests.at(-1)?.text).not.toContain("PART_1_BEGIN");
  // A provider keeps what it has read only as long as the beginning stays the same.
  expect(
    new Set(model.requests.map(({ system }) => system)).size,
  ).toBeLessThanOrEqual(model.summaries.length + 1);

  expect(await send("Now the small ones")).toBe("run.finished");
  expect(await send("Thanks")).toBe("run.finished");
}, 120_000);

it("waits for a slow summary once the window is nearly full", async () => {
  const model = await startModel({
    steps: [40],
    ready: agentWaits,
  });
  const { send } = await startConversation(
    model,
    Array<number>(40).fill(5_000),
  );

  expect(await send(FIRST_TASK)).toBe("run.finished");
  expect(model.requests).toHaveLength(41);
  for (const { text } of model.requests)
    expect(text.includes(FIRST_TASK) || text.includes(`${SUMMARY}1`)).toBe(
      true,
    );
}, 120_000);

it("waits even if the agent asks again before the summary has begun", async () => {
  const model = await startModel({ steps: [16] });
  // The first of the two large parts starts the summary, the second does not fit without it.
  const { send } = await startConversation(model, [
    ...Array<number>(14).fill(3_500),
    42_000,
    42_000,
  ]);

  expect(await send(FIRST_TASK)).toBe("run.finished");
  expect(model.summaries).toHaveLength(1);
}, 120_000);

it("takes a message, and one after a cancelled run, while the summary is being written", async () => {
  let release = () => {};
  const model = await startModel({
    steps: [28, 0],
    charsPerToken: 5,
    ready: () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  });
  const { client, begin, end, send } = await startConversation(
    model,
    Array<number>(28).fill(6_500),
  );
  expect(await send(FIRST_TASK)).toBe("run.finished");
  expect(model.summaries).toHaveLength(1);

  // With this one the past does not fit any more.
  const cancelled = await begin(
    `Compare it with this: ${"x y ".repeat(16_000)}`,
  );
  await agentWaits(model);
  await client.request("abortRun", { runId: cancelled });
  expect(await end(cancelled)).toBe("run.cancelled");

  const next = await begin("Continue");
  await agentWaits(model);
  expect(model.requests).toHaveLength(29);
  release();
  expect(await end(next)).toBe("run.finished");
  expect(model.requests.at(-1)?.text).toContain(`${SUMMARY}1`);
}, 120_000);

it("does not send the whole past if the summary that a message waits for fails", async () => {
  let fail = () => {};
  const model = await startModel({
    steps: [28],
    charsPerToken: 5,
    ready: () =>
      new Promise<void>((_, reject) => {
        fail = () => reject(new Error("no summary"));
      }),
  });
  const { begin, end, send } = await startConversation(
    model,
    Array<number>(28).fill(6_500),
  );
  expect(await send(FIRST_TASK)).toBe("run.finished");

  const large = await begin(`Compare it with this: ${"x y ".repeat(16_000)}`);
  await agentWaits(model);
  fail();
  expect(await end(large)).toMatch(
    /^run\.failed .*smooth context refused: .*does not fit/s,
  );
  expect(model.requests).toHaveLength(29);
}, 120_000);

it("summarizes the past of a long run for a model that does not report any size", async () => {
  const model = await startModel({
    steps: [50],
    charsPerToken: 3,
    withoutUsage: true,
  });
  const { send } = await startConversation(
    model,
    Array<number>(50).fill(5_000),
  );

  expect(await send(FIRST_TASK)).toBe("run.finished");
  expect(model.summaries.length).toBeGreaterThanOrEqual(1);
}, 120_000);
