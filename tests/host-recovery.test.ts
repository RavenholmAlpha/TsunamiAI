import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HostConnection } from "../src/desktop/host-connection.js";
import {
  hostArguments,
  launchHostProcess,
} from "../src/desktop/host-process.js";
import { endpointFor, readHostInfo } from "../src/runtime/host.js";
import { hostLog } from "../src/runtime/host-log.js";
import type { HostConnectionState, RunEvent } from "../src/shared/contracts.js";
import { parseHostRequestFailure } from "../src/shared/request-policy.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const posix = it.skipIf(process.platform === "win32");

let root: string;
let connections: HostConnection[];

beforeEach(async () => {
  // The real data directory has spaces in its path, too.
  root = await fs.mkdtemp(path.join(os.tmpdir(), "ts a b "));
  connections = [];
});
afterEach(async () => {
  for (const connection of connections) connection.close();
  const pids = (await lines("processes.log")).map(Number).filter(alive);
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already exited.
    }
  }
  // On Windows, wait for killed processes to release SQLite/log file handles before rm.
  for (const pid of pids) {
    await vi
      .waitFor(() => expect(alive(pid)).toBe(false), 10_000)
      .catch(() => {});
  }
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10 });
});

async function lines(file: string): Promise<string[]> {
  const text = await fs.readFile(path.join(root, file), "utf8").catch(() => "");
  return text.split("\n").filter(Boolean);
}
const log = () => lines("logs/runtime.log");

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A real Host process, started the way the app does it. */
function launchHost(dataDir = root, ...more: string[]) {
  return launchHostProcess(
    process.execPath,
    [
      "--import",
      "tsx",
      path.resolve("tests/host-recovery.fixture.ts"),
      ...hostArguments(dataDir),
      ...more,
    ],
    { detached: false, log: hostLog(dataDir, "app") },
  );
}

/** The app's side: a connection that starts real Host processes. */
function open(dataDir = root) {
  const note = hostLog(dataDir, "app");
  const launch = vi.fn(() => launchHost(dataDir));
  const connection = new HostConnection(dataDir, launch, note);
  connections.push(connection);
  const events: RunEvent[] = [];
  const states: HostConnectionState[] = [];
  connection.onEvent((event) => events.push(event));
  connection.onState((state) => states.push(state));
  return { connection, launch, events, states };
}

async function hostPid(connection: HostConnection): Promise<number> {
  const status = (await connection.request("hostStatus")) as { pid: number };
  return status.pid;
}

/** It answers a little before it has finished starting. */
async function startedPid(connection: HostConnection): Promise<number> {
  const pid = await hostPid(connection);
  await vi.waitFor(async () =>
    expect((await log()).join("\n")).toContain(`[host ${pid}] started`),
  );
  return pid;
}

async function end(pid: number, signal: NodeJS.Signals): Promise<void> {
  process.kill(pid, signal);
  await vi.waitFor(() => expect(alive(pid)).toBe(false), 10_000);
}

const state = (connection: HostConnection, expected: string) =>
  vi.waitFor(() => expect(connection.state.state).toBe(expected), 30_000);

it.each(
  process.platform === "win32"
    ? (["SIGKILL"] as const)
    : (["SIGKILL", "SIGTERM"] as const),
)(
  "starts one Host for everything that was asked while it was gone (%s)",
  async (signal) => {
    const { connection, launch } = open();
    await connection.connect();
    const before = await startedPid(connection);
    await end(before, signal);
    // On Windows named pipes, wait for libuv to deliver socket close before asking "while gone".
    await state(connection, "connecting");
    if (process.platform !== "win32") {
      // A crash leaves the Unix socket behind, an orderly stop removes it.
      const socket = await fs.stat(endpointFor(root)).then(
        () => "left behind",
        () => "removed",
      );
      expect(socket).toBe(signal === "SIGKILL" ? "left behind" : "removed");
    }

    const names = Array.from({ length: 50 }, (_, index) => `project ${index}`);
    const answers = await Promise.all(
      names.map((name) =>
        connection.request("createProject", { rootPath: root, name }),
      ),
    );
    expect(answers).toHaveLength(50);
    expect((await lines("executed.log")).sort()).toEqual([...names].sort());
    expect(launch).toHaveBeenCalledTimes(2);
    expect(await hostPid(connection)).not.toBe(before);
  },
);

