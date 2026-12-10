import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";
import { DiagnosticsService } from "../src/runtime/diagnostics.js";
import { UpdateManager } from "../src/runtime/update-manager.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});
async function tempDir(prefix: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  roots.push(root);
  return root;
}

describe("diagnostics", () => {
  it("exports run, tool, approval and provider metadata with secrets redacted", async () => {
    const diagnostics = new DiagnosticsService(await tempDir("tsunami-diag-"));
    const result = await diagnostics.export({
      runs: [
        {
          id: "r1",
          provider: "fixture",
          model: "m1",
          goalId: "g1",
          agentId: "a1",
          apiKey: "sk-secret",
        },
      ],
      tools: [
        { name: "read", durationMs: 12, authorization: "Bearer private" },
      ],
      approvals: [{ decision: "approved", args: { token: "private" } }],
    });
    const content = JSON.stringify(result);
    assert.match(content, /fixture/);
    assert.match(content, /durationMs/);
    assert.doesNotMatch(content, /sk-secret|private/);
    assert.equal(result.runs?.[0]?.apiKey, "[REDACTED]");
  });

  it("rotates bounded diagnostic log files", async () => {
    const dir = await tempDir("tsunami-log-");
    const diagnostics = new DiagnosticsService(dir, {
      maxLogBytes: 32,
      retainedLogs: 2,
    });
    await diagnostics.appendLog("12345678901234567890\n");
    await diagnostics.appendLog("abcdefghijklmnopqrst\n");
    await diagnostics.appendLog("ABCDEFGHIJKLMNOPQRST\n");
    const files = (await fs.readdir(dir)).filter((name) =>
      name.startsWith("runtime.log"),
    );
    assert.deepEqual(files.sort(), [
      "runtime.log",
      "runtime.log.1",
      "runtime.log.2",
    ]);
    assert.equal((await fs.stat(path.join(dir, "runtime.log.2"))).size, 21);
  });
});

describe("update integrity and recovery markers", () => {
  it("rejects a manifest changed after its signature was made", async () => {
    const root = await tempDir("tsunami-update-signature-");
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const unsigned = {
      version: "0.2.0",
      url: "file:///missing.exe",
      sha256: "0".repeat(64),
    };
    const signature = crypto
      .sign(null, Buffer.from(JSON.stringify(unsigned)), privateKey)
      .toString("base64");
    // Manifests must come over https; loopback http stands in for a server.
    let body = JSON.stringify({ ...unsigned, signature });
    const server = http.createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(body);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;
    const manifestUrl = `http://127.0.0.1:${port}/manifest.json`;
    try {
      const manager = new UpdateManager(path.join(root, "data"), "0.1.0", {
        manifestPublicKey: publicKey
          .export({ format: "pem", type: "spki" })
          .toString(),
      });
      assert.equal((await manager.check(manifestUrl)).phase, "available");
      body = JSON.stringify({ ...unsigned, version: "0.3.0", signature });
      const changed = await manager.check(manifestUrl);
      assert.equal(changed.phase, "failed");
      assert.match(changed.error ?? "", /signature/i);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("records migration failure and a rollback marker", async () => {
    const manager = new UpdateManager(
      await tempDir("tsunami-update-migration-"),
    );
    const result = await manager.recordMigrationFailure("schema v4 rejected");
    assert.equal(result.phase, "rollback-required");
    assert.equal(result.migrationStatus, "failed");
    assert.ok(result.rollbackRequired);
    assert.match(result.error ?? "", /schema v4/);
  });
});
