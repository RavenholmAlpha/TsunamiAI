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
