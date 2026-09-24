import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-background-"));
const projectRoot = path.join(root, "temporary repo");
const userData = path.join(root, "profile");
await fs.mkdir(projectRoot, { recursive: true });
await fs.mkdir(userData, { recursive: true });
await fs.writeFile(path.join(projectRoot, "README.md"), "before\n", "utf8");

let releaseModel: (() => void) | undefined;
const modelGate = new Promise<void>((resolve) => {
  releaseModel = resolve;
});
let markRequestSeen: (() => void) | undefined;
const requestSeen = new Promise<void>((resolve) => {
  markRequestSeen = resolve;
});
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
    const index = requests;
    if (index === 1) markRequestSeen?.();
    void (async () => {
      if (index === 1) await modelGate;
      const payload =
        index === 1
          ? {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "background_write",
                        function: {
                          name: "write_file",
                          arguments: JSON.stringify({
                            path: "background-result.txt",
                            content: "Host continued after UI exit\n",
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
                  delta: { content: "The background run completed." },
                  finish_reason: "stop",
                },
              ],
            };
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(`data: ${JSON.stringify(payload)}\n\n`);
      response.write("data: [DONE]\n\n");
      response.end();
    })();
  });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address === "object");

const executable = path.resolve("dist/smoke-install-final27/TSUNAMI.exe");
const launch = () =>
  electron.launch({
    executablePath: executable,
    args: [`--user-data-dir=${userData}`],
    timeout: 30_000,
  });
const first = await launch();
let reopened: Awaited<ReturnType<typeof launch>> | undefined;
let hostPid: number | undefined;

async function killTree(pid: number | undefined): Promise<void> {
  if (!pid) return;
  await new Promise<void>((resolve) => {
    execFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], () =>
      resolve(),
    );
  });
}

async function until(
  condition: () => Promise<boolean>,
  label: string,
): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

try {
  const page = await first.firstWindow();
  await page.locator(".host-dot.ready").first().waitFor({ timeout: 20_000 });
  const setup = await page.evaluate(
    async ({ rootPath, port }) => {
      const initial = (await window.tsunami.request("snapshot")) as {
        host: { pid: number };
      };
      const project = (await window.tsunami.request("createProject", {
        rootPath,
        name: "Background fixture",
      })) as { id: string };
      const session = (await window.tsunami.request("createSession", {
        projectId: project.id,
        title: "Continue without UI",
      })) as { id: string };
      await window.tsunami.request("saveProvider", {
        id: "background-fixture",
        name: "Background fixture",
        protocol: "openai-chat",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: "fixture",
        modelId: "fixture",
        tools: true,
      });
      const run = (await window.tsunami.request("sendMessage", {
        sessionId: session.id,
        prompt: "Write background-result.txt.",
        mode: "execute",
        permissionMode: "auto",
      })) as { runId: string };
      return { hostPid: initial.host.pid, runId: run.runId };
    },
    { rootPath: projectRoot, port: address.port },
  );
  hostPid = setup.hostPid;
  await requestSeen;
  await page.evaluate(() => {
    void window.tsunami.quitUi();
  });
  await until(async () => first.process().exitCode !== null, "UI process exit");
  assert.doesNotThrow(() => process.kill(hostPid!, 0), "Host exited with UI");
  releaseModel?.();
  await until(
    async () =>
      (await fs
        .readFile(path.join(projectRoot, "background-result.txt"), "utf8")
        .catch(() => "")) === "Host continued after UI exit\n",
    "background tool write",
  );
  assert.equal(requests, 2);

  reopened = await launch();
  const restored = await reopened.firstWindow();
  await restored
    .locator(".host-dot.ready")
    .first()
    .waitFor({ timeout: 20_000 });
  const snapshot = (await restored.evaluate(() =>
    window.tsunami.request("snapshot"),
  )) as {
    host: { pid: number };
    runs: Array<{ id: string; status: string }>;
    events: Array<{ runId?: string; type: string }>;
  };
  assert.equal(snapshot.host.pid, hostPid, "Reopen started a different Host");
  assert.equal(
    snapshot.runs.find((run) => run.id === setup.runId)?.status,
    "succeeded",
  );
  assert.ok(
    snapshot.events.some(
      (event) => event.runId === setup.runId && event.type === "tool.succeeded",
    ),
  );
  await restored.locator(".event-row.tool\\.succeeded").first().waitFor({
    timeout: 10_000,
  });
  console.log(
    JSON.stringify({
      ok: true,
      hostPid,
      runId: setup.runId,
      requests,
      recoveredEvents: snapshot.events.length,
      uiEventVisible: true,
    }),
  );
} finally {
  releaseModel?.();
  await killTree(reopened?.process().pid);
  await killTree(first.process().pid);
  await killTree(hostPid);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    await fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  } catch {
    // A just-exited Electron process can temporarily retain a Windows file lock.
  }
}
