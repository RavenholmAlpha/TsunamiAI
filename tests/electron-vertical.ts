import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright";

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
    const payload =
      requests === 1
        ? {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "electron_write",
                      function: {
                        name: "write_file",
                        arguments: JSON.stringify({
                          path: "electron-result.txt",
                          content: "TSUNAMI installed vertical result\n",
                        }),
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          }
        : {
            choices: [
              {
                delta: {
                  content: "Installed TSUNAMI completed the real tool loop.",
                },
                finish_reason: "stop",
              },
            ],
          };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(`data: ${JSON.stringify(payload)}\n\n`);
    response.write("data: [DONE]\n\n");
    response.end();
  });
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address === "object");
const root = await fs.mkdtemp(
  path.join(os.tmpdir(), "tsunami-electron-vertical-"),
);
const projectRoot = path.join(root, "temporary repo");
await fs.mkdir(projectRoot, { recursive: true });
await fs.writeFile(path.join(projectRoot, "README.md"), "before\n", "utf8");
const userData = await fs.mkdtemp(
  path.join(os.tmpdir(), "tsunami-electron-user-"),
);
const executable = path.resolve("dist/smoke-install-final27/TSUNAMI.exe");
const app = await electron.launch({
  executablePath: executable,
  args: [`--user-data-dir=${userData}`],
  timeout: 30_000,
});

async function terminateAppTree(pid: number | undefined): Promise<void> {
  if (!pid) return;
  await new Promise<void>((resolve) => {
    execFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], () =>
      resolve(),
    );
  });
}

try {
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await page.waitForFunction(
    () => typeof window.tsunami !== "undefined",
    undefined,
    {
      timeout: 10_000,
    },
  );
  await page.locator(".host-dot.ready").first().waitFor({ timeout: 20_000 });
  await page.evaluate(() => {
    const state = window as Window & {
      __tsunamiEvents?: unknown[];
      __tsunamiUnsubscribe?: () => void;
    };
    state.__tsunamiEvents = [];
    state.__tsunamiUnsubscribe = window.tsunami.onEvent((event) => {
      state.__tsunamiEvents?.push(event);
    });
  });
  const run = await page.evaluate(
    async ({ rootPath, port }) => {
      const project = (await window.tsunami.request("createProject", {
        rootPath,
        name: "Installed vertical fixture",
      })) as { id: string };
      const session = (await window.tsunami.request("createSession", {
        projectId: project.id,
        title: "Installed real tool loop",
      })) as { id: string };
      await window.tsunami.request("saveProvider", {
        id: "electron-fixture",
        name: "Installed fixture",
        protocol: "openai-chat",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: "fixture",
        modelId: "fixture",
        tools: true,
        images: false,
        reasoning: false,
        parallelTools: true,
      });
      return (await window.tsunami.request("sendMessage", {
        sessionId: session.id,
        prompt: "Write electron-result.txt with the fixture result.",
        mode: "execute",
        permissionMode: "auto",
      })) as { runId: string };
    },
    { rootPath: projectRoot, port: address.port },
  );
  const deadline = Date.now() + 60_000;
  let terminal: { runId?: string; type: string } | undefined;
  while (Date.now() < deadline) {
    const current = await page.evaluate(
      () =>
        (
          window as Window & {
            __tsunamiEvents?: Array<{ runId?: string; type: string }>;
          }
        ).__tsunamiEvents ?? [],
    );
    terminal = current.find(
      (event) =>
        event.runId === run.runId &&
        ["run.finished", "run.failed"].includes(event.type),
    );
    if (terminal) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(terminal, "Timed out waiting for installed Host run completion");
  const events = await page.evaluate(
    () =>
      (
        window as Window & {
          __tsunamiEvents?: Array<{ runId?: string; type: string }>;
        }
      ).__tsunamiEvents ?? [],
  );
  terminal = events.find(
    (event) =>
      event.runId === run.runId &&
      ["run.finished", "run.failed"].includes(event.type),
  );
  assert.equal(terminal?.type, "run.finished", JSON.stringify(events));
  assert.ok(events.some((event) => event.type === "tool.succeeded"));
  assert.equal(
    await fs.readFile(path.join(projectRoot, "electron-result.txt"), "utf8"),
    "TSUNAMI installed vertical result\n",
  );
  const snapshot = (await page.evaluate(() =>
    window.tsunami.request("snapshot"),
  )) as {
    host: { status: string };
    projects: Array<{ rootPath: string }>;
    runs: Array<{ id: string; status: string }>;
  };
  assert.equal(snapshot.host.status, "ready");
  assert.ok(
    snapshot.projects.some((project) => project.rootPath === projectRoot),
  );
  assert.equal(
    snapshot.runs.find((item) => item.id === run.runId)?.status,
    "succeeded",
  );
  console.log(
    JSON.stringify({
      ok: true,
      requests,
      runId: run.runId,
      events: events.length,
      output: "TSUNAMI installed vertical result\\n",
    }),
  );
} finally {
  await terminateAppTree(app.process().pid);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const directory of [root, userData]) {
    try {
      await fs.rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    } catch {
      // Electron may retain a short-lived lock after the process tree exits.
    }
  }
}
