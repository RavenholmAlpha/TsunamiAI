import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { HostClient, waitForHost } from "../src/desktop/host-client.js";
import type { Project, Session } from "../src/shared/contracts.js";
import {
  killPackagedHost,
  packagedApp,
  startPackagedHost,
} from "./packaged-app.js";

const app = packagedApp();
const root = await fs.mkdtemp(
  path.join(os.tmpdir(), "tsunami-crash-recovery-"),
);
const dataDir = path.join(root, "user-data");
const projectRoot = path.join(root, "project");
await fs.mkdir(projectRoot, { recursive: true });
await fs.writeFile(path.join(projectRoot, "README.md"), "before\n", "utf8");

let requestSeenResolve: (() => void) | undefined;
const requestSeen = new Promise<void>((resolve) => {
  requestSeenResolve = resolve;
});
const server = http.createServer((request, response) => {
  if (request.url !== "/v1/chat/completions") {
    response.writeHead(404);
    response.end();
    return;
  }
  request.resume();
  request.on("end", () => {
    requestSeenResolve?.();
    // Keep the provider request open until the Host is forcibly terminated.
    void response;
  });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address === "object");

const first = startPackagedHost(app, dataDir);
let firstClient: HostClient | undefined;
let second: ReturnType<typeof startPackagedHost> | undefined;
let secondClient: HostClient | undefined;
try {
  await waitForHost(dataDir, 20_000);
  firstClient = new HostClient(dataDir);
  const project = (await firstClient.request("createProject", {
    rootPath: projectRoot,
    name: "Crash recovery fixture",
  })) as Project;
  const session = (await firstClient.request("createSession", {
    projectId: project.id,
    title: "Interrupted run",
  })) as Session;
  await firstClient.request("saveProvider", {
    id: "crash-fixture",
    name: "Crash fixture",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    apiKey: "fixture",
    modelId: "fixture",
    tools: true,
  });
  const run = (await firstClient.request("sendMessage", {
    sessionId: session.id,
    prompt: "Hold this run until the Host is terminated.",
    mode: "execute",
    permissionMode: "auto",
  })) as { runId: string };
  await requestSeen;
  await killPackagedHost(first);
  firstClient.close();

  second = startPackagedHost(app, dataDir);
  await waitForHost(dataDir, 20_000);
  secondClient = new HostClient(dataDir);
  const snapshot = (await secondClient.request("snapshot")) as {
    runs: Array<{ id: string; status: string }>;
    events: Array<{ runId?: string; type: string }>;
  };
  const recovered = snapshot.runs.find((item) => item.id === run.runId);
  assert(recovered, "Recovered run missing from snapshot");
  assert.ok(
    ["interrupted", "unknown"].includes(recovered.status),
    `Unexpected recovered status: ${recovered.status}`,
  );
  assert.ok(
    snapshot.events.some(
      (event) =>
        event.runId === run.runId &&
        ["run.interrupted", "run.unknown"].includes(event.type),
    ),
  );
  console.log(
    JSON.stringify({
      ok: true,
      runId: run.runId,
      recoveredStatus: recovered.status,
      recoveryEvent: snapshot.events.find(
        (event) =>
          event.runId === run.runId &&
          ["run.interrupted", "run.unknown"].includes(event.type),
      )?.type,
    }),
  );
} finally {
  firstClient?.close();
  secondClient?.close();
  await killPackagedHost(first);
  if (second) await killPackagedHost(second);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 200,
  });
}
