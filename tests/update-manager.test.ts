import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";
import { UpdateManager } from "../src/runtime/update-manager.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("UpdateManager", () => {
  it("checks a local manifest, verifies download hash, backs up data, and prepares install", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-update-"));
    roots.push(root);
    const dataDir = path.join(root, "data");
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(path.join(dataDir, "settings.json"), "before\n", "utf8");
    const artifact = Buffer.from("TSUNAMI update fixture\n");
    const hash = crypto.createHash("sha256").update(artifact).digest("hex");
    const server = http.createServer((request, response) => {
      if (request.url === "/manifest.json") {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            version: "0.2.0",
            url: `http://127.0.0.1:${(server.address() as { port: number }).port}/artifact.exe`,
            sha256: hash,
          }),
        );
        return;
      }
      if (request.url === "/artifact.exe") {
        response.end(artifact);
        return;
      }
      response.writeHead(404);
      response.end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as { port: number }).port;
    const manager = new UpdateManager(dataDir, "0.1.0");
    try {
      const available = await manager.check(
        `http://127.0.0.1:${port}/manifest.json`,
      );
      assert.equal(available.phase, "available");
      const ready = await manager.download();
      assert.equal(ready.phase, "ready");
      assert.deepEqual(await fs.readFile(ready.artifactPath!), artifact);
      const backed = await manager.backup();
      assert.ok(backed.backupPath);
      await manager.prepareInstall();
      assert.equal(
        await fs
          .access(path.join(dataDir, "update-pending.json"))
          .then(() => true),
        true,
      );
      await fs.writeFile(
        path.join(dataDir, "settings.json"),
        "changed\n",
        "utf8",
      );
      await manager.restore(backed.backupPath);
      assert.equal(
        await fs.readFile(path.join(dataDir, "settings.json"), "utf8"),
        "before\n",
      );
      await fs.writeFile(ready.artifactPath!, "tampered", "utf8");
      await assert.rejects(manager.prepareInstall(), /hash changed/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("keeps or deletes data only through the explicit uninstall policy", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-update-policy-"),
    );
    roots.push(root);
    const dataDir = path.join(root, "data");
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(path.join(dataDir, "marker"), "keep", "utf8");
    const manager = new UpdateManager(dataDir);
    await manager.uninstallData("preserve");
    assert.equal(
      await fs.readFile(path.join(dataDir, "marker"), "utf8"),
      "keep",
    );
    await manager.uninstallData("delete");
    await assert.rejects(fs.access(dataDir));
  });
});
