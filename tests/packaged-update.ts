import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { HostClient, waitForHost } from "../src/desktop/host-client.js";

const executable = path.resolve("dist/smoke-install-final27/TSUNAMI.exe");
const root = await fs.mkdtemp(
  path.join(os.tmpdir(), "tsunami-packaged-update-"),
);
const dataDir = path.join(root, "data");
const artifact = Buffer.from("packaged update fixture\n");
const sha256 = crypto.createHash("sha256").update(artifact).digest("hex");
const server = http.createServer((request, response) => {
  if (request.url === "/manifest.json") {
    response.end(
      JSON.stringify({
        version: "0.2.0",
        url: `http://127.0.0.1:${(server.address() as { port: number }).port}/update.exe`,
        sha256,
      }),
    );
    return;
  }
  if (request.url === "/update.exe") {
    response.end(artifact);
    return;
  }
  response.writeHead(404);
  response.end();
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as { port: number }).port;
const child = spawn(executable, ["--host", `--data-dir=${dataDir}`], {
  windowsHide: true,
  stdio: "ignore",
});
const client = new HostClient(dataDir);
async function killTree(pid: number | undefined): Promise<void> {
  if (!pid) return;
  await new Promise<void>((resolve) => {
    const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
    killer.once("exit", () => resolve());
    killer.once("error", () => resolve());
  });
}
try {
  await waitForHost(dataDir, 20_000);
  assert.equal(
    ((await client.request("updateStatus")) as { phase: string }).phase,
    "idle",
  );
  const available = (await client.request("checkUpdate", {
    manifestUrl: `http://127.0.0.1:${port}/manifest.json`,
  })) as { phase: string };
  assert.equal(available.phase, "available");
  const ready = (await client.request("downloadUpdate")) as {
    phase: string;
    artifactPath: string;
  };
  assert.equal(ready.phase, "ready");
  assert.deepEqual(await fs.readFile(ready.artifactPath), artifact);
  await client.request("prepareUpdate");
  await fs.access(path.join(dataDir, "update-pending.json"));
  await client.request("clearUpdate");
  await assert.rejects(fs.access(path.join(dataDir, "update-pending.json")));
  console.log(
    JSON.stringify({ ok: true, phase: ready.phase, bytes: artifact.length }),
  );
} finally {
  client.close();
  await killTree(child.pid);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}
