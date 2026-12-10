import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import {
  HOST_CLIENT_CONNECT_TIMEOUT_MS,
  HOST_CLIENT_HANDSHAKE_TIMEOUT_MS,
  HostClient,
} from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { MAX_HOST_REQUEST_BYTES } from "../src/runtime/request-frames.js";

it("bounds outstanding client requests while reserving control capacity", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-client-admission-"),
  );
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  const state = client as unknown as {
    socket: net.Socket;
    pending: Map<string, unknown>;
    sendRequest(method: string): Promise<unknown>;
    onData(chunk: string): void;
  };
  const settled: Promise<unknown>[] = [];
  try {
    await host.start();
    await client.connect();
    const write = vi.spyOn(state.socket, "write").mockReturnValue(true);
    const send = (method: string) => {
      const result = state.sendRequest(method).catch(() => undefined);
      settled.push(result);
      return result;
    };
    try {
      for (let i = 0; i < 32; i++) send("hostStatus");
      await expect(state.sendRequest("snapshot")).rejects.toThrow(
        /concurrency limit/,
      );
      for (let i = 0; i < 8; i++) send("abortRun");
      await expect(state.sendRequest("approve")).rejects.toThrow(
        /concurrency limit/,
      );
      expect(state.pending.size).toBe(40);
      expect(write).toHaveBeenCalledTimes(40);
      const firstId = state.pending.keys().next().value;
      state.onData(
        JSON.stringify({ id: firstId, ok: true, result: "done" }) + "\n",
      );
      await settled[0];
      send("hostStatus");
      expect(state.pending.size).toBe(40);
      expect(write).toHaveBeenCalledTimes(41);
      client.close();
      await Promise.all(settled);
      expect(state.pending.size).toBe(0);
    } finally {
      write.mockRestore();
    }
    await expect(client.request("hostStatus")).resolves.toMatchObject({
      status: "ready",
    });
  } finally {
    client.close();
    await Promise.all(settled);
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it.each(["close", "timeout"] as const)(
  "settles pending transport connection on %s and permits retry",
  async (mode) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-connect-pending-"),
    );
    const host = new RuntimeHost(root);
    const client = new HostClient(root);
    const stalled = new net.Socket();
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    try {
      await host.start();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const create = vi
        .spyOn(net, "createConnection")
        .mockImplementationOnce(() => {
          started();
          return stalled;
        });
      try {
        const attempt = client.connect();
        const rejection = expect(attempt).rejects.toThrow(
          mode === "close"
            ? /closed before initialization/
            : /connection timed out/,
        );
        await ready;
        if (mode === "close") client.close();
        else await vi.advanceTimersByTimeAsync(HOST_CLIENT_CONNECT_TIMEOUT_MS);
        await rejection;
        expect(stalled.destroyed).toBe(true);
        expect(stalled.listenerCount("connect")).toBe(0);
        expect(stalled.listenerCount("close")).toBe(0);
      } finally {
        create.mockRestore();
        vi.useRealTimers();
      }
      await expect(client.request("hostStatus")).resolves.toMatchObject({
        status: "ready",
      });
    } finally {
      vi.useRealTimers();
      stalled.destroy();
      client.close();
      await host.stop();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);

it("does not open a socket after close during connection preparation", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-client-close-prep-"),
  );
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  const state = client as unknown as { loadCursor(): Promise<void> };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const load = vi.spyOn(state, "loadCursor").mockImplementationOnce(() => gate);
  try {
    await host.start();
    const create = vi.spyOn(net, "createConnection");
    try {
      const connecting = client.connect();
      const rejected = expect(connecting).rejects.toThrow(
        "Runtime Host client is closed",
      );
      client.close();
      release();
      await rejected;
      expect(create).not.toHaveBeenCalled();
    } finally {
      create.mockRestore();
      load.mockRestore();
    }
    await expect(client.request("hostStatus")).resolves.toMatchObject({
      status: "ready",
    });
  } finally {
    release();
    load.mockRestore();
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("rejects oversized outgoing requests before socket writes and keeps the connection usable", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-client-request-size-"),
  );
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  try {
    await host.start();
    await client.connect();
    const state = client as unknown as {
      socket: net.Socket;
      pending: Map<string, unknown>;
    };
    const socket = state.socket;
    const write = vi.spyOn(socket, "write");
    try {
      await expect(
        client.request("hostStatus", {
          oversized: "x".repeat(MAX_HOST_REQUEST_BYTES),
        }),
      ).rejects.toThrow(/byte limit/);
      expect(write).not.toHaveBeenCalled();
      expect(state.pending.size).toBe(0);
      expect(socket.destroyed).toBe(false);
    } finally {
      write.mockRestore();
    }
    await expect(client.request("hostStatus")).resolves.toMatchObject({
      status: "ready",
    });
    expect(state.socket).toBe(socket);
  } finally {
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("isolates throwing subscribers during snapshot replay and live events", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-client-listener-"),
  );
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  const delivered: string[] = [];
  const faulty = vi.fn(() => {
    throw new Error("subscriber fixture failure");
  });
  let asyncFailures = 0;
  const asyncFaulty = vi.fn(async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    asyncFailures++;
    throw new Error("async subscriber fixture failure");
  });
  client.onEvent(faulty);
  client.onEvent(asyncFaulty);
  client.onEvent((event) => delivered.push(event.type));
  const runtime = host as unknown as {
    emit(event: { type: string; payload: Record<string, unknown> }): void;
  };
  try {
    await host.start();
    runtime.emit({ type: "fixture.replayed", payload: {} });
    await expect(client.request("hostStatus")).resolves.toMatchObject({
      status: "ready",
    });
    expect(delivered).toContain("fixture.replayed");
    runtime.emit({ type: "fixture.live", payload: {} });
    await client.request("hostStatus");
    expect(delivered).toContain("fixture.live");
    expect(
      delivered.filter((type) => type === "fixture.replayed"),
    ).toHaveLength(1);
    expect(faulty).toHaveBeenCalled();
    expect(asyncFaulty).toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(asyncFailures).toBe(asyncFaulty.mock.calls.length),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(
      (client as unknown as { pending: Map<string, unknown> }).pending.size,
    ).toBe(0);
  } finally {
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("times out an unanswered snapshot handshake and permits retry", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-client-deadline-"),
  );
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  const runtime = host as unknown as {
    dispatch(method: string, params: Record<string, unknown>): Promise<unknown>;
  };
  const original = runtime.dispatch.bind(host);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const dispatch = vi
    .spyOn(runtime, "dispatch")
    .mockImplementationOnce(async (method, params) => {
      expect(method).toBe("snapshot");
      started();
      await gate;
      return original(method, params);
    })
    .mockImplementation((method, params) => original(method, params));
  try {
    await host.start();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pending = client.request("hostStatus");
    const rejected = expect(pending).rejects.toThrow(/handshake timed out/);
    await ready;
    await vi.advanceTimersByTimeAsync(HOST_CLIENT_HANDSHAKE_TIMEOUT_MS);
    await rejected;
    const state = client as unknown as {
      socket?: net.Socket;
      pending: Map<string, unknown>;
    };
    expect(state.socket).toBeUndefined();
    expect(state.pending.size).toBe(0);
    vi.useRealTimers();
    release();
    await expect(client.request("hostStatus")).resolves.toMatchObject({
      status: "ready",
    });
  } finally {
    release();
    vi.useRealTimers();
    dispatch.mockRestore();
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("reconnects with a fresh handshake after snapshot initialization fails", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-client-handshake-error-"),
  );
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  const state = client as unknown as {
    socket?: net.Socket;
    pending: Map<string, unknown>;
    sendRequest(
      method: string,
      params?: Record<string, unknown>,
    ): Promise<unknown>;
  };
  const original = state.sendRequest.bind(client);
  let failedSocket: net.Socket | undefined;
  const send = vi
    .spyOn(state, "sendRequest")
    .mockImplementationOnce(async (method) => {
      expect(method).toBe("snapshot");
      failedSocket = state.socket;
      throw new Error("snapshot initialization fixture");
    })
    .mockImplementation((method, params) => original(method, params));
  try {
    await host.start();
    await expect(client.request("hostStatus")).rejects.toThrow(
      "snapshot initialization fixture",
    );
    expect(failedSocket?.destroyed).toBe(true);
    expect(state.socket).toBeUndefined();
    expect(state.pending.size).toBe(0);
    await expect(client.request("hostStatus")).resolves.toMatchObject({
      status: "ready",
    });
    expect(state.socket).not.toBe(failedSocket);
    expect(send.mock.calls.map(([method]) => method)).toEqual([
      "snapshot",
      "snapshot",
      "hostStatus",
    ]);
  } finally {
    send.mockRestore();
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("waits for the snapshot handshake before dispatching concurrent requests", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-client-handshake-"),
  );
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = client as unknown as {
    sendRequest(
      method: string,
      params?: Record<string, unknown>,
    ): Promise<unknown>;
  };
  const original = state.sendRequest.bind(client);
  let snapshotSent!: () => void;
  const ready = new Promise<void>((resolve) => {
    snapshotSent = resolve;
  });
  const send = vi
    .spyOn(state, "sendRequest")
    .mockImplementation(async (method, params) => {
      const result = await original(method, params);
      if (method === "snapshot") {
        snapshotSent();
        await gate;
      }
      return result;
    });
  try {
    await host.start();
    const connecting = client.connect();
    await ready;
    const request = client.request("hostStatus");
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(send.mock.calls.map(([method]) => method)).toEqual(["snapshot"]);
    release();
    await connecting;
    await expect(request).resolves.toMatchObject({ status: "ready" });
    expect(send.mock.calls.map(([method]) => method)).toEqual([
      "snapshot",
      "hostStatus",
    ]);
  } finally {
    release();
    send.mockRestore();
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("ignores stale socket callbacks after reconnecting", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-client-stale-"),
  );
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  try {
    await host.start();
    await client.connect();
    const state = client as unknown as {
      socket: net.Socket;
      buffer: string;
      pending: Map<string, unknown>;
    };
    const old = state.socket;
    client.close();
    await client.connect();
    const current = state.socket;
    expect(current).not.toBe(old);
    old.emit("data", "stale incomplete frame");
    expect(state.buffer).toBe("");
    const pending = client.request("hostStatus");
    await Promise.resolve();
    expect(state.pending.size).toBe(1);
    old.emit("close");
    expect(state.socket).toBe(current);
    expect(state.pending.size).toBe(1);
    await expect(pending).resolves.toMatchObject({ status: "ready" });
    expect(current.destroyed).toBe(false);
    expect(state.pending.size).toBe(0);
  } finally {
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("does not retain pending requests after serialization or synchronous write failures", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-client-send-"));
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  try {
    await host.start();
    await client.connect();
    const state = client as unknown as {
      pending: Map<string, unknown>;
      socket: net.Socket;
    };
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    for (const params of [
      circular,
      { value: 1n },
      {
        toJSON() {
          throw new Error("serialization fixture");
        },
      },
    ]) {
      await expect(client.request("hostStatus", params)).rejects.toThrow();
      expect(state.pending.size).toBe(0);
    }
    const write = vi.spyOn(state.socket, "write").mockImplementationOnce(() => {
      throw new Error("write fixture");
    });
    try {
      await expect(client.request("hostStatus")).rejects.toThrow(
        "write fixture",
      );
      expect(state.pending.size).toBe(0);
    } finally {
      write.mockRestore();
    }
    await expect(client.request("hostStatus")).resolves.toMatchObject({
      status: "ready",
    });
    expect(state.pending.size).toBe(0);
  } finally {
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
