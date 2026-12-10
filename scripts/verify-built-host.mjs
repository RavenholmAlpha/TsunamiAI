import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const script = fileURLToPath(import.meta.url);
const workspace = path.resolve(path.dirname(script), "..");
if (!process.versions.electron) {
  const require = createRequire(import.meta.url);
  const executable = require("electron");
  assert.equal(typeof executable, "string");
  const result = spawnSync(executable, [script], {
    cwd: workspace,
    stdio: "inherit",
    windowsHide: true,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      TSUNAMI_ALLOW_INSECURE_SECRETS: "1",
    },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} else {
  const { RuntimeHost } = await import(
    pathToFileURL(path.join(workspace, "dist-electron/runtime/host.js")).href
  );
  const { HostClient } = await import(
    pathToFileURL(path.join(workspace, "dist-electron/desktop/host-client.js"))
      .href
  );
  const dataDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-built-host-"),
  );
  let host = new RuntimeHost(dataDir);
  let client = new HostClient(dataDir);
  try {
    await host.start();
    const status = await client.request("hostStatus");
    assert.equal(status.status, "ready");
    assert.equal(status.vault?.available, true, status.vault?.message);
    const snapshot = await client.request("snapshot");
    assert.ok(Array.isArray(snapshot.events));
    assert.ok(Array.isArray(snapshot.projects));
    const projectRoot = path.join(dataDir, "fixture-project");
    await fs.mkdir(projectRoot);
    const project = await client.request("createProject", {
      rootPath: projectRoot,
      name: "Built Host fixture",
    });
    const session = await client.request("createSession", {
      projectId: project.id,
      title: "Restart fixture",
    });
    assert.equal(typeof project.id, "string");
    assert.equal(typeof session.id, "string");
    client.close();
    await host.stop();
    host = new RuntimeHost(dataDir);
    client = new HostClient(dataDir);
    await host.start();
    const restored = await client.request("snapshot");
    assert.ok(
      restored.projects.some(
        (item) => item.id === project.id && item.rootPath === projectRoot,
      ),
    );
    assert.ok(
      restored.sessions.some(
        (item) =>
          item.id === session.id &&
          item.projectId === project.id &&
          item.title === "Restart fixture",
      ),
    );
    const restartedStatus = await client.request("hostStatus");
    assert.equal(restartedStatus.status, "ready");
    assert.equal(restartedStatus.vault?.available, true);
    console.log(
      JSON.stringify({
        ok: true,
        scope: "compiled-host-not-packaged-installer",
        electron: process.versions.electron,
        nodeAbi: process.versions.modules,
        status: status.status,
        vaultAvailable: status.vault.available,
        events: snapshot.events.length,
        restartVerified: true,
        projectRestored: true,
        sessionRestored: true,
      }),
    );
  } finally {
    client.close();
    await host.stop();
    await fs.rm(dataDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}
