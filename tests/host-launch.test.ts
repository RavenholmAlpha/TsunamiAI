import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { connectOrLaunchHost, HostClient } from "../src/desktop/host-client.js";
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
