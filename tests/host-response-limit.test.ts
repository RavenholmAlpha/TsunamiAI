import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { MAX_HOST_RESPONSE_BYTES, RuntimeHost } from "../src/runtime/host.js";

it("rejects an oversized Host IPC response without closing the client", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-host-response-cap-"),
  );
  const dataDir = path.join(root, "data");
  const host = new RuntimeHost(dataDir);
  const client = new HostClient(dataDir);
  try {
    await host.start();
    const oversizedResult = JSON.stringify("x".repeat(MAX_HOST_RESPONSE_BYTES));
    host.store.db
      .prepare(
        "INSERT INTO operations(id,fingerprint,outcome,result_json,updated_at) VALUES (?,?,?,?,?)",
      )
      .run(
        "oversized-operation",
        "fixture-fingerprint",
        "succeeded",
        oversizedResult,
        new Date().toISOString(),
      );
    await expect(
      client.request("getOperation", { operationId: "oversized-operation" }),
    ).rejects.toThrow(/4 MiB IPC response limit/);
    await expect(client.request("hostStatus")).resolves.toMatchObject({
      status: "ready",
    });
  } finally {
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 20000);
