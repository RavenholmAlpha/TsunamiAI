import fs from "node:fs/promises";
import path from "node:path";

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
  constructor(
    private readonly directory: string,
    options: DiagnosticsOptions = {},
  ) {
    this.maxLogBytes = options.maxLogBytes ?? 5 * 1024 * 1024;
    this.retainedLogs = Math.max(1, options.retainedLogs ?? 5);
  }
  async export(input: DiagnosticsInput): Promise<DiagnosticsInput> {
    return redact(input) as DiagnosticsInput;
  }
  async appendLog(line: string): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true });
    const file = path.join(this.directory, "runtime.log");
    let size = 0;
    try {
      size = (await fs.stat(file)).size;
    } catch {
      /* first log */
    }
    if (size + Buffer.byteLength(line) > this.maxLogBytes) {
      for (let index = this.retainedLogs - 1; index >= 1; index -= 1) {
        const source = path.join(this.directory, `runtime.log.${index}`);
        const target = path.join(this.directory, `runtime.log.${index + 1}`);
        try {
          await fs.rename(source, target);
        } catch {
          /* absent */
        }
      }
      try {
        await fs.rename(file, path.join(this.directory, "runtime.log.1"));
      } catch {
        /* absent */
      }
    }
    await fs.appendFile(file, line, "utf8");
  }
}
