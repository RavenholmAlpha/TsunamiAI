import { createHash } from "node:crypto";
import type { Message, MessageContentChunk } from "../src/shared/contracts";
export const readerText =
  "状态更新：先检查 UTF-8 😀，再跨越补载边界并进行完整性核对。";
export const readerSha256 = createHash("sha256")
  .update(readerText, "utf8")
  .digest("hex");
export const readerMessage: Message = {
  id: "reader-message",
  sessionId: "reader-session",
  role: "assistant",
  text: "[long message omitted]",
  createdAt: "2026-10-26T00:00:00.000Z",
  content: {
    state: "partial",
    utf8Bytes: Buffer.byteLength(readerText),
    sha256: readerSha256,
    readMethod: "readMessageContent",
    chunkByteLimit: 12,
  },
};
export function chunkAt(
  byteOffset: number,
  byteLimit = 12,
  changesHash = false,
): MessageContentChunk {
  const characters = Array.from(readerText);
  let cursor = 0;
  let chunkText = "";
  let used = 0;
  for (const character of characters) {
    const width = Buffer.byteLength(character);
    if (cursor < byteOffset) {
      cursor += width;
      continue;
    }
    if (used + width > byteLimit && chunkText) break;
    chunkText += character;
    used += width;
    cursor += width;
    if (used >= byteLimit) break;
  }
  const nextByteOffset = byteOffset + used;
  return {
    messageId: readerMessage.id,
    sessionId: readerMessage.sessionId,
    text: chunkText,
    byteOffset,
    nextByteOffset,
    utf8Bytes: Buffer.byteLength(readerText),
    sha256: changesHash ? "f".repeat(64) : readerSha256,
    complete: nextByteOffset === readerMessage.content!.utf8Bytes,
  };
}