it("never repeats a request that the old Host may have received", async () => {
  const { connection } = open();
  await connection.connect();
  const pid = await hostPid(connection);
  const request = connection.request(
    "createProject",
    { rootPath: root, name: "slow" },
    { operationId: "operation-1" },
  );
  const outcome = request.then(
    () => "done",
    (error) => error,
  );
  await vi.waitFor(async () =>
    expect(await lines("executed.log")).toEqual(["slow"]),
  );
  await end(pid, "SIGKILL");
  expect(await outcome).toMatchObject({
    code: "REQUEST_DISCONNECTED",
    outcome: "unknown",
    operationId: "operation-1",
  });
  expect(
    await connection.request("getOperation", { operationId: "operation-1" }),
  ).toMatchObject({ outcome: "unknown" });
  expect(await lines("executed.log")).toEqual(["slow"]);
});

it("continues the event stream by itself, without gaps or repetitions", async () => {
  const { connection, events, states } = open();
  await connection.connect();
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    await connection.request("createProject", { rootPath: root, name: signal });
    const pid = await hostPid(connection);
    await end(pid, signal);
    // Nothing is requested here; the events come all the same.
    await vi.waitFor(() => {
      const last = events.at(-1)!;
      expect(last.type).toBe("host.ready");
      expect(last.payload.pid).not.toBe(pid);
    }, 20_000);
    await state(connection, "connected");
  }
  const { snapshotSequence } = (await connection.request("snapshot")) as {
    snapshotSequence: number;
  };
  expect(events.map((event) => event.sequence)).toEqual(
    Array.from(
      { length: snapshotSequence - events[0]!.sequence + 1 },
      (_, index) => events[0]!.sequence + index,
    ),
  );
  expect(states.map((item) => item.state)).toEqual([
    "connected",
    "connecting",
    "connected",
    "connecting",
    "connected",
  ]);
});

it("is not held up by files of a dead Host", async () => {
  // The process ID now belongs to another program, here this test.
  await fs.writeFile(
    path.join(root, "host.json"),
    JSON.stringify({
      endpoint: endpointFor(root),
      token: "old",
      pid: process.pid,
      version: "0.1.0",
    }),
  );
  if (process.platform !== "win32") await fs.writeFile(endpointFor(root), "");
  await fs.writeFile(path.join(root, "host.lock"), "damaged".repeat(200));
  const { connection, launch } = open();
  expect(await hostPid(connection)).not.toBe(process.pid);
  expect(launch).toHaveBeenCalledTimes(1);
});

it("names the file if the data directory cannot be locked", async () => {
  await fs.mkdir(path.join(root, "host.lock"));
  const host = await launchHost();
  await vi.waitFor(
    () => expect(host.ended).toContain(path.join(root, "host.lock")),
    20_000,
  );
});

it("starts a Host of its own for a copy of the data directory", async () => {
  await leftBehind();
  const copy = path.join(root, "copy");
  await fs.mkdir(copy);
  for (const file of ["host.json", "host.lock"])
    await fs.copyFile(path.join(root, file), path.join(copy, file));
  const host = await launchHost(copy);
  try {
    await vi.waitFor(async () => {
      expect(host.ended).toBeUndefined();
      expect(await readHostInfo(copy)).toMatchObject({ pid: host.pid });
    }, 20_000);
  } finally {
    if (alive(host.pid!)) await end(host.pid!, "SIGKILL");
  }
});

