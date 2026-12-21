import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import {
  connectOrLaunchHost,
  HostClient,
  type LaunchedHost,
} from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";

it("reuses a live authenticated Host without launching or losing state", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-reuse-host-"));
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  await host.start();
  try {
    const project = host.store.createProject({
      rootPath: root,
      name: "Keep running",
    });
    const launch = vi.fn();
    await connectOrLaunchHost(root, launch);
    expect(launch).not.toHaveBeenCalled();
    const snapshot = (await client.request("snapshot")) as {
      projects: Array<{ id: string }>;
    };
    expect(snapshot.projects.some((item) => item.id === project.id)).toBe(true);
  } finally {
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("lets only one of two Hosts that start at the same time win", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-two-hosts-"));
  const hosts = [new RuntimeHost(root), new RuntimeHost(root)];
  const client = new HostClient(root);
  let proceed!: () => void;
  const gate = new Promise<void>((resolve) => {
    proceed = resolve;
  });
  const unlink = fs.unlink.bind(fs);
  const spy = vi.spyOn(fs, "unlink").mockImplementationOnce(async (target) => {
    await gate;
    return unlink(target);
  });
  try {
    // The first has seen that no Host is running, then the second overtakes it.
    const slow = hosts[0]!.start();
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    const quick = hosts[1]!.start();
    await Promise.allSettled([quick]);
    proceed();
    const starts = await Promise.allSettled([slow, quick]);
    const running = starts.filter((start) => start.status === "fulfilled");
    expect(running).toHaveLength(1);
    expect(starts.find((start) => start.status === "rejected")?.reason).toEqual(
      new Error("Runtime Host already running"),
    );
    // The one that runs is also the one that clients find.
    expect(await client.request("hostStatus")).toMatchObject({
      status: "ready",
    });
  } finally {
    proceed();
    spy.mockRestore();
    client.close();
    await Promise.all(hosts.map((host) => host.stop()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("stores Host discovery credentials and Unix socket with owner-only permissions", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-host-permissions-"),
  );
  const host = new RuntimeHost(root);
  try {
    const info = await host.start();
    if (process.platform !== "win32") {
      const metadata = await fs.stat(path.join(root, "host.json"));
      expect(metadata.mode & 0o077).toBe(0);
      const socket = await fs.stat(info.endpoint);
      expect(socket.mode & 0o077).toBe(0);
    }
  } finally {
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("replaces malformed stale metadata without leaving token temp files", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-malformed-host-"),
  );
  const host = new RuntimeHost(root);
  await fs.writeFile(path.join(root, "host.json"), "not-json", { mode: 0o644 });
  try {
    const info = await host.start();
    expect(
      JSON.parse(await fs.readFile(path.join(root, "host.json"), "utf8")),
    ).toMatchObject({ token: info.token });
    const files = await fs.readdir(root);
    expect(files.filter((name) => name.endsWith(".tmp"))).toEqual([]);
  } finally {
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("launches for an invalid discovery record without trusting its PID", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-stale-host-"));
  const host = new RuntimeHost(root);
  let launched = false;
  await fs.writeFile(
    path.join(root, "host.json"),
    JSON.stringify({
      pid: process.pid,
      token: "stale",
      endpoint: "not-the-owned-endpoint",
      version: "0.1.0",
    }),
  );
  try {
    await connectOrLaunchHost(root, async () => {
      launched = true;
      await host.start();
    });
    expect(launched).toBe(true);
    expect(host.store.listProjects()).toEqual([]);
  } finally {
    if (launched) await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("says at once how a started Host ended instead of waiting for it", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-dead-start-"));
  const started = Date.now();
  try {
    await expect(
      connectOrLaunchHost(root, () => {
        const launched: LaunchedHost = {};
        setTimeout(() => {
          launched.ended = "the disk is full";
        }, 50);
        return launched;
      }),
    ).rejects.toThrow("the disk is full");
    expect(Date.now() - started).toBeLessThan(3_000);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("waits for a busy Host after the one it started gave way to it", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-busy-host-"));
  const host = new RuntimeHost(root);
  const internals = host as unknown as {
    dispatch(method: string, params: Record<string, unknown>): Promise<unknown>;
  };
  const dispatch = internals.dispatch.bind(host);
  const busy = new Promise<void>((resolve) => setTimeout(resolve, 2_000));
  vi.spyOn(internals, "dispatch").mockImplementation(async (method, params) => {
    await busy;
    return dispatch(method, params);
  });
  try {
    await host.start();
    const launch = vi.fn(() => ({ ended: "Runtime Host already running" }));
    await connectOrLaunchHost(root, launch);
    expect(launch).toHaveBeenCalledTimes(1);
  } finally {
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
