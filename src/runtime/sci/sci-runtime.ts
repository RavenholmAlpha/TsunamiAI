import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fsSync from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SciDoctorReport } from "../../shared/sci-contracts.js";
import { scrubbedEnv } from "../child-environment.js";
import {
  processTreeSpawnOptions,
  terminateProcessTree,
} from "../process-tree.js";

export interface ResolvedPython {
  executable: string;
  source: "custom" | "env" | "bundled" | "dev-venv" | "system";
  sourcePackageDir?: string;
}

const currentDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Resolve the Python interpreter for the built-in TSUNAMI Sci kernel across
 * Windows and macOS (both packaged and development checkouts).
 */
export function resolveSciPython(
  customPythonPath?: string,
  repoRoot?: string,
): ResolvedPython {
  const isWin = process.platform === "win32";
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string })
    .resourcesPath;
  const packagedMathskillSrc = resourcesPath
    ? path.join(resourcesPath, "upstream", "python-engine", "mathskill-src")
    : undefined;
  const fallbackMathskillSrc =
    findDevMathskillSrc(repoRoot) ??
    (packagedMathskillSrc && fsSync.existsSync(packagedMathskillSrc)
      ? packagedMathskillSrc
      : undefined);

  const explicit = customPythonPath?.trim();
  if (explicit && fsSync.existsSync(explicit)) {
    return {
      executable: path.resolve(explicit),
      source: "custom",
      sourcePackageDir: fallbackMathskillSrc,
    };
  }

  const envOverride = process.env.TSUNAMI_SCI_PYTHON?.trim();
  if (envOverride && fsSync.existsSync(envOverride)) {
    return {
      executable: path.resolve(envOverride),
      source: "env",
      sourcePackageDir: fallbackMathskillSrc,
    };
  }

  // Packaged bundled Python (relocatable python-build-standalone staged in extraResources)
  if (resourcesPath) {
    const engineBase = path.join(resourcesPath, "upstream", "python-engine");
    const bundledCandidates = isWin
      ? [
          path.join(engineBase, "python.exe"),
          path.join(engineBase, "python", "python.exe"),
          path.join(engineBase, "Scripts", "python.exe"),
        ]
      : [
          path.join(engineBase, "bin", "python3"),
          path.join(engineBase, "bin", "python"),
          path.join(engineBase, "python", "bin", "python3"),
        ];
    for (const candidate of bundledCandidates) {
      if (fsSync.existsSync(candidate)) {
        const bundledSrc = path.join(engineBase, "mathskill-src");
        return {
          executable: candidate,
          source: "bundled",
          ...(fsSync.existsSync(bundledSrc)
            ? { sourcePackageDir: bundledSrc }
            : {}),
        };
      }
    }
  }

  // Development checkout venv (python/mathskill/.venv)
  const devSrc = findDevMathskillSrc(repoRoot);
  if (devSrc) {
    const mathskillRoot = path.dirname(devSrc);
    const venvCandidates = isWin
      ? [path.join(mathskillRoot, ".venv", "Scripts", "python.exe")]
      : [
          path.join(mathskillRoot, ".venv", "bin", "python3"),
          path.join(mathskillRoot, ".venv", "bin", "python"),
        ];
    for (const candidate of venvCandidates) {
      if (fsSync.existsSync(candidate)) {
        return {
          executable: candidate,
          source: "dev-venv",
          sourcePackageDir: devSrc,
        };
      }
    }
  }

  return {
    executable: isWin ? "python.exe" : "python3",
    source: "system",
    sourcePackageDir: devSrc,
  };
}

function findDevMathskillSrc(explicitRoot?: string): string | undefined {
  const roots = [
    explicitRoot,
    process.cwd(),
    path.resolve(currentDir, "../../.."),
    path.resolve(currentDir, "../../../.."),
  ].filter((value): value is string => Boolean(value));

  for (const root of roots) {
    const candidate = path.join(root, "python", "mathskill", "src");
    if (fsSync.existsSync(path.join(candidate, "mathskill", "sidecar.py"))) {
      return candidate;
    }
  }
  return undefined;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort?: () => void;
}

/**
 * Persistent cross-platform Python Sidecar manager owned by RuntimeHost.
 * Communicates via UTF-8 line-delimited JSON-RPC over stdin/stdout.
 */
export class SciRuntimeManager {
  private child?: ChildProcess;
  private starting?: Promise<void>;
  private buffer = "";
  private stderrTail = "";
  private readonly pending = new Map<string, PendingRpc>();
  private customPythonPath?: string;
  private resolved?: ResolvedPython;
  private disposed = false;

  constructor(private readonly repoRoot?: string) {}

  setCustomPythonPath(pythonPath?: string): void {
    const normalized = pythonPath?.trim() || undefined;
    if (normalized === this.customPythonPath) return;
    this.customPythonPath = normalized;
    this.restart();
  }

  currentPython(): ResolvedPython {
    this.resolved ??= resolveSciPython(this.customPythonPath, this.repoRoot);
    return this.resolved;
  }

  restart(): void {
    const existing = this.child;
    this.child = undefined;
    this.starting = undefined;
    this.resolved = undefined;
    this.rejectAll(new Error("Sci kernel restarted"));
    if (existing) terminateProcessTree(existing);
  }

  async stop(): Promise<void> {
    this.disposed = true;
    const existing = this.child;
    if (!existing) return;
    try {
      await this.call("shutdown", {}, { timeoutMs: 2_000 });
    } catch {
      /* best effort graceful shutdown */
    }
    this.child = undefined;
    this.starting = undefined;
    this.rejectAll(new Error("Sci kernel stopped"));
    if (existing.exitCode === null && existing.signalCode === null) {
      terminateProcessTree(existing);
    }
  }

