import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type { AppSnapshot, Project, Session } from "../src/shared/contracts.js";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-host-smoke-"));
const projectPath = path.join(root, "project with spaces");
await fs.mkdir(projectPath, { recursive: true });
const host = new RuntimeHost(path.join(root, "data"));
await host.start();
try {
  const client = new HostClient(path.join(root, "data"));
  const created = (await client.request("createProject", {
    rootPath: projectPath,
    name: "Fixture",
  })) as Project;
  assert.equal(created.rootPath, projectPath);
  const session = (await client.request("createSession", {
    projectId: created.id,
    title: "Smoke",
  })) as Session;
  assert.equal(session.projectId, created.id);
  const snapshot = (await client.request("snapshot")) as AppSnapshot;
  assert.equal(snapshot.host.status, "ready");
  assert.equal(snapshot.projects.length, 1);
  assert.equal(snapshot.sessions.length, 1);
  client.close();
  console.log(
    JSON.stringify({
      ok: true,
      projectId: created.id,
      sessionId: session.id,
      hostPid: snapshot.host.pid,
    }),
  );
} finally {
  await host.stop();
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