it("uses a Host that is still there when only the connection broke", async () => {
  const { connection, launch, states } = open();
  await connection.connect();
  const pid = await hostPid(connection);
  const client = connection as unknown as { client: { socket: net.Socket } };
  client.client.socket.destroy();
  await state(connection, "connecting");
  expect(await hostPid(connection)).toBe(pid);
  expect(launch).toHaveBeenCalledTimes(1);
  expect(states.at(-1)).toEqual({ state: "connected" });
});

it("gives up after a few failed starts, says why, and starts again when asked", async () => {
  await fs.writeFile(path.join(root, "refuse-start"), "the disk is full");
  const { connection, launch, states } = open();
  const requests = await Promise.allSettled([
    connection.request("hostStatus"),
    connection.request("createProject", { rootPath: root, name: "one" }),
  ]);
  for (const request of requests) {
    if (request.status !== "rejected") throw new Error("expected a failure");
    // This is how the window reads it after it has passed through Electron.
    expect(parseHostRequestFailure(String(request.reason))).toMatchObject({
      code: "HOST_UNAVAILABLE",
      outcome: "not_started",
    });
    expect(request.reason.message).toContain("the disk is full");
  }
  expect(connection.state).toEqual({
    state: "failed",
    reason: "the disk is full",
  });
  const starts = launch.mock.calls.length;
  expect(starts).toBeGreaterThan(1);
  expect(starts).toBeLessThanOrEqual(5);

  // Further requests fail at once and do not start it again and again.
  const begun = Date.now();
  await Promise.allSettled(
    Array.from({ length: 20 }, () => connection.request("snapshot")),
  );
  expect(Date.now() - begun).toBeLessThan(2_000);
  expect(launch).toHaveBeenCalledTimes(starts);
  expect(states).toEqual([{ state: "failed", reason: "the disk is full" }]);

  await fs.unlink(path.join(root, "refuse-start"));
  await connection.retry();
  expect(connection.state).toEqual({ state: "connected" });
  expect(await connection.request("hostStatus")).toMatchObject({
    status: "ready",
  });
  expect(await lines("executed.log")).toEqual([]);
});

it("notices a Host that came back after it had given up", async () => {
  await fs.writeFile(path.join(root, "refuse-start"), "not yet");
  const first = open();
  await expect(first.connection.connect()).rejects.toThrow("not yet");
  await fs.unlink(path.join(root, "refuse-start"));
  const second = open();
  await second.connection.connect();
  const starts = first.launch.mock.calls.length;
  const answers = await Promise.all(
    Array.from({ length: 10 }, () => hostPid(first.connection)),
  );
  expect(new Set(answers)).toEqual(new Set([await hostPid(second.connection)]));
  await vi.waitFor(async () =>
    expect(
      (await log()).filter((line) => line.includes("] connected to ")),
    ).toHaveLength(2),
  );
  expect(first.connection.state).toEqual({ state: "connected" });
  expect(first.launch).toHaveBeenCalledTimes(starts);
});

it("says so when a Host is running but turns the app away", async () => {
  const server = net.createServer((socket) => {
    socket.on("data", () => socket.destroy());
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) =>
    server.listen(endpointFor(root), resolve),
  );
  try {
    await fs.writeFile(
      path.join(root, "host.json"),
      JSON.stringify({
        endpoint: endpointFor(root),
        token: "token",
        pid: 4242,
        version: "0.1.0",
      }),
    );
    const { connection, launch } = open();
    await expect(connection.connect()).rejects.toThrow();
    expect(connection.state.reason).toBe(
      "the Host is running but does not answer (Runtime Host closed the connection)",
    );
    expect(launch).not.toHaveBeenCalled();
  } finally {
    server.close();
  }
});

it("does not restart a Host forever that crashes again and again", async () => {
  const { connection, launch } = open();
  connection.onState(async (current) => {
    if (current.state !== "connected") return;
    const info = await readHostInfo(root);
    process.kill(info!.pid, "SIGKILL");
  });
  await connection.connect();
  await state(connection, "failed");
  expect(connection.state.reason).toBe(
    process.platform === "win32"
      ? "it ended again soon after every start (ended with code 1)"
      : "it ended again soon after every start (ended by SIGKILL)",
  );
  expect(launch.mock.calls.length).toBeLessThanOrEqual(5);
  await sleep(1_000);
  expect(connection.state.state).toBe("failed");
});

