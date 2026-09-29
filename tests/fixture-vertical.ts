import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type { Project, RunEvent, Session } from "../src/shared/contracts.js";

let requests = 0;
const server = http.createServer((request, response) => {
  if (request.url !== "/v1/chat/completions") {
    response.writeHead(404);
    response.end();
    return;
  }
  request.resume();
  request.on("end", () => {
    requests += 1;
    const toolEvent = {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call_write",
                function: {
                  name: "write_file",
                  arguments: JSON.stringify({
                    path: "result.txt",
                    content: "TSUNAMI fixture result\n",
                  }),
                },
              },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    };
    const finalEvent = {
      choices: [
        {
          delta: {
            content: "Updated the fixture and returned the tool result.",
          },
          finish_reason: "stop",
        },
      ],
    };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(
      `data: ${JSON.stringify(requests === 1 ? toolEvent : finalEvent)}\n\n`,
    );
    response.write("data: [DONE]\n\n");
    response.end();
  });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address === "object");
const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-vertical-"));
const projectRoot = path.join(root, "temporary repo");
await fs.mkdir(projectRoot, { recursive: true });
await fs.writeFile(path.join(projectRoot, "README.md"), "before\n", "utf8");
const host = new RuntimeHost(path.join(root, "data"));
await host.start();
const client = new HostClient(path.join(root, "data"));
const events: RunEvent[] = [];
const unsubscribe = client.onEvent((event) => events.push(event));
try {
  const project = (await client.request("createProject", {
    rootPath: projectRoot,
    name: "Vertical fixture",
  })) as Project;
  const session = (await client.request("createSession", {
    projectId: project.id,
    title: "Real tool loop",
  })) as Session;
  await client.request("saveProvider", {
    id: "fixture",
    name: "Fixture",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    // Engine requires a configured credential even for this deterministic local
    // fixture. The value is never sent to an external service.
    apiKey: "fixture",
    modelId: "fixture",
    tools: true,
    images: false,
    reasoning: false,
    parallelTools: true,
  });
  const run = (await client.request("sendMessage", {
    sessionId: session.id,
    prompt: "Write result.txt with the fixture result.",
    mode: "execute",
    permissionMode: "auto",
  })) as { runId: string };
  await new Promise<void>((resolve, reject) => {
    const deadline = setTimeout(
      () => reject(new Error("Timed out waiting for run.finished")),
      20_000,
    );
    const check = () => {
      const done = events.find(
        (event) =>
          event.runId === run.runId &&
          (event.type === "run.finished" || event.type === "run.failed"),
      );
      if (!done) {
        setTimeout(check, 25);
        return;
      }
      clearTimeout(deadline);
      done.type === "run.finished"
        ? resolve()
        : reject(new Error(String(done.payload.error)));
    };
    check();
  });
  const output = await fs.readFile(
    path.join(projectRoot, "result.txt"),
    "utf8",
  );
  assert.equal(output, "TSUNAMI fixture result\n");
  assert.ok(events.some((event) => event.type === "tool.succeeded"));
  assert.ok(events.some((event) => event.type === "assistant.final"));
  assert.equal(requests, 2);
  console.log(
    JSON.stringify({
      ok: true,
      runId: run.runId,
      requests,
      events: events.length,
      output,
    }),
  );
} finally {
  unsubscribe();
  client.close();
  await host.stop();
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
