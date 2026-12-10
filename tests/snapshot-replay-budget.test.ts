import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { RuntimeStore } from "../src/runtime/store.js";

it("rejects invalid event query numbers without limiting legitimate recovery pages", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-event-query-validation-"),
  );
  const store = new RuntimeStore(root);
  try {
    store.emit({ type: "fixture", payload: {} });
    for (const invalid of [
      -1,
      1.5,
      NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() => store.listEvents(invalid, 10)).toThrow(/Event cursor/);
      expect(() => store.listEvents(0, invalid)).toThrow(/Event limit/);
    }
    expect(store.listEvents(0, 0)).toEqual([]);
    expect(store.listEvents(0, 100_000)).toHaveLength(1);
    expect(store.listEvents(1, 100_000)).toEqual([]);
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("caps direct snapshot event loading before serialization", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-snapshot-query-cap-"),
  );
  const store = new RuntimeStore(root);
  try {
    store.db.transaction(() => {
      for (let i = 0; i < 1005; i++)
        store.emit({ type: "fixture", payload: { i } });
    })();
    const host = {
      status: "ready" as const,
      endpoint: "fixture",
      version: "fixture",
    };
    expect(store.snapshot(host, 0, 1000).events).toHaveLength(1000);
    expect(store.snapshot(host, 0, 1000000).events).toHaveLength(1000);
    expect(store.snapshot(host, 0, NaN).events).toHaveLength(500);
    expect(store.snapshot(host, 0, Infinity).events).toHaveLength(500);
    expect(store.snapshot(host, 0, -Infinity).events).toHaveLength(500);
    expect(store.snapshot(host, 0, 0).events).toHaveLength(1);
    expect(() => store.snapshot(host, Number.NaN)).toThrow(
      "Invalid snapshot event sequence",
    );
    expect(
      store.snapshot(host, 0, 2).events.map((event) => event.sequence),
    ).toEqual([1, 2]);
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("rejects excessive snapshot replay limits and unsafe IPC sequence values", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-snapshot-ipc-cap-"),
  );
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  try {
    await host.start();
    for (const params of [
      { eventLimit: 1001 },
      { eventLimit: Number.MAX_SAFE_INTEGER + 1 },
      { afterSequence: Number.MAX_SAFE_INTEGER + 1 },
    ])
      await expect(client.request("snapshot", params)).rejects.toThrow(
        /Invalid parameter/,
      );
    await expect(
      client.request("snapshot", { afterSequence: 0, eventLimit: 1000 }),
    ).resolves.toHaveProperty("events");
  } finally {
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
