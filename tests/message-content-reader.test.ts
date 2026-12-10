import { describe, expect, it } from "vitest";
import { validateMessageContentChunk } from "../src/renderer/MessageContentReader";
import {
  chunkAt,
  readerMessage,
  readerText,
} from "./message-content-reader.fixture";

describe("readMessageContent byte cursor validation", () => {
  it("accepts contiguous multibyte UTF-8 chunk boundaries and advances exactly once", () => {
    let offset = 0;
    let assembled = "";
    let count = 0;
    while (offset < readerMessage.content!.utf8Bytes) {
      const chunk = chunkAt(offset);
      const next = validateMessageContentChunk(
        readerMessage,
        chunk,
        offset,
        12,
      );
      expect(chunk.utf8Bytes).toBe(readerMessage.content!.utf8Bytes);
      expect(Buffer.byteLength(chunk.text, "utf8")).toBe(
        chunk.nextByteOffset - chunk.byteOffset,
      );
      expect(next).toBe(chunk.nextByteOffset);
      expect(next).toBeGreaterThan(offset);
      assembled += chunk.text;
      offset = next;
      count++;
    }
    expect(count).toBeGreaterThan(2);
    expect(Buffer.byteLength(assembled)).toBe(readerMessage.content!.utf8Bytes);
    expect(assembled).toBe(readerText);
  });
  it("rejects changed message or session identity and changed saved SHA", () => {
    const first = chunkAt(0);
    expect(() =>
      validateMessageContentChunk(
        { ...readerMessage, id: "other" },
        first,
        0,
        12,
      ),
    ).toThrow("MESSAGE_SCOPE_MISMATCH");
    expect(() =>
      validateMessageContentChunk(
        { ...readerMessage, sessionId: "other" },
        first,
        0,
        12,
      ),
    ).toThrow("MESSAGE_SCOPE_MISMATCH");
    expect(() =>
      validateMessageContentChunk(readerMessage, chunkAt(0, 12, true), 0, 12),
    ).toThrow("MESSAGE_CONTENT_CHANGED");
  });
  it("rejects offset gaps, overlap, oversized chunks, and byte/text mismatch", () => {
    const first = chunkAt(0);
    expect(() =>
      validateMessageContentChunk(
        readerMessage,
        chunkAt(first.nextByteOffset + 1),
        first.nextByteOffset,
        12,
      ),
    ).toThrow("MESSAGE_RANGE_INVALID");
    expect(() =>
      validateMessageContentChunk(readerMessage, chunkAt(0), 1, 12),
    ).toThrow("MESSAGE_RANGE_INVALID");
    expect(() =>
      validateMessageContentChunk(readerMessage, chunkAt(0, 64), 0, 12),
    ).toThrow("MESSAGE_RANGE_INVALID");
    expect(() =>
      validateMessageContentChunk(
        readerMessage,
        { ...first, text: "wrong" },
        0,
        12,
      ),
    ).toThrow("MESSAGE_RANGE_INVALID");
  });
  it("requires a full digest and consistent complete flag at EOF", () => {
    expect(() =>
      validateMessageContentChunk(
        {
          ...readerMessage,
          content: { ...readerMessage.content!, sha256: "" },
        },
        chunkAt(0),
        0,
        12,
      ),
    ).toThrow("MESSAGE_HASH_REQUIRED");
    const completeOffset = 0;
    const finalChunk = chunkAt(
      completeOffset,
      readerMessage.content!.utf8Bytes,
    );
    expect(() =>
      validateMessageContentChunk(
        readerMessage,
        { ...finalChunk, complete: false },
        completeOffset,
        readerMessage.content!.utf8Bytes,
      ),
    ).toThrow("MESSAGE_CONTENT_CHANGED");
    expect(() =>
      validateMessageContentChunk(
        readerMessage,
        { ...finalChunk, complete: true, nextByteOffset: completeOffset },
        completeOffset,
        readerMessage.content!.utf8Bytes,
      ),
    ).toThrow("MESSAGE_RANGE_INVALID");
  });
});
