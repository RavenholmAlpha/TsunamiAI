import fs from "node:fs/promises";
import path from "node:path";
import type {
  SciKbScope,
  SciSourceFilePayload,
} from "../../shared/sci-contracts.js";

/** As base64 this fits into one answer of the Host. A multiple of 3, so that the parts can be joined. */
const PART_BYTES = 2_700_000;
/** Leaves headroom for JSON escaping inside the 4 MiB Host IPC response budget. */
const TEXT_PART_BYTES = 1_800_000;
const MAX_FILE_BYTES = 100 * 1024 * 1024;

const PREVIEW_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

/** Trim trailing incomplete UTF-8 multi-byte codepoint so chunks decode losslessly. */
function utf8SafeLength(buffer: Buffer, length: number): number {
  if (length <= 0) return 0;
  let i = length - 1;
  let continuations = 0;
  while (i >= 0 && continuations < 3 && (buffer[i]! & 0xc0) === 0x80) {
    i -= 1;
    continuations += 1;
  }
  if (i < 0) return length;
  const lead = buffer[i]!;
  if ((lead & 0x80) === 0) return length;
  const expected =
    (lead & 0xe0) === 0xc0
      ? 2
      : (lead & 0xf0) === 0xe0
        ? 3
        : (lead & 0xf8) === 0xf0
          ? 4
          : 1;
  if (i + expected > length && i > 0) return i;
  return length;
}

/** Read a part of a file that belongs to one of the libraries, the rest starts at next_offset. */
export async function readSourceFile(
  libraries: Array<{ scope: SciKbScope; root: string }>,
  relativePath: string,
  offset: number,
): Promise<SciSourceFilePayload> {
  const safeOffset = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
  for (const { scope, root } of libraries) {
    const file = await fileInside(root, relativePath);
    if (!file) continue;
    const { size } = await fs.stat(file);
    if (size > MAX_FILE_BYTES)
      throw new Error("Source file exceeds the 100 MiB preview limit");
    const payload = {
      relative_path: relativePath,
      kb_scope: scope,
      bytes: size,
    };
    const mimeType = PREVIEW_TYPES[path.extname(file).toLowerCase()];
    const handle = await fs.open(file);
    try {
      if (!mimeType) {
        if (safeOffset >= size) {
          return {
            ...payload,
            mime_type: "text/plain",
            text: "",
          };
        }
        const chunkLen = Math.min(
          TEXT_PART_BYTES,
          Math.max(size - safeOffset, 0),
        );
        const { buffer, bytesRead } = await handle.read({
          buffer: Buffer.alloc(chunkLen),
          position: safeOffset,
        });
        const atEnd = safeOffset + bytesRead >= size;
        const validLen = atEnd ? bytesRead : utf8SafeLength(buffer, bytesRead);
        const end = safeOffset + validLen;
        return {
          ...payload,
          mime_type: "text/plain",
          text: buffer.toString("utf8", 0, validLen),
          ...(validLen > 0 && end < size ? { next_offset: end } : {}),
        };
      }
      const { buffer, bytesRead } = await handle.read({
        buffer: Buffer.alloc(
          Math.min(PART_BYTES, Math.max(size - safeOffset, 0)),
        ),
        position: safeOffset,
      });
      const end = safeOffset + bytesRead;
      return {
        ...payload,
        mime_type: mimeType,
        base64: buffer.toString("base64", 0, bytesRead),
        ...(bytesRead > 0 && end < size ? { next_offset: end } : {}),
      };
    } finally {
      await handle.close();
    }
  }
  throw new Error(`Source file not found: ${relativePath}`);
}

async function fileInside(
  root: string,
  relativePath: string,
): Promise<string | undefined> {
  try {
    const realRoot = await fs.realpath(root);
    const file = await fs.realpath(path.resolve(realRoot, relativePath));
    const inside = path.relative(realRoot, file);
    if (!inside || inside.startsWith("..") || path.isAbsolute(inside)) return;
    return (await fs.stat(file)).isFile() ? file : undefined;
  } catch {
    return undefined;
  }
}
