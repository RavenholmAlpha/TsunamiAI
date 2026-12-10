import fs from "node:fs/promises";
import path from "node:path";
import { redactDiagnosticText } from "./diagnostic-redaction.js";

export interface DiagnosticsInput {
  runs?: Record<string, unknown>[];
  tools?: Record<string, unknown>[];
  approvals?: Record<string, unknown>[];
  providers?: Record<string, unknown>[];
  [key: string]: unknown;
}

export interface DiagnosticsOptions {
  maxLogBytes?: number;
  retainedLogs?: number;
}

const SECRET_KEY =
  /(key|token|secret|password|authorization|credential|cookie)/i;
function redact(value: unknown): unknown {
  if (typeof value === "string") return redactDiagnosticText(value);
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        SECRET_KEY.test(key) ? "[REDACTED]" : redact(item),
      ]),
    );
  }
  return value;
}

export class DiagnosticsService {
  private readonly maxLogBytes: number;
  private readonly retainedLogs: number;
  private writing: Promise<void> = Promise.resolve();
  constructor(
    private readonly directory: string,
    options: DiagnosticsOptions = {},
  ) {
    this.maxLogBytes = options.maxLogBytes ?? 5 * 1024 * 1024;
    this.retainedLogs = options.retainedLogs ?? 5;
    if (
      !Number.isSafeInteger(this.maxLogBytes) ||
      this.maxLogBytes < 1 ||
      !Number.isSafeInteger(this.retainedLogs) ||
      this.retainedLogs < 1
    )
      throw new Error("Diagnostic log limits must be positive safe integers");
  }
  async export(input: DiagnosticsInput): Promise<DiagnosticsInput> {
    return redact(input) as DiagnosticsInput;
  }
  appendLog(line: string): Promise<void> {
    const bytes = Buffer.from(redactDiagnosticText(line), "utf8");
    let bounded = bytes;
    if (bytes.length > this.maxLogBytes) {
      const marker = Buffer.from("\n[truncated]\n").subarray(
        0,
        this.maxLogBytes,
      );
      let end = this.maxLogBytes - marker.length;
      while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
      bounded = Buffer.concat([bytes.subarray(0, end), marker]);
    }
    const next = this.writing.then(() => this.appendBoundedLog(bounded));
    this.writing = next.catch(() => undefined);
    return next;
  }

  private async appendBoundedLog(line: Buffer): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true });
    const file = path.join(this.directory, "runtime.log");
    let size = 0;
    try {
      size = (await fs.stat(file)).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (size + line.length > this.maxLogBytes) {
      for (let index = this.retainedLogs - 1; index >= 1; index -= 1) {
        const source = path.join(this.directory, `runtime.log.${index}`);
        const target = path.join(this.directory, `runtime.log.${index + 1}`);
        try {
          await fs.rename(source, target);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      try {
        await fs.rename(file, path.join(this.directory, "runtime.log.1"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    await fs.appendFile(file, line, "utf8");
  }
}
