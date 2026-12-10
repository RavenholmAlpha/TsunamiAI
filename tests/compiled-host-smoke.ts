import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { HostClient, waitForHost } from "../src/desktop/host-client.js";

// Exercise compiled desktop/main.js in a real Electron main process with fresh data.
const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-compiled-host-"));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.TSUNAMI_ALLOW_INSECURE_SECRETS;
const child = spawn(
  path.resolve("node_modules/electron/dist/electron.exe"),
  [path.resolve("."), "--host", `--data-dir=${root}`],
  {
    env,
    windowsHide: true,
    stdio: ["ignore", "inherit", "inherit"],
  },
);
const client = new HostClient(root);
try {
  await waitForHost(root, 20000);
  const status = (await client.request("hostStatus")) as {
    vault?: { available: boolean; message?: string };
  };
  assert.equal(status.vault?.available, true, status.vault?.message);
  await client.request("saveProvider", {
    id: "compiled-fixture",
    name: "Compiled fixture",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:9/v1",
    modelId: "fixture",
    apiKey: "compiled-host-local-secret",
  });
  const raw = await fs.readFile(path.join(root, "secrets.json"), "utf8");
  assert.equal(raw.includes("compiled-host-local-secret"), false);
  const records = Object.values(JSON.parse(raw)) as Array<{ mode: string }>;
  assert(records.length > 0);
  assert(records.every((record) => record.mode === "electron"));
  console.log(
    "Compiled Electron Host IPC, embedded Vault and OS credential storage: PASS",
  );
} finally {
  client.close();
  if (child.pid && child.exitCode === null) {
    await new Promise<void>((resolve) =>
      execFile("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], () =>
        resolve(),
      ),
    );
  }
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}
