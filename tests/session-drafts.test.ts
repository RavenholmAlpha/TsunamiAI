import { describe, expect, it } from "vitest";
import {
  readSessionDrafts,
  updateSessionDraft,
  writeSessionDraftPatch,
  writeSessionDrafts,
} from "../src/renderer/sessionDrafts.js";

function memoryStorage() {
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

describe("session drafts", () => {
  it("keeps each session's unsent prompt independent", () => {
    const a = updateSessionDraft({}, "session-a", { text: "Only change A" });
    const b = updateSessionDraft(a, "session-b", { text: "Only change B" });
    expect(b["session-a"]?.text).toBe("Only change A");
    expect(b["session-b"]?.text).toBe("Only change B");
    expect(a["session-b"]).toBeUndefined();
  });

  it("restores text and attachment IDs after reload without persisting blob URLs", () => {
    const storage = memoryStorage();
    const drafts = updateSessionDraft({}, "session-a", {
      text: "Review this image",
      attachments: [
        {
          id: "attachment-a",
          name: "image.png",
          mimeType: "image/png",
          sizeBytes: 42,
          previewUrl: "blob:temporary",
        },
      ],
    });
    expect(writeSessionDrafts(storage, drafts)).toBe(true);
    expect(readSessionDrafts(storage)["session-a"]).toEqual({
      text: "Review this image",
      attachments: [
        {
          id: "attachment-a",
          name: "image.png",
          mimeType: "image/png",
          sizeBytes: 42,
          previewUrl: "",
        },
      ],
    });
  });

  it("does not restore incomplete uploads as usable attachments", () => {
    const storage = memoryStorage();
    writeSessionDrafts(
      storage,
      updateSessionDraft({}, "session-a", {
        text: "Upload this image",
        attachments: [
          {
            id: "pending_upload",
            name: "image.png",
            mimeType: "image/png",
            sizeBytes: 42,
            previewUrl: "blob:pending",
          },
        ],
      }),
    );
    expect(readSessionDrafts(storage)["session-a"]?.attachments).toEqual([]);
  });

  it("preserves the other draft when one session is cleared", () => {
    const drafts = updateSessionDraft(
      updateSessionDraft({}, "session-a", { text: "A" }),
      "session-b",
      { text: "B" },
    );
    const cleared = updateSessionDraft(drafts, "session-a", {
      text: "",
      attachments: [],
    });
    expect(cleared["session-a"]).toBeUndefined();
    expect(cleared["session-b"]?.text).toBe("B");
  });

  it("tolerates malformed storage and reports failed persistence", () => {
    expect(readSessionDrafts({ getItem: () => "not json" })).toEqual({});
    expect(
      writeSessionDrafts(
        {
          setItem: () => {
            throw new Error("quota exceeded");
          },
        },
        updateSessionDraft({}, "session-a", { text: "A" }),
      ),
    ).toBe(false);
  });

  it("does not erase another session when writes from two windows interleave", () => {
    const backing = memoryStorage();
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
          writeSessionDrafts(
            backing,
            updateSessionDraft({}, "session-b", { text: "B" }),
          );
        }
        backing.setItem(key, value);
      },
    };
    writeSessionDrafts(
      interleaved,
      updateSessionDraft({}, "session-a", { text: "A" }),
    );
    expect(readSessionDrafts(backing)["session-a"]?.text).toBe("A");
    expect(readSessionDrafts(backing)["session-b"]?.text).toBe("B");
  });

  it("keeps text independent from concurrent attachment updates", () => {
    const storage = memoryStorage();
    writeSessionDraftPatch(storage, "session-a", { text: "Old text" });
    const previous = readSessionDrafts(storage)["session-a"];
    writeSessionDraftPatch(
      storage,
      "session-a",
      { text: "New text" },
      previous,
    );
    writeSessionDraftPatch(
      storage,
      "session-a",
      {
        attachments: [
          {
            id: "att_new",
            name: "image.png",
            mimeType: "image/png",
            sizeBytes: 42,
            previewUrl: "",
          },
        ],
      },
      previous,
    );
    expect(readSessionDrafts(storage)["session-a"]?.text).toBe("New text");
    expect(readSessionDrafts(storage)["session-a"]?.attachments[0]?.id).toBe(
      "att_new",
    );
  });

  it("does not resurrect an attachment deleted by another window when adding a new one", () => {
    const storage = memoryStorage();
    const attachments = ["att_a", "att_b", "att_c"].map((id) => ({
      id,
      name: `${id}.png`,
      mimeType: "image/png",
      sizeBytes: 42,
      previewUrl: "",
    }));
    writeSessionDraftPatch(storage, "session-a", {
      attachments: attachments.slice(0, 2),
    });
    const old = readSessionDrafts(storage)["session-a"]!;
    writeSessionDraftPatch(
      storage,
      "session-a",
      { attachments: [attachments[1]!] },
      old,
    );
    writeSessionDraftPatch(storage, "session-a", { attachments }, old);
    expect(
      readSessionDrafts(storage)["session-a"]?.attachments.map(
        (item) => item.id,
      ),
    ).toEqual(["att_b", "att_c"]);
  });
});