it("ends up with one Host when two apps start it at the same time", async () => {
  const apps = [open(), open()];
  const pids = await Promise.all(
    apps.map(async ({ connection }) => {
      await connection.connect();
      return hostPid(connection);
    }),
  );
  expect(pids[0]).toBe(pids[1]);
  await vi.waitFor(async () => {
    const started = (await lines("processes.log")).map(Number);
    expect(started.filter(alive)).toEqual([pids[0]]);
  }, 10_000);
  // Both lose it at the same moment, too.
  await end(pids[0]!, "SIGKILL");
  const next = await Promise.all(
    apps.map(({ connection }) => hostPid(connection)),
  );
  expect(next[0]).toBe(next[1]);
  expect(next[0]).not.toBe(pids[0]);
});

posix(
  "waits for a Host that stands still instead of starting a second one",
  async () => {
    const { connection, launch } = open();
    await connection.connect();
    const pid = await hostPid(connection);
    process.kill(pid, "SIGSTOP");
    const answer = connection.request("hostStatus");
    await sleep(3_000);
    process.kill(pid, "SIGCONT");
    expect(await answer).toMatchObject({ pid });
    expect(launch).toHaveBeenCalledTimes(1);
  },
);

/** A Host that an earlier session of the app has left at work. */
async function leftBehind(): Promise<number> {
  const { connection } = open();
  await connection.connect();
  const pid = await startedPid(connection);
  connection.close();
  return pid;
}

const running = async () =>
  (await lines("processes.log")).map(Number).filter(alive);

posix(
  "waits for a Host that is still stopping and then starts the next one",
  async () => {
    const pid = await leftBehind();
    await fs.writeFile(path.join(root, "slow-finish"), "");
    process.kill(pid, "SIGTERM");
    await vi.waitFor(
      async () =>
        expect((await log()).join("\n")).toContain(
          `[host ${pid}] stopping: SIGTERM`,
        ),
      10_000,
    );
    // It turns everybody away at once, which is not the same as a Host that hangs.
    const { connection, states } = open();
    expect(
      await connection.request("createProject", {
        rootPath: root,
        name: "asked",
      }),
    ).toMatchObject({ name: "asked" });
    expect(states).toEqual([{ state: "connected" }]);
    expect((await log()).join("\n")).toContain(`[host ${pid}] stopped`);
    expect(await running()).toEqual([await hostPid(connection)]);
  },
);

posix(
  "lets no second Host start while the first is alive, whatever the socket and host.json say",
  async () => {
    const pid = await leftBehind();
    process.kill(pid, "SIGSTOP");
    // Nothing is left that a second Host could ask.
    await fs.rm(path.join(root, "host.json"));
    await fs.rm(endpointFor(root));
    const second = await launchHost();
    await vi.waitFor(
      () => expect(second.ended).toBe("Runtime Host already running"),
      20_000,
    );
    expect(await running()).toEqual([pid]);
  },
);

posix(
  "keeps one connection to a Host that hangs instead of filling its queue",
  async () => {
    const pid = await leftBehind();
    process.kill(pid, "SIGSTOP");
    const taken = (await lines("accepted.log")).length;
    const { connection, launch } = open();
    void connection.connect().catch(() => undefined);
    const attempts = async () =>
      (await log()).filter((line) =>
        line.includes("no connection to the Host"),
      );
    await vi.waitFor(
      async () => expect((await attempts()).length).toBeGreaterThanOrEqual(3),
      { timeout: 50_000, interval: 500 },
    );
    process.kill(pid, "SIGCONT");
    expect(await hostPid(connection)).toBe(pid);
    // The one that waited in the queue, and the one that is used now.
    expect((await lines("accepted.log")).length - taken).toBe(2);
    expect(launch).not.toHaveBeenCalled();
  },
  90_000,
);

