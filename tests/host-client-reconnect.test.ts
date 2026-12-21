import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  HostClient,
  HostUnreachableError,
} from "../src/desktop/host-client.js";
import { endpointFor, RuntimeHost } from "../src/runtime/host.js";
import type { RunEvent } from "../src/shared/contracts.js";

interface HostInternals {
  emit(event: { type: string; payload: Record<string, unknown> }): void;
  dispatch(method: string, params: Record<string, unknown>): Promise<unknown>;
  skills: { discover(): Promise<unknown> };
  sockets: Set<net.Socket>;
}
const internals = (host: RuntimeHost) => host as unknown as HostInternals;
const dispatch = internals(RuntimeHost.prototype).dispatch;

const cleanup: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  vi.restoreAllMocks();
});

async function dataDir(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ts-reconnect-"));
  cleanup.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  return root;
}

async function startHost(root: string): Promise<RuntimeHost> {
  const host = new RuntimeHost(root);
  cleanup.push(() => host.stop());
  await host.start();
  return host;
}

function connectClient(root: string): {
  client: HostClient;
  events: RunEvent[];
} {
  const client = new HostClient(root);
  const events: RunEvent[] = [];
  client.onEvent((event) => events.push(event));
  cleanup.push(() => client.close());
  return { client, events };
}

const fixtures = (events: RunEvent[]) =>
  events
    .filter((event) => event.type === "fixture")
    .map((event) => event.payload.n as number);

it("does not repeat earlier events after the Host was restarted", async () => {
  const root = await dataDir();
  const first = await startHost(root);
  const { client, events } = connectClient(root);
  await client.connect();
  for (let n = 1; n <= 5; n++)
    internals(first).emit({ type: "fixture", payload: { n } });
  await client.request("hostStatus");
  expect(fixtures(events)).toEqual([1, 2, 3, 4, 5]);
  await first.stop();

  // The next Host is reached as soon as it listens, before it reports ready.
  const second = new RuntimeHost(root);
  cleanup.push(() => second.stop());
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let listening!: () => void;
  const reachable = new Promise<void>((resolve) => {
    listening = resolve;
  });
  vi.spyOn(internals(second).skills, "discover").mockImplementationOnce(
    async () => {
      listening();
      await gate;
    },
  );
  const started = second.start();
  await reachable;
  await client.request("snapshot");
  release();
  await started;
  await client.request("snapshot");
  expect(fixtures(events)).toEqual([1, 2, 3, 4, 5]);
  expect(new Set(events.map((event) => event.eventId)).size).toBe(
    events.length,
  );
});

it("delivers everything that happened during a long interruption once and in order", async () => {
  const root = await dataDir();
  const host = await startHost(root);
  const { client, events } = connectClient(root);
  await client.connect();
  for (const socket of internals(host).sockets) socket.destroy();
  await vi.waitFor(() => expect(client.connected).toBe(false));

  const total = 2_500;
  host.store.db.transaction(() => {
    for (let n = 1; n <= total; n++)
      internals(host).emit({ type: "fixture", payload: { n } });
  })();
  // Work goes on while the missed events are being fetched.
  let live = total;
  vi.spyOn(internals(host), "dispatch").mockImplementation((method, params) => {
    const result = dispatch.call(host, method, params);
    if (method === "snapshot" && live < total + 3)
      internals(host).emit({ type: "fixture", payload: { n: ++live } });
    return result;
  });
  await client.request("hostStatus");
  internals(host).emit({ type: "fixture", payload: { n: ++live } });
  await client.request("hostStatus");
  expect(fixtures(events)).toEqual(
    Array.from({ length: live }, (_, index) => index + 1),
  );
});

it("receives events again after the data was replaced by an older copy", async () => {
  const root = await dataDir();
  await fs.writeFile(
    path.join(root, "host-client.cursor.json"),
    '{"sequence":5000}',
  );
  const host = await startHost(root);
  const { client, events } = connectClient(root);
  await client.connect();
  internals(host).emit({ type: "fixture", payload: { n: 1 } });
  await client.request("snapshot");
  expect(fixtures(events)).toEqual([1]);
});

