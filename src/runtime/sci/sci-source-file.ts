import fs from "node:fs/promises";
import path from "node:path";
import type {
  SciKbScope,
  SciSourceFilePayload,
} from "../../shared/sci-contracts.js";

/** As base64 this fits into one answer of the Host. A multiple of 3, so that the parts can be joined. */
const PART_BYTES = 2_700_000;
const MAX_FILE_BYTES = 100 * 1024 * 1024;

const PREVIEW_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

/** Read a part of a file that belongs to one of the libraries, the rest starts at next_offset. */
export async function readSourceFile(
  libraries: Array<{ scope: SciKbScope; root: string }>,
  relativePath: string,
  offset: number,
): Promise<SciSourceFilePayload> {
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
    if (!mimeType)
      return {
        ...payload,
        mime_type: "text/plain",
        text: await fs.readFile(file, "utf8"),
      };
    const handle = await fs.open(file);
    try {
      const { buffer, bytesRead } = await handle.read({
        buffer: Buffer.alloc(Math.min(PART_BYTES, Math.max(size - offset, 0))),
        position: offset,
      });
      const end = offset + bytesRead;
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