it.runIf(process.platform === "darwin")(
  "takes a Host for alive that refuses connections because its queue is full",
  async () => {
    const pid = await leftBehind();
    process.kill(pid, "SIGSTOP");
    const queued: net.Socket[] = [];
    for (;;) {
      const socket = net.createConnection(endpointFor(root));
      const refused = await new Promise<boolean>((resolve) => {
        socket.once("connect", () => resolve(false));
        socket.once("error", () => resolve(true));
      });
      if (refused) break;
      queued.push(socket);
    }
    const { connection, launch } = open();
    void connection.connect().catch(() => undefined);
    await vi.waitFor(
      async () => expect((await log()).join("\n")).toContain("ECONNREFUSED"),
      10_000,
    );
    await sleep(3_000);
    expect(launch).not.toHaveBeenCalled();
    for (const socket of queued) socket.destroy();
    process.kill(pid, "SIGCONT");
    expect(await hostPid(connection)).toBe(pid);
    expect(launch).not.toHaveBeenCalled();
    expect(await running()).toEqual([pid]);
  },
);

posix.each(["hung", "healthy"])(
  "starts no Host beside a %s one whose host.json is damaged, and offers to end it",
  async (kind) => {
    const pid = await leftBehind();
    if (kind === "hung") process.kill(pid, "SIGSTOP");
    await fs.writeFile(path.join(root, "host.json"), '{"endpoint":"');
    const { connection, launch, states } = open();
    const asked = connection.request("createProject", {
      rootPath: root,
      name: "asked",
    });
    await state(connection, "unresponsive");
    expect(connection.state.pid).toBe(pid);
    // By now the queue of a Host that hangs would be full, if it were asked all the time.
    expect(launch).not.toHaveBeenCalled();
    expect(states.map((each) => each.state)).toEqual(["unresponsive"]);

    expect(await connection.restartHost()).toBe(true);
    expect(alive(pid)).toBe(false);
    expect(await asked).toMatchObject({ name: "asked" });
    expect(await running()).toEqual([await hostPid(connection)]);
    expect(launch).toHaveBeenCalledTimes(1);
  },
  120_000,
);

posix(
  "finds its Host under every name of the data directory",
  async () => {
    await fs.symlink(root, path.join(root, "link"), "junction");
    // The first start makes the folder. The socket is elsewhere, because its
    // address is limited to about 100 bytes, and has the folder's name in a hash.
    const deep = "a folder far down in others ".repeat(3).trim();
    const first = path.join(root, "link", "Théorie 论文", deep);
    const before = open(first);
    const pid = await hostPid(before.connection);
    before.connection.close();
    const real = await fs.realpath(first);
    const names = [
      first,
      real,
      `${real}${path.sep}`,
      real.normalize("NFD"),
      real.toUpperCase(),
    ].filter((name) => existsSync(name));
    try {
      for (const name of names) {
        const { connection, launch } = open(name);
        expect(await hostPid(connection)).toBe(pid);
        expect(launch).not.toHaveBeenCalled();
        connection.close();
      }

      // When it hangs and host.json is lost, its command line still tells.
      process.kill(pid, "SIGSTOP");
      await fs.rm(path.join(first, "host.json"));
      const apps = names.map((name) => open(name));
      for (const { connection } of apps)
        void connection.connect().catch(() => undefined);
      for (const { connection, launch } of apps) {
        await state(connection, "unresponsive");
        expect(connection.state.pid).toBe(pid);
        expect(launch).not.toHaveBeenCalled();
      }
    } finally {
      process.kill(pid, "SIGKILL");
    }
  },
  120_000,
);

it("finds a Host from before an update, which does not name its data directory", async () => {
  const pid = await leftBehind();
  const { endpoint, token, version } = (await readHostInfo(root))!;
  await fs.writeFile(
    path.join(root, "host.json"),
    JSON.stringify({ endpoint, token, pid, version }),
  );
  // On macOS the first name leads over a link.
  for (const name of [root, await fs.realpath(root)]) {
    const { connection, launch } = open(name);
    expect(await hostPid(connection)).toBe(pid);
    expect(launch).not.toHaveBeenCalled();
    connection.close();
  }
});