it("tells a request that cannot have reached the Host from one that may have", async () => {
  const root = await dataDir();
  const { client } = connectClient(root);
  // No Host was ever here.
  await expect(client.request("hostStatus")).rejects.toBeInstanceOf(
    HostUnreachableError,
  );

  const host = await startHost(root);
  await client.connect();
  // The Host's end is closed, but this side has not noticed yet.
  for (const socket of internals(host).sockets) socket.destroy();
  await expect(client.request("hostStatus")).rejects.toBeInstanceOf(
    HostUnreachableError,
  );

  // An orderly stop leaves host.json behind, a crash also the socket file.
  await host.stop();
  await expect(client.request("hostStatus")).rejects.toBeInstanceOf(
    HostUnreachableError,
  );
  if (process.platform !== "win32") {
    await fs.writeFile(endpointFor(root), "");
    await expect(client.request("hostStatus")).rejects.toBeInstanceOf(
      HostUnreachableError,
    );
  }
});

it("does not report a connection that ended together with the answer", async () => {
  const root = await dataDir();
  const server = net.createServer((socket) => {
    socket.on("error", () => undefined);
    socket.on("data", (line) => {
      const { id } = JSON.parse(String(line));
      const answer = { id, ok: true, result: { events: [] } };
      socket.write(`${JSON.stringify(answer)}\nnot a message\n`);
    });
  });
  cleanup.push(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  );
  await new Promise<void>((resolve) =>
    server.listen(endpointFor(root), resolve),
  );
  await fs.writeFile(
    path.join(root, "host.json"),
    JSON.stringify({
      endpoint: endpointFor(root),
      token: "token",
      pid: process.pid,
      version: "0.1.0",
    }),
  );
  const { client } = connectClient(root);
  await expect(client.connect()).rejects.toThrow("closed the connection");
});

it("does not talk to the Host of the folder that its data was copied from", async () => {
  const original = await dataDir();
  const copy = await dataDir();
  await startHost(original);
  await fs.copyFile(
    path.join(original, "host.json"),
    path.join(copy, "host.json"),
  );
  const { client } = connectClient(copy);
  await expect(client.request("hostStatus")).rejects.toBeInstanceOf(
    HostUnreachableError,
  );
});

it("reports a lost connection once, but not its own close", async () => {
  const root = await dataDir();
  const host = await startHost(root);
  const { client } = connectClient(root);
  const lost = vi.fn();
  client.onDisconnect(lost);
  await client.connect();
  for (const socket of internals(host).sockets) socket.destroy();
  await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
  await client.connect();
  client.close();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(lost).toHaveBeenCalledTimes(1);
});

it("does not time out a request because the computer slept", async () => {
  const root = await dataDir();
  const host = await startHost(root);
  const { client } = connectClient(root);
  await client.connect();
  vi.spyOn(internals(host), "dispatch").mockImplementation(
    async (method, params) => {
      const result = await dispatch.call(host, method, params);
      await new Promise((resolve) => setTimeout(resolve, 400));
      return result;
    },
  );
  const answer = client.request("hostStatus", {}, { timeoutMs: 500 });
  const settled = answer.then(
    () => "answered",
    (error) => String(error),
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  // Nothing in this process runs for a while, as during sleep.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3_000);
  expect(await settled).toBe("answered");
});

it("still times out a request that is never answered", async () => {
  const root = await dataDir();
  const host = await startHost(root);
  const { client } = connectClient(root);
  await client.connect();
  let release!: (value: unknown) => void;
  const never = new Promise((resolve) => {
    release = resolve;
  });
  vi.spyOn(internals(host), "dispatch").mockReturnValue(never);
  await expect(
    client.request("hostStatus", {}, { timeoutMs: 200 }),
  ).rejects.toMatchObject({ code: "REQUEST_TIMEOUT" });
  release(undefined);
});
