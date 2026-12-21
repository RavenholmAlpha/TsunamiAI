import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import {
  MAX_DURABLE_EVENT_PAYLOAD_BYTES,
  RuntimeStore,
} from "../src/runtime/store.js";

it("replaces non-object toJSON results while preserving event identity", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-event-shape-"));
  const store = new RuntimeStore(root);
  try {
    for (const converted of [null, [], [1], "text", 123, true]) {
      let calls = 0;
      const event = store.emit({
        type: "fixture.shape",
        runId: "shape-run",
        payload: {
          toJSON() {
            calls++;
            return converted;
          },
        },
      });
      expect(calls).toBe(1);
      expect(event.type).toBe("fixture.shape");
      expect(event.runId).toBe("shape-run");
      expect(event.payload).toMatchObject({ truncated: true });
      expect(Array.isArray(event.payload)).toBe(false);
      expect(
        store.listEvents().find((item) => item.eventId === event.eventId),
      ).toEqual(event);
    }
    const valid = store.emit({
      type: "fixture.valid-shape",
      payload: { toJSON: () => ({ nested: null, list: [1] }) },
    });
    expect(valid.payload).toEqual({ nested: null, list: [1] });
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("persists exactly the validated payload without invoking serializers twice", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-event-once-"));
  const store = new RuntimeStore(root);
  try {
    let reads = 0;
    const payload = {
      get value() {
        reads++;
        if (reads > 1) throw new Error("payload read twice");
        return "validated";
      },
    };
    const event = store.emit({ type: "fixture.getter", payload });
    expect(reads).toBe(1);
    expect(event.payload).toEqual({ value: "validated" });
    expect(
      store.listEvents().find((item) => item.eventId === event.eventId),
    ).toEqual(event);
    let conversions = 0;
    const second = store.emit({
      type: "fixture.toJSON",
      payload: {
        toJSON() {
          conversions++;
          return conversions === 1
            ? { value: "bounded" }
            : { value: "x".repeat(MAX_DURABLE_EVENT_PAYLOAD_BYTES + 1) };
        },
      },
    });
    expect(conversions).toBe(1);
    expect(second.payload).toEqual({ value: "bounded" });
    expect(
      store.listEvents().find((item) => item.eventId === second.eventId),
    ).toEqual(second);
    const original = { nested: { value: "before" } };
    const detached = store.emit({
      type: "fixture.detached",
      payload: original,
    });
    original.nested.value = "after";
    expect(detached.payload).toEqual({ nested: { value: "before" } });
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("bounds durable event payloads before persistence and preserves event identity", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-event-cap-"));
  const store = new RuntimeStore(root);
  try {
    const event = store.emit({
      type: "tool.succeeded",
      runId: "run-large",
      payload: { result: "x".repeat(MAX_DURABLE_EVENT_PAYLOAD_BYTES + 1) },
    });
    expect(event.type).toBe("tool.succeeded");
    expect(event.runId).toBe("run-large");
    expect(event.payload).toMatchObject({ truncated: true });
    const persisted = store
      .listEvents()
      .find((item) => item.eventId === event.eventId);
    expect(persisted).toEqual(event);
    expect(Buffer.byteLength(JSON.stringify(persisted?.payload))).toBeLessThan(
      256,
    );

    const invalid = store.emit({
      type: "tool.failed",
      payload: { result: 1n },
    });
    expect(invalid.payload).toMatchObject({ truncated: true });
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("keeps what a too large event is about and loses only its long texts", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-event-keep-"));
  const store = new RuntimeStore(root);
  try {
    const project = store.createProject({ rootPath: root });
    const session = store.createSession(project.id, "large");
    const run = store.createRun(session.id);
    const about = { toolCallId: "call_1", tool: "read", isError: false };
    const long = "字".repeat(MAX_DURABLE_EVENT_PAYLOAD_BYTES / 2);
    const event = store.emit({
      type: "engine.tool_execution_end",
      sessionId: session.id,
      runId: run.id,
      payload: {
        ...about,
        result: { content: [{ type: "text", text: long }], details: { n: 1 } },
      },
    });
    expect(event.payload).toMatchObject({
      ...about,
      truncated: true,
      result: {
        content: [{ text: `[${long.length} characters omitted]` }],
        details: { n: 1 },
      },
    });
    store.saveTrustedToolExecution({
      runId: run.id,
      sessionId: session.id,
      toolCallId: "call_1",
      tool: "read",
      args: {},
      command: "",
      startedAt: event.timestamp,
      endedAt: event.timestamp,
      outputRef: event.eventId,
      exitCode: null,
      isError: false,
      versionStatus: "unverified",
    });
    expect(store.getTrustedToolExecution(event.eventId)).toBeDefined();

    const many = store.emit({
      type: "tool.succeeded",
      payload: { ...about, rows: Array(1_500_000).fill("x") },
    });
    expect(many.payload).toMatchObject({ ...about, truncated: true });
    expect(many.payload.rows).toBeUndefined();
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