it("says that a Host is running when it can neither reach nor identify it", async () => {
  // As on Windows, where the command line of a process cannot be read.
  const { pid } = await launchHost(root, "disguised");
  await vi.waitFor(
    async () =>
      expect((await log()).join("\n")).toContain(`[host ${pid}] started`),
    10_000,
  );
  await fs.writeFile(path.join(root, "host.json"), '{"endpoint":"');
  const { connection, launch, states } = open();
  void connection.connect().catch(() => undefined);
  await state(connection, "unresponsive");
  expect(connection.state.pid).toBeUndefined();
  expect(states.map((each) => each.state)).toEqual(["unresponsive"]);
  // Those it started to find out have given way.
  expect(launch).toHaveBeenCalled();
  expect(await running()).toEqual([pid]);
  expect(await connection.restartHost()).toBe(false);
  expect(await running()).toEqual([pid]);
});

it("lets a caller cancel while it waits, and then sends nothing", async () => {
  await fs.writeFile(path.join(root, "refuse-start"), "not yet");
  const { connection } = open();
  const controller = new AbortController();
  const request = connection.request(
    "createProject",
    { rootPath: root, name: "cancelled" },
    { signal: controller.signal },
  );
  setTimeout(() => controller.abort(), 50);
  await expect(request).rejects.toMatchObject({
    code: "REQUEST_CANCELLED",
    outcome: "not_started",
  });
  await fs.unlink(path.join(root, "refuse-start"));
  await connection.connect();
  await connection.request("hostStatus");
  expect(await lines("executed.log")).toEqual([]);
});

it("does not start a Host again after the app closed the connection", async () => {
  const { connection, launch } = open();
  await connection.connect();
  const pid = await hostPid(connection);
  connection.close();
  await sleep(200);
  expect(alive(pid)).toBe(true);
  await expect(connection.request("hostStatus")).rejects.toMatchObject({
    code: "HOST_UNAVAILABLE",
    outcome: "not_started",
  });
  await end(pid, "SIGKILL");
  await sleep(1_000);
  expect(launch).toHaveBeenCalledTimes(1);
});

it("stops the Host for good when the user asks for it", async () => {
  const { connection, launch } = open();
  await connection.connect();
  const pid = await startedPid(connection);
  await connection.stopHost();
  expect(alive(pid)).toBe(false);
  expect((await log()).join("\n")).toContain(`[host ${pid}] stopped`);
  await sleep(1_000);
  expect(launch).toHaveBeenCalledTimes(1);
});

it("gives a Host that is still writing the time it needs to stop", async () => {
  const { connection } = open();
  await fs.writeFile(path.join(root, "slow-stop"), "");
  await connection.connect();
  const pid = await startedPid(connection);
  await connection.stopHost();
  expect((await log()).join("\n")).toContain(`[host ${pid}] stopped`);
}, 40_000);

it("replaces a Host from before an update when the user agrees", async () => {
  const { connection, launch } = open();
  await fs.writeFile(path.join(root, "build"), "older");
  await connection.connect();
  const old = await startedPid(connection);
  expect(connection.hostBuild).toBe("older");
  await fs.writeFile(path.join(root, "build"), "newer");
  await connection.restartHost();
  expect(alive(old)).toBe(false);
  expect(await startedPid(connection)).not.toBe(old);
  expect(connection.hostBuild).toBe("newer");
  expect(launch).toHaveBeenCalledTimes(2);
});

it("stops a Host that is still starting, too", async () => {
  const { connection, launch } = open();
  const connecting = connection.connect().catch((error) => error);
  await vi.waitFor(() => expect(launch).toHaveBeenCalled(), 10_000);
  const { pid } = await launch.mock.results[0]!.value;
  await connection.stopHost();
  expect(alive(pid)).toBe(false);
  expect(await connecting).toBeInstanceOf(Error);
  expect(launch).toHaveBeenCalledTimes(1);
});

