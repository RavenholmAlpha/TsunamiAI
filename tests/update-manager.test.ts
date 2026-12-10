import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it, vi } from "vitest";
import {
  UpdateManager,
  type UpdateState,
} from "../src/runtime/update-manager.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("UpdateManager", () => {
  it("validates persisted state fields without deleting malformed data", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-update-state-shape-"),
    );
    roots.push(root);
    const manager = new UpdateManager(root);
    const initial = await manager.state();
    const file = path.join(root, "update-state.json");
    for (const value of [
      null,
      [],
      { phase: "ready" },
      { ...initial, phase: "unknown" },
      { ...initial, currentVersion: 1 },
      { ...initial, updatedAt: "bad-date" },
      { ...initial, artifactPath: {} },
      { ...initial, rollbackRequired: "true" },
      { ...initial, migrationStatus: ["pending"] },
    ]) {
      const raw = JSON.stringify(value);
      await fs.writeFile(file, raw);
      assert.deepEqual(await manager.state(), initial);
      assert.equal(await fs.readFile(file, "utf8"), raw);
    }
    const valid: UpdateState = {
      ...initial,
      phase: "rollback-required",
      migrationStatus: "failed",
      rollbackRequired: true,
      error: "fixture",
      backupPath: "fixture-backup",
    };
    await fs.writeFile(file, JSON.stringify(valid));
    assert.deepEqual(await manager.state(), valid);
  });
  it("preserves durable state when publishing a replacement fails", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-update-state-"),
    );
    roots.push(root);
    const manager = new UpdateManager(root);
    const writer = manager as unknown as {
      writeState(state: UpdateState): Promise<UpdateState>;
    };
    const previous = await manager.state();
    await writer.writeState(previous);
    const next: UpdateState = {
      ...previous,
      phase: "available",
      targetVersion: "0.2.0",
    };
    const rename = vi
      .spyOn(fs, "rename")
      .mockRejectedValueOnce(new Error("fixture state publish failure"));
    try {
      await assert.rejects(
        writer.writeState(next),
        /fixture state publish failure/,
      );
    } finally {
      rename.mockRestore();
    }
    assert.deepEqual(await manager.state(), previous);
    assert.deepEqual(await fs.readdir(root), ["update-state.json"]);
    await writer.writeState(next);
    assert.deepEqual(await manager.state(), next);
    assert.deepEqual(await fs.readdir(root), ["update-state.json"]);
  });
  it("checks a local manifest, verifies download hash, backs up data, and prepares install", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-update-"));
    roots.push(root);
    const dataDir = path.join(root, "data");
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(path.join(dataDir, "settings.json"), "before\n", "utf8");
    const artifact = Buffer.from("TSUNAMI update fixture\n");
    const hash = crypto.createHash("sha256").update(artifact).digest("hex");
    let artifactRequests = 0;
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
        artifactRequests++;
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
      await assert.rejects(manager.download(), /No update manifest/);
      const available = await manager.check(
        `http://127.0.0.1:${port}/manifest.json`,
      );
      assert.equal(available.phase, "available");
      const [ready, shared] = await Promise.all([
        manager.download(),
        manager.download(),
      ]);
      assert.equal(ready.phase, "ready");
      assert.deepEqual(shared, ready);
      assert.equal(artifactRequests, 1);
      assert.equal((await manager.download()).phase, "ready");
      assert.equal(artifactRequests, 2);
      assert.deepEqual(await fs.readFile(ready.artifactPath!), artifact);
      const originalRename = fs.rename.bind(fs);
      const rename = vi
        .spyOn(fs, "rename")
        .mockImplementation(async (from, to) => {
          if (String(to) === ready.artifactPath)
            throw new Error("fixture installer publication failure");
          return originalRename(from, to);
        });
      try {
        const failed = await manager.download();
        assert.equal(failed.phase, "failed");
        assert.match(
          failed.error ?? "",
          /fixture installer publication failure/,
        );
        assert.deepEqual(await fs.readFile(ready.artifactPath!), artifact);
        assert.deepEqual(await fs.readdir(path.join(dataDir, "updates")), [
          path.basename(ready.artifactPath!),
        ]);
      } finally {
        rename.mockRestore();
      }
      assert.equal((await manager.download()).phase, "ready");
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