  async call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<T> {
    if (this.disposed) throw new Error("Sci kernel is stopped");
    if (options.signal?.aborted) throw new Error("Sci request aborted");
    await this.ensureStarted();
    const child = this.child;
    if (!child || !child.stdin || child.stdin.destroyed) {
      throw new Error("Sci sidecar process is not running");
    }

    const id = crypto.randomUUID();
    const timeoutMs = options.timeoutMs ?? 60_000;
    const frame = JSON.stringify({ id, method, params }) + "\n";

    return new Promise<T>((resolve, reject) => {
      const finish = (fn: () => void) => {
        const entry = this.pending.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        entry.cleanupAbort?.();
        this.pending.delete(id);
        fn();
      };

      const timer = setTimeout(() => {
        finish(() =>
          reject(
            new Error(
              `Sci sidecar method '${method}' timed out after ${timeoutMs}ms`,
            ),
          ),
        );
      }, timeoutMs);
      timer.unref();

      const onAbort = () => {
        finish(() =>
          reject(new Error(`Sci sidecar method '${method}' aborted`)),
        );
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });

      this.pending.set(id, {
        resolve: (value) => finish(() => resolve(value as T)),
        reject: (error) => finish(() => reject(error)),
        timer,
        cleanupAbort: () =>
          options.signal?.removeEventListener("abort", onAbort),
      });

      child.stdin!.write(frame, "utf8", (error) => {
        if (error) {
          finish(() => reject(error));
        }
      });
    });
  }

  async doctor(
    projectRoot?: string,
    globalKbRoot?: string,
  ): Promise<SciDoctorReport> {
    const info = this.currentPython();
    try {
      const report = await this.call<SciDoctorReport>(
        "doctor",
        {
          ...(projectRoot ? { project_root: projectRoot } : {}),
          ...(globalKbRoot ? { global_kb_root: globalKbRoot } : {}),
        },
        { timeoutMs: 20_000 },
      );
      return {
        ...report,
        pythonExecutable: info.executable,
        pythonSource: info.source,
        sidecarReady: true,
      };
    } catch (error) {
      return {
        status: "error",
        pythonExecutable: info.executable,
        pythonSource: info.source,
        sidecarReady: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async ensureStarted(): Promise<void> {
    if (
      this.child &&
      this.child.exitCode === null &&
      this.child.signalCode === null
    ) {
      return;
    }
    if (this.starting) return this.starting;
    this.starting = this.spawnSidecar().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async spawnSidecar(): Promise<void> {
    const resolved = resolveSciPython(this.customPythonPath, this.repoRoot);
    this.resolved = resolved;
    const env = scrubbedEnv(process.env);
    env.PYTHONUTF8 = "1";
    env.PYTHONNOUSERSITE = "1";
    env.MPLBACKEND = "Agg";
    env.HF_HUB_OFFLINE = "1";
    env.TRANSFORMERS_OFFLINE = "1";
    env.HF_HUB_DISABLE_TELEMETRY = "1";
    if (resolved.sourcePackageDir) {
      env.PYTHONPATH = resolved.sourcePackageDir;
    }

    const child = spawn(resolved.executable, ["-m", "mathskill.sidecar"], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      ...processTreeSpawnOptions(),
    });
    this.buffer = "";
    this.stderrTail = "";

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        terminateProcessTree(child);
        reject(
          new Error(
            `Timed out waiting for Sci Python sidecar (${resolved.executable}). ${this.stderrTail.trim()}`,
          ),
        );
      }, 20_000);
      timer.unref();

      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      };

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        this.stderrTail = (this.stderrTail + chunk).slice(-4096);
      });

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        this.buffer += chunk;
        while (true) {
          const idx = this.buffer.indexOf("\n");
          if (idx < 0) break;
          const line = this.buffer.slice(0, idx).trim();
          this.buffer = this.buffer.slice(idx + 1);
          if (!line) continue;
          let frame: Record<string, unknown>;
          try {
            frame = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }
          if (!settled && frame.event === "ready") {
            settled = true;
            clearTimeout(timer);
            this.child = child;
            resolve();
            continue;
          }
          this.handleResponseFrame(frame);
        }
      });

      child.once("error", (error) => {
        fail(
          new Error(
            `Failed to launch Sci Python sidecar (${resolved.executable}): ${error.message}`,
          ),
        );
      });
      child.once("exit", (code, signal) => {
        if (this.child === child) this.child = undefined;
        const msg = `Sci Python sidecar exited (code=${String(code)}, signal=${String(signal)})${this.stderrTail ? `: ${this.stderrTail.trim()}` : ""}`;
        fail(new Error(msg));
        this.rejectAll(new Error(msg));
      });
    });
  }

  private handleResponseFrame(frame: Record<string, unknown>): void {
    const id = typeof frame.id === "string" ? frame.id : undefined;
    if (!id) return;
    const entry = this.pending.get(id);
    if (!entry) return;
    if (frame.ok === true) {
      entry.resolve(frame.result);
    } else {
      const errObj = frame.error as
        | { type?: string; message?: string }
        | undefined;
      entry.reject(
        new Error(
          errObj?.message
            ? `${errObj.type ? `${errObj.type}: ` : ""}${errObj.message}`
            : "Sci sidecar call failed",
        ),
      );
    }
  }

  private rejectAll(error: Error): void {
    for (const entry of [...this.pending.values()]) {
      entry.reject(error);
    }
    this.pending.clear();
  }
}
