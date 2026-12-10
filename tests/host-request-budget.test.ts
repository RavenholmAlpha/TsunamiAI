import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import {
  endpointFor,
  MAX_HOST_CONNECTIONS,
  RuntimeHost,
} from "../src/runtime/host.js";

it("caps simultaneous local Host sockets and releases slots after disconnect", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-connection-budget-"),
  );
  const host = new RuntimeHost(root);
  const sockets: net.Socket[] = [];
  await host.start();
  try {
    for (let i = 0; i < MAX_HOST_CONNECTIONS; i++) {
      const socket = net.createConnection(endpointFor(root));
      socket.on("error", () => undefined);
      sockets.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("error", reject);
      });
    }
    const excess = net.createConnection(endpointFor(root));
    excess.on("error", () => undefined);
    const closed = new Promise<void>((resolve) =>
      excess.once("close", () => resolve()),
    );
    sockets.push(excess);
    await closed;
    const first = sockets[0];
    first?.destroy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const replacement = net.createConnection(endpointFor(root));
    replacement.on("error", () => undefined);
    sockets.push(replacement);
    await new Promise<void>((resolve, reject) => {
      replacement.once("connect", resolve);
      replacement.once("error", reject);
    });
  } finally {
    for (const socket of sockets) socket.destroy();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 20000);

it("bounds slow requests while allowing cancellation and recovers capacity afterward", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-request-budget-"),
  );
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  const hooks = host as unknown as {
    dispatch(method: string, params: Record<string, unknown>): Promise<unknown>;
  };
  const original = hooks.dispatch.bind(host);
  let unblock!: () => void;
  const gate = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  let entered = 0;
  let blockSnapshots = false;
  const spy = vi
    .spyOn(hooks, "dispatch")
    .mockImplementation(async (method, params) => {
      if (method === "snapshot" && blockSnapshots) {
        entered++;
        await gate;
      }
      return original(method, params);
    });
  await host.start();
  const requests: Array<Promise<unknown>> = [];
  try {
    const project = host.store.createProject({
      rootPath: root,
      name: "Fixture",
    });
    const session = host.store.createSession(project.id, "fixture");
    const run = host.store.createRun(session.id);
    await client.connect();
    blockSnapshots = true;
    for (let i = 0; i < 32; i++) requests.push(client.request("snapshot"));
    await expect.poll(() => entered).toBe(32);
    await expect(client.request("snapshot")).rejects.toThrow(
      /concurrency limit/,
    );
    await expect(
      client.request("abortRun", { runId: run.id }),
    ).resolves.toMatchObject({ ok: true });
    expect(host.store.getRun(run.id)?.status).toBe("cancelled");
    unblock();
    await Promise.all(requests);
    await expect(client.request("snapshot")).resolves.toBeTruthy();
  } finally {
    unblock();
    await Promise.allSettled(requests);
    spy.mockRestore();
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