it("starts no Host any more from the moment when the user asks to stop it", async () => {
  // Before a start the app looks for a Host that is alive, which takes a while.
  const late = await Promise.all(
    Array.from({ length: 20 }, async (_, index) => {
      const launch = vi.fn(async () => ({ ended: "not started in this test" }));
      const dataDir = path.join(root, String(index));
      const connection = new HostConnection(dataDir, launch, () => undefined);
      connections.push(connection);
      void connection.connect().catch(() => undefined);
      await sleep(250 + index * 20);
      const started = launch.mock.calls.length;
      await connection.stopHost();
      await sleep(1_000);
      return launch.mock.calls.length - started;
    }),
  );
  expect(Math.max(...late)).toBe(0);
});

posix(
  "ends a Host that does not react when the user asks to stop it",
  async () => {
    const { connection } = open();
    await connection.connect();
    const pid = await startedPid(connection);
    process.kill(pid, "SIGSTOP");
    await connection.stopHost();
    expect(alive(pid)).toBe(false);
    expect((await log()).at(-1)).toContain(`Host process ${pid}`);
  },
);

posix(
  "ends a Host that hung before the app was opened, and starts a new one",
  async () => {
    const before = open();
    await before.connection.connect();
    const pid = await startedPid(before.connection);
    before.connection.close();
    process.kill(pid, "SIGSTOP");

    const { connection, launch, states } = open();
    // What the user asked for in the meantime is done by the new Host.
    const asked = connection.request("createProject", {
      rootPath: root,
      name: "asked",
    });
    await state(connection, "unresponsive");
    expect(connection.state.pid).toBe(pid);
    expect(launch).not.toHaveBeenCalled();
    expect(await connection.restartHost()).toBe(true);
    expect(alive(pid)).toBe(false);
    expect(await asked).toMatchObject({ name: "asked" });
    expect(await hostPid(connection)).not.toBe(pid);
    expect(launch).toHaveBeenCalledTimes(1);
    const shown = states.map((each) => each.state);
    expect(shown.filter((each, index) => each !== shown[index - 1])).toEqual([
      "unresponsive",
      "connecting",
      "connected",
    ]);

    // The same when the user wants to quit and leave nothing behind.
    const next = await startedPid(connection);
    connection.close();
    process.kill(next, "SIGSTOP");
    const last = open();
    const connecting = last.connection.connect().catch((error) => error);
    await sleep(1_000);
    await last.connection.stopHost();
    expect(alive(next)).toBe(false);
    expect(await connecting).toBeInstanceOf(Error);
    expect(last.launch).not.toHaveBeenCalled();
  },
  120_000,
);

posix(
  "keeps saying that a Host hangs while it starts, until the user ends it",
  async () => {
    await fs.writeFile(path.join(root, "hang-start"), "");
    const first = open();
    void first.connection.connect().catch(() => undefined);
    await state(first.connection, "unresponsive");
    const [pid] = (await lines("hanging.log")).map(Number);
    expect(first.connection.state.pid).toBe(pid);
    // The next attempts change nothing: the message stays, with its button.
    await sleep(8_000);
    expect(first.states.map((each) => each.state)).toEqual(["unresponsive"]);
    expect(first.launch).toHaveBeenCalledTimes(1);

    // The app is closed and opened again. It did not start this Host, and there is no host.json.
    first.connection.close();
    await fs.rm(path.join(root, "hang-start"));
    const { connection, launch, states } = open();
    void connection.connect().catch(() => undefined);
    await state(connection, "unresponsive");
    expect(connection.state.pid).toBe(pid);
    expect(launch).not.toHaveBeenCalled();
    expect(await connection.restartHost()).toBe(true);
    expect(alive(pid!)).toBe(false);
    expect(await running()).toEqual([await hostPid(connection)]);
    const shown = states.map((each) => each.state);
    expect(shown.filter((each, index) => each !== shown[index - 1])).toEqual([
      "unresponsive",
      "connecting",
      "connected",
    ]);
  },
  150_000,
);

