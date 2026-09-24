import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { RuntimeStore } from "./store.js";

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".json",
  ".jsonl",
  ".csv",
  ".tsv",
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".hpp",
  ".css",
  ".html",
  ".xml",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".log",
  ".ps1",
  ".sh",
  ".bat",
  ".cmd",
]);
const MIME_BY_EXTENSION: Record<string, string> = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".ts": "text/typescript",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

export interface AttachmentReadResult {
  id: string;
  name: string;
  mimeType?: string;
  sizeBytes: number;
  contentHash: string;
  kind: "text" | "image" | "binary";
  text?: string;
  dataBase64?: string;
  truncated: boolean;
}

export class AttachmentService {
  constructor(
    private readonly store: RuntimeStore,
    private readonly dataDir: string,
  ) {}

  async save(input: {
    sourcePath: string;
    projectId?: string;
    sessionId?: string;
    name?: string;
    mimeType?: string;
  }): Promise<ReturnType<RuntimeStore["recordAttachment"]>> {
    const source = path.resolve(input.sourcePath);
    const stat = await fs.stat(source);
    if (!stat.isFile()) throw new Error("Attachment source is not a file");
    if (stat.size > MAX_ATTACHMENT_BYTES)
      throw new Error("Attachment exceeds the 25 MB limit");
    const content = await fs.readFile(source);
    const hash = crypto.createHash("sha256").update(content).digest("hex");
    const extension = path.extname(source).toLowerCase();
    const mimeType = input.mimeType ?? MIME_BY_EXTENSION[extension];
    const name = path.basename(input.name ?? path.basename(source));
    const destination = path.join(
      this.dataDir,
      "attachments",
      hash.slice(0, 2),
      hash,
    );
    await fs.mkdir(path.dirname(destination), { recursive: true });
    try {
      await fs.writeFile(destination, content, { flag: "wx" });
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "EEXIST")
      )
        throw error;
      const existing = await fs.readFile(destination);
      const existingHash = crypto
        .createHash("sha256")
        .update(existing)
        .digest("hex");
      if (existingHash !== hash)
        throw new Error("Attachment content store hash collision");
    }
    return this.store.recordAttachment({
      projectId: input.projectId,
      sessionId: input.sessionId,
      name,
      mimeType,
      path: destination,
      contentHash: hash,
      sizeBytes: content.length,
    });
  }

  async read(id: string, maxBytes = 1_000_000): Promise<AttachmentReadResult> {
    const row = this.store.listAttachments().find((item) => item.id === id);
    if (!row) throw new Error("Attachment not found");
    const content = await fs.readFile(row.path);
    const hash = crypto.createHash("sha256").update(content).digest("hex");
    if (hash !== row.contentHash)
      throw new Error(
        "Attachment content hash does not match persisted metadata",
      );
    const mimeType =
      row.mimeType ?? MIME_BY_EXTENSION[path.extname(row.name).toLowerCase()];
    const extension = path.extname(row.name).toLowerCase();
    const kind: AttachmentReadResult["kind"] =
      mimeType?.startsWith("text/") || TEXT_EXTENSIONS.has(extension)
        ? "text"
        : mimeType?.startsWith("image/")
          ? "image"
          : "binary";
    const limited = content.subarray(0, Math.max(0, maxBytes));
    return {
      id: row.id,
      name: row.name,
      ...(mimeType ? { mimeType } : {}),
      sizeBytes: row.sizeBytes,
      contentHash: row.contentHash,
      kind,
      ...(kind === "text" ? { text: limited.toString("utf8") } : {}),
      ...(kind === "image" ? { dataBase64: limited.toString("base64") } : {}),
      truncated: content.length > limited.length,
    };
  }
}
