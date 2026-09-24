import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";

it("exposes the verified update workflow over the real Host IPC", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-update-host-"));
  const dataDir = path.join(root, "data");
  const artifact = Buffer.from("update-host-fixture");
  const sha256 = crypto.createHash("sha256").update(artifact).digest("hex");
  const server = http.createServer((request, response) => {
    if (request.url === "/manifest.json") {
      response.setHeader("content-type", "application/json");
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
  const host = new RuntimeHost(dataDir);
  const client = new HostClient(dataDir);
  try {
    await host.start();
    const status = (await client.request("updateStatus")) as { phase: string };
    assert.equal(status.phase, "idle");
    const checked = (await client.request("checkUpdate", {
      manifestUrl: `http://127.0.0.1:${port}/manifest.json`,
    })) as { phase: string };
    assert.equal(checked.phase, "available");
    const downloaded = (await client.request("downloadUpdate")) as {
      phase: string;
      artifactPath: string;
    };
    assert.equal(downloaded.phase, "ready");
    assert.deepEqual(await fs.readFile(downloaded.artifactPath), artifact);
    const backup = (await client.request("backupData")) as {
      backupPath: string;
    };
    assert.ok(backup.backupPath);
    await client.request("prepareUpdate");
    await fs.access(path.join(dataDir, "update-pending.json"));
    await client.request("clearUpdate");
    await assert.rejects(fs.access(path.join(dataDir, "update-pending.json")));
  } finally {
    client.close();
    await host.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