it("never ends another program that got the process number of the Host", async () => {
  const other = path.join(root, "other");
  await fs.mkdir(other);
  // Two of them look like a Host: that of another folder, and one whose
  // folder depends on where it was started.
  const programs = [
    [],
    hostArguments(other),
    hostArguments(path.relative("", root)),
  ].map((more) =>
    spawn(
      process.execPath,
      ["-e", "setTimeout(() => {}, 60_000)", "--", ...more],
      { cwd: other, stdio: "ignore" },
    ),
  );
  const server = net.createServer(() => undefined);
  await new Promise<void>((resolve) =>
    server.listen(endpointFor(root), resolve),
  );
  try {
    for (const { pid } of programs) {
      await fs.writeFile(
        path.join(root, "host.json"),
        JSON.stringify({
          endpoint: endpointFor(root),
          token: "token",
          pid,
          version: "0.1.0",
        }),
      );
      const { connection } = open();
      expect(await connection.restartHost()).toBe(false);
      await connection.stopHost();
      expect(alive(pid!)).toBe(true);
      await vi.waitFor(async () =>
        expect((await log()).at(-1)).toContain(
          "no process is the Host for certain",
        ),
      );
    }
  } finally {
    for (const program of programs) program.kill("SIGKILL");
    server.close();
  }
});

it("ends the Host and no other program when host.json names that one", async () => {
  const pid = await leftBehind();
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"]);
  try {
    const file = path.join(root, "host.json");
    const info = JSON.parse(await fs.readFile(file, "utf8"));
    await fs.writeFile(file, JSON.stringify({ ...info, pid: other.pid }));
    const { connection } = open();
    // The Host answers as ever, so nothing looks wrong.
    expect(await hostPid(connection)).toBe(pid);
    await connection.stopHost();
    expect(alive(pid)).toBe(false);
    expect(other.exitCode ?? other.signalCode).toBeNull();
    const text = (await log()).join("\n");
    expect(text).toContain(`[host ${pid}] stopped`);
    expect(text).not.toContain(`Host process ${other.pid}`);
  } finally {
    other.kill("SIGKILL");
  }
});

posix(
  "says that a connected Host does not answer, until it answers again",
  async () => {
    const { connection, launch, states } = open();
    await connection.connect();
    const pid = await startedPid(connection);
    states.length = 0;
    // A busy Host stands still for a few seconds now and then.
    process.kill(pid, "SIGSTOP");
    await sleep(12_000);
    process.kill(pid, "SIGCONT");
    await hostPid(connection);
    expect(states).toEqual([]);

    process.kill(pid, "SIGSTOP");
    await state(connection, "unresponsive");
    expect(connection.state.pid).toBe(pid);
    process.kill(pid, "SIGCONT");
    await state(connection, "connected");
    expect(states).toHaveLength(2);
    expect(launch).toHaveBeenCalledTimes(1);
  },
  90_000,
);

posix("notes why the Host started and ended", async () => {
  const { connection } = open();
  await connection.connect();
  const first = await startedPid(connection);
  await end(first, "SIGTERM");
  const second = await startedPid(connection);
  await end(second, "SIGKILL");
  const third = await startedPid(connection);
  const text = (await log()).join("\n");
  expect(text).toMatch(new RegExp(`\\[host ${first}\\] started`));
  expect(text).toMatch(new RegExp(`\\[host ${first}\\] stopping: SIGTERM`));
  expect(text).toMatch(new RegExp(`\\[host ${first}\\] stopped`));
  expect(text).toMatch(
    new RegExp(
      `\\[app ${process.pid}\\] Host process ${second}: ended by SIGKILL`,
    ),
  );
  expect(text).toMatch(
    new RegExp(`\\[host ${third}\\] started.*process ${second}.*not stop`),
  );
  const info = await readHostInfo(root);
  expect(text).not.toContain(info!.token);
});
