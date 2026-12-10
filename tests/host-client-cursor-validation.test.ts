import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";

it("does not regress the cursor when an old write finishes after close", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-cursor-close-race-"),
  );
  const client = new HostClient(root);
  const state = client as unknown as {
    consumeEvent(event: unknown): void;
    cursorWrite: Promise<void>;
  };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const originalWrite = fs.writeFile.bind(fs);
  const write = vi
    .spyOn(fs, "writeFile")
    .mockImplementationOnce(async (target, data, options) => {
      started();
      await gate;
      return originalWrite(target, data, options);
    });
  const emit = (sequence: number) =>
    state.consumeEvent({
      eventId: `close-${sequence}`,
      sequence,
      timestamp: new Date().toISOString(),
      type: "fixture",
      schemaVersion: 1,
      payload: {},
    });
  try {
    emit(1);
    await ready;
    emit(2);
    client.close();
    const target = path.join(root, "host-client.cursor.json");
    expect(JSON.parse(await fs.readFile(target, "utf8"))).toEqual({
      sequence: 2,
    });
    release();
    await state.cursorWrite;
    expect(JSON.parse(await fs.readFile(target, "utf8"))).toEqual({
      sequence: 2,
    });
    expect(await fs.readdir(root)).toEqual(["host-client.cursor.json"]);
    expect(write).toHaveBeenCalledTimes(1);
  } finally {
    release();
    await state.cursorWrite;
    write.mockRestore();
    client.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("coalesces cursor bursts while a disk write is pending", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-cursor-coalesce-"),
  );
  const client = new HostClient(root);
  const state = client as unknown as {
    consumeEvent(event: unknown): void;
    cursorWrite: Promise<void>;
  };
  const received: number[] = [];
  client.onEvent((event) => received.push(event.sequence));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const originalWrite = fs.writeFile.bind(fs);
  const write = vi
    .spyOn(fs, "writeFile")
    .mockImplementationOnce(async (target, data, options) => {
      started();
      await gate;
      return originalWrite(target, data, options);
    });
  const emit = (sequence: number) =>
    state.consumeEvent({
      eventId: `burst-${sequence}`,
      sequence,
      timestamp: new Date().toISOString(),
      type: "fixture",
      schemaVersion: 1,
      payload: {},
    });
  try {
    emit(1);
    await ready;
    const worker = state.cursorWrite;
    for (let sequence = 2; sequence <= 250; sequence++) emit(sequence);
    expect(received).toHaveLength(250);
    expect(state.cursorWrite).toBe(worker);
    release();
    await worker;
    expect(write).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse(
        await fs.readFile(path.join(root, "host-client.cursor.json"), "utf8"),
      ),
    ).toEqual({ sequence: 250 });
    emit(251);
    await state.cursorWrite;
    expect(write).toHaveBeenCalledTimes(3);
  } finally {
    release();
    await state.cursorWrite;
    write.mockRestore();
    client.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it.each(["valid", "oversized", "growing"] as const)(
  "bounds cursor metadata reads (%s)",
  async (mode) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-cursor-size-"),
    );
    const file = path.join(root, "host-client.cursor.json");
    const client = new HostClient(root);
    const state = client as unknown as {
      loadCursor(): Promise<void>;
      lastSequence: number;
    };
    try {
      await fs.writeFile(
        file,
        '{"sequence":42}' + (mode === "oversized" ? " ".repeat(4096) : ""),
      );
      const originalOpen = fs.open.bind(fs);
      const handles: Awaited<ReturnType<typeof fs.open>>[] = [];
      const open = vi
        .spyOn(fs, "open")
        .mockImplementation(async (target, flags, permissions) => {
          if (mode === "growing") await fs.truncate(file, 8192);
          const handle = await originalOpen(target, flags, permissions);
          handles.push(handle);
          return handle;
        });
      try {
        await state.loadCursor();
        expect(state.lastSequence).toBe(mode === "valid" ? 42 : 0);
        expect(handles).toHaveLength(mode === "oversized" ? 0 : 1);
        for (const handle of handles) expect(handle.fd).toBe(-1);
      } finally {
        open.mockRestore();
      }
    } finally {
      client.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);

it("handles cursor write failures immediately and persists later events", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-cursor-write-failure-"),
  );
  const client = new HostClient(root);
  const state = client as unknown as {
    consumeEvent(event: unknown): void;
    cursorWrite: Promise<void>;
  };
  const seen: number[] = [];
  client.onEvent((event) => seen.push(event.sequence));
  const emit = (sequence: number) =>
    state.consumeEvent({
      eventId: `event-${sequence}`,
      sequence,
      timestamp: new Date().toISOString(),
      type: "fixture",
      schemaVersion: 1,
      payload: {},
    });
  try {
    const write = vi
      .spyOn(fs, "writeFile")
      .mockRejectedValueOnce(new Error("cursor disk failure"));
    try {
      emit(1);
      await expect(state.cursorWrite).resolves.toBeUndefined();
      expect(seen).toEqual([1]);
      expect(write).toHaveBeenCalledTimes(1);
    } finally {
      write.mockRestore();
    }
    emit(2);
    await state.cursorWrite;
    expect(seen).toEqual([1, 2]);
    expect(
      JSON.parse(
        await fs.readFile(path.join(root, "host-client.cursor.json"), "utf8"),
      ),
    ).toEqual({ sequence: 2 });
  } finally {
    client.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("only replays events from successful outstanding snapshot responses", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-replay-correlation-"),
  );
  const client = new HostClient(root);
  const state = client as unknown as {
    onData(chunk: string): void;
    lastSequence: number;
    cursorWrite: Promise<void>;
    pending: Map<
      string,
      {
        method: string;
        resolve(value: unknown): void;
        reject(error: Error): void;
      }
    >;
  };
  const received: number[] = [];
  client.onEvent((event) => received.push(event.sequence));
  try {
    const event = {
      eventId: "untrusted",
      sequence: 100,
      timestamp: new Date().toISOString(),
      type: "fixture",
      schemaVersion: 1,
      payload: {},
    };
    const deliver = (id: string, ok: boolean) =>
      state.onData(
        JSON.stringify({ id, ok, result: { events: [event] } }) + "\n",
      );
    deliver("unknown", true);
    state.pending.set("status", {
      method: "hostStatus",
      resolve: () => undefined,
      reject: () => undefined,
    });
    deliver("status", true);
    state.pending.set("failed", {
      method: "snapshot",
      resolve: () => undefined,
      reject: () => undefined,
    });
    deliver("failed", false);
    expect(state.lastSequence).toBe(0);
    expect(received).toEqual([]);
    let resolved = false;
    state.pending.set("valid", {
      method: "snapshot",
      resolve: () => {
        resolved = true;
      },
      reject: () => undefined,
    });
    deliver("valid", true);
    expect(received).toEqual([100]);
    expect(resolved).toBe(true);
    expect(state.pending.size).toBe(0);
    await state.cursorWrite;
  } finally {
    client.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it.each(["1e309", "1.5", "-1", "9007199254740992"])(
  "ignores invalid persisted cursor %s and replays events",
  async (sequence) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-cursor-invalid-"),
    );
    const host = new RuntimeHost(root);
    const client = new HostClient(root);
    const seen: string[] = [];
    client.onEvent((event) => seen.push(event.type));
    try {
      await host.start();
      await fs.writeFile(
        path.join(root, "host-client.cursor.json"),
        `{"sequence":${sequence}}`,
      );
      (
        host as unknown as {
          emit(event: { type: string; payload: Record<string, unknown> }): void;
        }
      ).emit({ type: "fixture.replay", payload: {} });
      await client.connect();
      expect(seen).toContain("fixture.replay");
    } finally {
      client.close();
      await (
        client as unknown as { cursorWrite: Promise<void> }
      ).cursorWrite.catch(() => undefined);
      await host.stop();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);

it("does not let invalid event sequences suppress a later valid event", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-event-sequence-"),
  );
  const client = new HostClient(root);
  const state = client as unknown as {
    consumeEvent(event: unknown): void;
    lastSequence: number;
    cursorWrite: Promise<void>;
  };
  const seen: number[] = [];
  client.onEvent((event) => seen.push(event.sequence));
  try {
    const event = {
      eventId: "fixture",
      type: "fixture",
      timestamp: new Date().toISOString(),
      schemaVersion: 1,
      payload: {},
    };
    for (const sequence of [
      0,
      -1,
      1.5,
      Infinity,
      NaN,
      Number.MAX_SAFE_INTEGER + 1,
    ])
      state.consumeEvent({ ...event, sequence });
    expect(state.lastSequence).toBe(0);
    state.consumeEvent({ ...event, sequence: 1 });
    expect(seen).toEqual([1]);
    expect(state.lastSequence).toBe(1);
    await state.cursorWrite;
  } finally {
    client.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
