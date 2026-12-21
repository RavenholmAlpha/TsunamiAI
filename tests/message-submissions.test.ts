import { describe, expect, it } from "vitest";
import {
  createMessageSubmission,
  readMessageSubmissions,
  removeMessageSubmission,
} from "../src/renderer/messageSubmissions.js";

const input = {
  sessionId: "session-a",
  projectId: "project-a",
  prompt: "Run one task",
  mode: "execute" as const,
  permissionMode: "ask" as const,
  providerId: "provider-a",
  providerVersion: "revision-a",
  attachmentIds: [],
  clearInput: true,
};

function storageFixture() {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
}

describe("durable submission intent", () => {
  it("reuses the accepted request ID and settings after a window reload", () => {
    const storage = storageFixture();
    const first = createMessageSubmission(storage, input);
    const restored = readMessageSubmissions(storage)[first.id];
    expect(restored).toEqual(first);
    expect(createMessageSubmission(storage, input).id).toBe(first.id);
  });

  it.each(["plan", "execute", "solve", "goal"] as const)(
    "restores an unconfirmed %s-mode submission after a window reload",
    (mode) => {
      const storage = storageFixture();
      const first = createMessageSubmission(storage, { ...input, mode });
      expect(readMessageSubmissions(storage)[first.id]).toEqual(first);
    },
  );

  it("requires confirmation before replacing an unknown submission with different settings", () => {
    const storage = storageFixture();
    const first = createMessageSubmission(storage, input);
    expect(() =>
      createMessageSubmission(storage, {
        ...input,
        permissionMode: "yolo",
        providerVersion: "revision-b",
      }),
    ).toThrow(/unconfirmed/i);
    expect(readMessageSubmissions(storage)[first.id]).toEqual(first);
  });

  it("clears only the acknowledged intent and preserves other sessions", () => {
    const storage = storageFixture();
    const first = createMessageSubmission(storage, input);
    const other = createMessageSubmission(storage, {
      ...input,
      sessionId: "session-b",
      projectId: "project-b",
    });
    removeMessageSubmission(storage, { ...first, id: "stale-id" });
    expect(readMessageSubmissions(storage)[first.id]).toEqual(first);
    removeMessageSubmission(storage, first);
    expect(readMessageSubmissions(storage)[first.id]).toBeUndefined();
    expect(readMessageSubmissions(storage)[other.id]).toEqual(other);
  });

  it("refuses an unprotected submission when its identity cannot be persisted", () => {
    expect(() =>
      createMessageSubmission(
        {
          getItem: () => null,
          setItem: () => {
            throw new Error("Storage full");
          },
        },
        input,
      ),
    ).toThrow("Storage full");
  });

  it("does not erase a concurrent intent written between the first window's read and write", () => {
    const backing = storageFixture();
    let inject = true;
    const interleaved = {
      getItem: backing.getItem,
      get length() {
        return backing.length;
      },
      key: backing.key,
      setItem: (key: string, value: string) => {
        if (inject) {
          inject = false;
          createMessageSubmission(backing, {
            ...input,
            sessionId: "session-b",
            projectId: "project-b",
          });
        }
        backing.setItem(key, value);
      },
    };
    createMessageSubmission(interleaved, input);
    expect(Object.values(readMessageSubmissions(backing))).toHaveLength(2);
  });
});
