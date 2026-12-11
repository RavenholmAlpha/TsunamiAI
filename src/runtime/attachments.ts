import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ProviderConfig } from "../shared/contracts.js";
import type { RuntimeStore } from "./store.js";

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const IMAGE_MIME = /^image\/(png|jpeg|gif|webp)$/;
export interface ImageBlock {
  type: "image";
  data: string;
  mimeType: string;
}
const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".tex",
  ".sty",
  ".cls",
  ".bib",
  ".ipynb",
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
  ".tex": "text/x-tex",
  ".bib": "text/x-bibtex",
  ".py": "text/x-python",
  ".ipynb": "application/x-ipynb+json",
  ".jsonl": "application/x-ndjson",
  ".pdf": "application/pdf",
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
    const extension = path.extname(source).toLowerCase();
    return this.store_(content, {
      ...input,
      name: path.basename(input.name ?? path.basename(source)),
      mimeType: input.mimeType ?? MIME_BY_EXTENSION[extension],
    });
  }

  /**
   * Save bytes that did not come from a file path, e.g. an image pasted or
   * dropped into the composer. Only image types are accepted this way.
   */
  async saveData(input: {
    dataBase64: string;
    name: string;
    mimeType: string;
    projectId?: string;
    sessionId?: string;
  }): Promise<ReturnType<RuntimeStore["recordAttachment"]>> {
    if (!IMAGE_MIME.test(input.mimeType))
      throw new Error("Only PNG, JPEG, GIF or WebP images can be pasted");
    if (input.dataBase64.length > Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 4)
      throw new Error("Attachment exceeds the 25 MB limit");
    const content = Buffer.from(input.dataBase64, "base64");
    if (content.length === 0) throw new Error("Attachment is empty");
    if (content.length > MAX_ATTACHMENT_BYTES)
      throw new Error("Attachment exceeds the 25 MB limit");
    return this.store_(content, {
      ...input,
      name: path.basename(input.name.replace(/[\\/]/g, "_")) || "image",
    });
  }

  private async store_(
    content: Buffer,
    input: {
      name: string;
      mimeType?: string;
      projectId?: string;
      sessionId?: string;
    },
  ): Promise<ReturnType<RuntimeStore["recordAttachment"]>> {
    const hash = crypto.createHash("sha256").update(content).digest("hex");
    const { name, mimeType } = input;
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
    const row = this.store.getAttachment(id);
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
    const includeBase64 = kind === "image" || mimeType === "application/pdf";
    return {
      id: row.id,
      name: row.name,
      ...(mimeType ? { mimeType } : {}),
      sizeBytes: row.sizeBytes,
      contentHash: row.contentHash,
      kind,
      ...(kind === "text" ? { text: limited.toString("utf8") } : {}),
      ...(includeBase64 ? { dataBase64: limited.toString("base64") } : {}),
      truncated: content.length > limited.length,
    };
  }

  async readImage(
    id: string,
    sessionId: string,
    projectId: string,
  ): Promise<ImageBlock> {
    const row = this.store.getAttachment(id);
    if (!row) throw new Error("Attachment not found");
    if (
      (row.sessionId
        ? row.sessionId !== sessionId
        : row.projectId !== projectId) ||
      (row.projectId && row.projectId !== projectId)
    )
      throw new Error("Attachment session or project ownership mismatch");
    const mimeType =
      row.mimeType ?? MIME_BY_EXTENSION[path.extname(row.name).toLowerCase()];
    if (!mimeType || !IMAGE_MIME.test(mimeType))
      throw new Error("Attachment is not a supported image");
    if (row.sizeBytes > MAX_ATTACHMENT_BYTES)
      throw new Error("Attachment exceeds the 25 MB limit");
    const content = await fs.readFile(row.path);
    if (
      content.length !== row.sizeBytes ||
      crypto.createHash("sha256").update(content).digest("hex") !==
        row.contentHash
    )
      throw new Error(
        "Attachment content hash does not match persisted metadata",
      );
    return { type: "image", data: content.toString("base64"), mimeType };
  }
}

export async function resolveMessageImages(
  service: AttachmentService,
  attachmentIds: readonly string[],
  provider: Pick<ProviderConfig, "capabilities"> | undefined,
  sessionId: string,
  projectId: string,
): Promise<ImageBlock[]> {
  if (attachmentIds.length === 0) return [];
  if (
    attachmentIds.length > 8 ||
    new Set(attachmentIds).size !== attachmentIds.length
  )
    throw new Error("A message may contain up to eight distinct images");
  if (!provider?.capabilities.images)
    throw new Error("The selected model does not support images");
  return Promise.all(
    attachmentIds.map((id) => service.readImage(id, sessionId, projectId)),
  );
}
