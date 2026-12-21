import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type { RunEvent } from "../src/shared/contracts.js";

/** What a model says: a text, calls of tools, or nothing at all, so that it never comes to an end. */
export type Reply = object | undefined;

export const callOf = (name: string, args: object): Reply => ({
  tool_calls: [
    {
      index: 0,
      id: `call_${crypto.randomUUID()}`,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    },
  ],
});

/** A model on this computer; `answer` gets the texts of the conversation. */
export async function localModel(
  cleanups: Array<() => Promise<unknown>>,
  answer: (said: string[]) => Promise<Reply> | Reply,
) {
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", async () => {
      const { messages } = JSON.parse(body) as {
        messages: Array<{
          role: string;
          content: string | Array<{ text?: string }> | null;
        }>;
      };
      const said = messages
        .filter(({ role }) => role !== "system")
        .map(({ content }) =>
          typeof content === "string"
            ? content
            : (content ?? []).map(({ text }) => text ?? "").join(""),
        );
      response.on("error", () => undefined);
      response.writeHead(200, { "content-type": "text/event-stream" });
      const send = (choice: object) =>
        response.write(
          `data: ${JSON.stringify({ choices: [{ index: 0, ...choice }] })}\n\n`,
        );
      send({ delta: { content: "Well, " } });
      const delta = await answer(said);
      if (!delta) return;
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
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}

export const providerAt = (baseUrl: string) => ({
  id: "fixture",
  name: "Fixture",
  protocol: "openai-chat",
  baseUrl,
  modelId: "fixture",
  contextWindow: 32_000,
  apiKey: "fixture",
  tools: true,
  enabled: true,
});

/** A Host on a data folder of its own, with a project and a model on this computer. */
export async function hostWithModel(
  cleanups: Array<() => Promise<unknown>>,
  schedulerMs = 3_600_000,
) {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "ts-host-model-")),
  );
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 10 }),
  );
  const baseUrl = await localModel(cleanups, () => ({ content: "Done." }));
  const rootPath = path.join(root, "project");
  await fs.mkdir(rootPath);
  const host = new RuntimeHost(path.join(root, "data"), schedulerMs);
  await host.start();
  cleanups.push(() => host.stop());
  const client = new HostClient(host.dataDir);
  cleanups.push(async () => client.close());
  const events: RunEvent[] = [];
  client.onEvent((event) => events.push(event));
  const { id: projectId } = (await client.request("createProject", {
    rootPath,
    permissionMode: "yolo",
  })) as { id: string };
  await client.request("setSetting", {
    key: "sciAutoGroundAllModes",
    value: "0",
  });
  await client.request("saveProvider", providerAt(baseUrl));
  const ended = (runId: string) =>
    events.some(
      (event) =>
        event.runId === runId &&
        /^run\.(finished|failed|cancelled)$/.test(event.type),
    );
  return { root, rootPath, host, client, events, projectId, ended };
}
