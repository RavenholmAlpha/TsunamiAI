import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import {
  HOST_AUTH_TIMEOUT_MS,
  hostSecurityWarnings,
  RuntimeHost,
} from "../src/runtime/host.js";

it("expires unauthenticated sockets without expiring authenticated clients", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-auth-deadline-"),
  );
  const host = new RuntimeHost(root);
  const sockets: net.Socket[] = [];
  try {
    await host.start();
    const info = JSON.parse(
      await fs.readFile(path.join(root, "host.json"), "utf8"),
    ) as { endpoint: string; token: string };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const connect = async () => {
      const socket = net.createConnection(info.endpoint);
      sockets.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("error", reject);
      });
      return socket;
    };
    const idle = await connect();
    const authenticated = await connect();
    authenticated.setEncoding("utf8");
    const reply = new Promise<string>((resolve) => {
      let buffer = "";
      authenticated.on("data", (chunk: string) => {
        buffer += chunk;
        if (buffer.includes("\n")) resolve(buffer);
      });
    });
    authenticated.write(
      JSON.stringify({
        id: "auth",
        token: info.token,
        method: "hostStatus",
        params: {},
      }) + "\n",
    );
    expect(JSON.parse((await reply).split("\n")[0]!).ok).toBe(true);
    const closed = new Promise<void>((resolve) =>
      idle.once("close", () => resolve()),
    );
    await vi.advanceTimersByTimeAsync(HOST_AUTH_TIMEOUT_MS);
    await closed;
    expect(idle.destroyed).toBe(true);
    expect(authenticated.destroyed).toBe(false);
  } finally {
    vi.useRealTimers();
    for (const socket of sockets) socket.destroy();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 15000);

it("withholds event broadcasts until the socket authenticates", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-event-auth-"));
  const host = new RuntimeHost(root);
  let socket: net.Socket | undefined;
  try {
    await host.start();
    const info = JSON.parse(
      await fs.readFile(path.join(root, "host.json"), "utf8"),
    ) as { endpoint: string; token: string };
    socket = net.createConnection(info.endpoint);
    const messages: Array<{
      id?: string;
      ok?: boolean;
      event?: { type: string };
    }> = [];
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        messages.push(JSON.parse(buffer.slice(0, end)));
        buffer = buffer.slice(end + 1);
      }
    });
    await new Promise<void>((resolve, reject) => {
      socket!.once("connect", resolve);
      socket!.once("error", reject);
    });
    const runtime = host as unknown as {
      emit(event: { type: string; payload: Record<string, unknown> }): void;
    };
    const barrier = async (id: string, token?: string) => {
      socket!.write(
        JSON.stringify({ id, token, method: "hostStatus", params: {} }) + "\n",
      );
      await vi.waitFor(() =>
        expect(messages.some((message) => message.id === id)).toBe(true),
      );
    };
    runtime.emit({
      type: "fixture.private-before-auth",
      payload: { secret: "private" },
    });
    await barrier("missing-token");
    expect(messages.find((message) => message.id === "missing-token")?.ok).toBe(
      false,
    );
    await barrier("wrong-token", "invalid");
    const wrongLengthMatched =
      (info.token[0] === "a" ? "b" : "a") + info.token.slice(1);
    for (const [id, token] of [
      ["same-length-wrong", wrongLengthMatched],
      ["multibyte-wrong", "\u00e9".repeat(info.token.length)],
      ["long-token", info.token + "0"],
    ]) {
      await barrier(id!, token!);
      expect(messages.find((message) => message.id === id)?.ok).toBe(false);
    }
    runtime.emit({
      type: "fixture.private-after-denial",
      payload: { secret: "private" },
    });
    await barrier("unauthenticated-barrier", "invalid");
    expect(messages.filter((message) => message.event)).toEqual([]);
    await barrier("authenticate", info.token);
    expect(messages.find((message) => message.id === "authenticate")?.ok).toBe(
      true,
    );
    runtime.emit({ type: "fixture.authenticated", payload: { visible: true } });
    await barrier("authenticated-barrier", info.token);
    expect(
      messages
        .filter((message) => message.event)
        .map((message) => message.event!.type),
    ).toEqual(["fixture.authenticated"]);
  } finally {
    socket?.destroy();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 15000);

it("reports the inherited named-pipe DACL caveat only on Windows", () => {
  expect(hostSecurityWarnings("win32")).toEqual([
    expect.stringContaining("default DACL"),
  ]);
  expect(hostSecurityWarnings("linux")).toEqual([]);
  expect(hostSecurityWarnings("darwin")).toEqual([]);
});

it("exposes transport security warnings through snapshot and Host status IPC", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-host-transport-warning-"),
  );
  const dataDir = path.join(root, "data");
  const host = new RuntimeHost(dataDir);
  const client = new HostClient(dataDir);
  try {
    await host.start();
    const snapshot = (await client.request("snapshot")) as {
      host: { securityWarnings?: string[] };
    };
    const status = (await client.request("hostStatus")) as {
      securityWarnings?: string[];
    };
    expect(snapshot.host.securityWarnings).toEqual(hostSecurityWarnings());
    expect(status.securityWarnings).toEqual(hostSecurityWarnings());
  } finally {
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
