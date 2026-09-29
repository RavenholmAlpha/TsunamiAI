import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { HostClient, waitForHost } from "../src/desktop/host-client.js";

const executable = path.resolve("dist/smoke-install-final27/TSUNAMI.exe");
const root = await fs.mkdtemp(
  path.join(os.tmpdir(), "tsunami-packaged-abort-"),
);
const dataDir = path.join(root, "data");
const projectRoot = path.join(root, "project");
await fs.mkdir(projectRoot, { recursive: true });

let requestSeenResolve: (() => void) | undefined;
let requestClosedResolve: (() => void) | undefined;
const requestSeen = new Promise<void>((resolve) => {
  requestSeenResolve = resolve;
});
const requestClosed = new Promise<void>((resolve) => {
  requestClosedResolve = resolve;
});
const server = http.createServer((request, response) => {
  if (request.url !== "/v1/chat/completions") {
    response.writeHead(404);
    response.end();
    return;
  }
  request.resume();
  request.on("end", () => requestSeenResolve?.());
  request.on("close", () => requestClosedResolve?.());
  void response;
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address !== "object")
  throw new Error("Server did not start");

const host = spawn(executable, ["--host", `--data-dir=${dataDir}`], {
  windowsHide: true,
  stdio: "ignore",
});
const client = new HostClient(dataDir);
try {
  await waitForHost(dataDir, 10_000);
  const project = (await client.request("createProject", {
    rootPath: projectRoot,
    name: "Packaged abort",
  })) as { id: string };
  const session = (await client.request("createSession", {
    projectId: project.id,
    title: "Packaged abort fixture",
  })) as { id: string };
  await client.request("saveProvider", {
    id: "packaged-abort",
    name: "Packaged abort",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    modelId: "fixture",
    apiKey: "fixture",
    tools: true,
  });
  const run = (await client.request("sendMessage", {
    sessionId: session.id,
    prompt: "Hold this packaged request until cancellation.",
    mode: "execute",
    permissionMode: "auto",
  })) as { runId: string };
  await requestSeen;
  await client.request("abortRun", { runId: run.runId });
  await Promise.race([
    requestClosed,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error("Packaged Engine request was not closed")),
        5_000,
      ),
    ),
  ]);
  const snapshot = (await client.request("snapshot")) as {
    runs: Array<{ id: string; status: string }>;
  };
  assert.equal(
    snapshot.runs.find((candidate) => candidate.id === run.runId)?.status,
    "cancelled",
  );
  console.log(JSON.stringify({ ok: true, runId: run.runId }));
} finally {
  client.close();
  await new Promise<void>((resolve) =>
    execFile("taskkill.exe", ["/PID", String(host.pid), "/T", "/F"], () =>
      resolve(),
    ),
  );
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 3,
    retryDelay: 100,
  });
}
