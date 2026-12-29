import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import crypto from "node:crypto";
import fsSync from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SciDoctorReport } from "../../shared/sci-contracts.js";
import { scrubbedEnv } from "../child-environment.js";
import {
  killProcessGroup,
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
}

/** One Python process, and the requests it has not answered yet. */
interface Kernel {
  child: ChildProcessWithoutNullStreams;
  ready: boolean;
  pending: Map<string, PendingRpc>;
  /** The computations the kernel is running. Each has a process group of its own. */
  workers: Set<number>;
  /** Resolves once the process is gone, or could not be started. */
  gone: Promise<void>;
  /** Why the Host ended this kernel, if it did. */
  endReason?: string;
}

/** The kernel did not answer in time. It may still finish what it was asked to do. */
export class SciRequestTimeoutError extends Error {}

/** The first start after an installation or a reboot reads all of Python's libraries from disk. */
const START_TIMEOUT_MS = 60_000;
/**
 * An interrupted import first stores the group of papers it is working on, which takes a few
 * seconds. Cutting that short costs a rebuild of the whole index at the next start.
 */
const STOP_GRACE_MS = 10_000;

/**
 * Persistent cross-platform Python Sidecar manager owned by RuntimeHost.
 * Communicates via UTF-8 line-delimited JSON-RPC over stdin/stdout.
 */
export class SciRuntimeManager {
  private kernel?: Kernel;
  /** Kernels that were asked to end and have not done so yet. */
  private readonly retiring = new Set<Promise<void>>();
  private customPythonPath?: string;
  private resolved?: ResolvedPython;
  private disposed = false;

  constructor(private readonly repoRoot?: string) {}

  /** True from the moment the Host shuts down: nothing can be asked any more. */
  get stopped(): boolean {
    return this.disposed;
  }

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

  /** The next request starts a new kernel; the present one finishes what it is storing. */
  restart(): void {
    this.resolved = undefined;
    if (this.kernel) this.retire(this.kernel, "Sci kernel restarted");
  }

  async stop(): Promise<void> {
    this.disposed = true;
    if (this.kernel) this.retire(this.kernel, "Sci kernel stopped");
    await Promise.all(this.retiring);
  }

  /** End the background computations a run of the agent has started, if there are any. */
  cancelRun(runId: string): void {
    if (this.kernel)
      send(this.kernel, {
        method: "job_cancel",
        params: { agent_run_id: runId },
      });
  }

  /**
   * Limits include the time the kernel needs to start. A computation whose call is aborted or
   * takes too long is ended; other requests may still finish.
   */
  async call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<T> {
    const { timeoutMs = 60_000, signal } = options;
    if (this.disposed) throw new Error("Sci kernel is stopped");
    if (signal?.aborted) throw new Error("Sci request aborted");
    this.kernel ??= this.spawnKernel();
    const kernel = this.kernel;
    const { pending } = kernel;
    const id = crypto.randomUUID();

    return new Promise<T>((resolve, reject) => {
      const settle = (outcome: () => void) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        pending.delete(id);
        outcome();
      };
      const giveUp = (error: Error) => {
        send(kernel, { method: "cancel", params: { request_id: id } });
        settle(() => reject(error));
      };
      const onAbort = () =>
        giveUp(new Error(`Sci sidecar method '${method}' aborted`));
      const timer = setTimeout(
        () =>
          giveUp(
            new SciRequestTimeoutError(
              `Sci sidecar method '${method}' timed out after ${timeoutMs}ms`,
            ),
          ),
        timeoutMs,
      );
      timer.unref();
      signal?.addEventListener("abort", onAbort, { once: true });
      pending.set(id, {
        resolve: (value) => settle(() => resolve(value as T)),
        reject: (error) => settle(() => reject(error)),
      });
      send(kernel, { id, method, params });
    });
  }

  async doctor(
    projectRoot?: string,
    globalKbRoot?: string,
  ): Promise<SciDoctorReport> {
    const info = this.currentPython();
    try {
      const report = await this.call<SciDoctorReport>("doctor", {
        ...(projectRoot ? { project_root: projectRoot } : {}),
        ...(globalKbRoot ? { global_kb_root: globalKbRoot } : {}),
      });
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

  private retire(kernel: Kernel, reason: string): void {
    this.kernel = undefined;
    kernel.endReason = reason;
    const ended = endKernel(kernel).finally(() => this.retiring.delete(ended));
    this.retiring.add(ended);
  }

  private spawnKernel(): Kernel {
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
    const { resourcesPath } = process as NodeJS.Process & {
      resourcesPath?: string;
    };
    // Bytecode written into the installed app would invalidate its signature.
    if (resourcesPath && resolved.sourcePackageDir?.startsWith(resourcesPath))
      env.PYTHONDONTWRITEBYTECODE = "1";

    // -P: a file in the current folder must not replace a module of the kernel.
    const isWinBatch =
      process.platform === "win32" && /\.(cmd|bat)$/i.test(resolved.executable);
    const child = isWinBatch
      ? spawn(
          process.env.ComSpec || "cmd.exe",
          [
            "/d",
            "/s",
            "/c",
            `"${resolved.executable}" -P -m mathskill.sidecar`,
          ],
          {
            env,
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
            windowsVerbatimArguments: true,
            ...processTreeSpawnOptions(),
          },
        )
      : spawn(resolved.executable, ["-P", "-m", "mathskill.sidecar"], {
          env,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
          ...processTreeSpawnOptions(),
        });
    let stderrTail = "";
    let partialLine = "";
    let isGone: () => void;
    const kernel: Kernel = {
      child,
      ready: false,
      pending: new Map(),
      workers: new Set(),
      gone: new Promise((resolve) => {
        isGone = resolve;
      }),
    };
    const startTimer = setTimeout(() => {
      if (this.kernel === kernel)
        this.retire(
          kernel,
          `Timed out waiting for Sci Python sidecar (${resolved.executable}). ${stderrTail.trim()}`,
        );
    }, START_TIMEOUT_MS);
    startTimer.unref();

    const onGone = (message: string) => {
      clearTimeout(startTimer);
      if (this.kernel === kernel) this.kernel = undefined;
      for (const entry of [...kernel.pending.values()])
        entry.reject(new Error(kernel.endReason ?? message));
      isGone();
    };
    // Attach stream error listeners before any early return (e.g. invalid python path
    // where child.pid === undefined) so writes to a failed stdin never crash the Host.
    child.stdin?.on("error", () => undefined);
    child.stdout?.on("error", () => undefined);
    child.stderr?.on("error", () => undefined);
    if (child.pid === undefined) {
      child.once("error", (error) =>
        onGone(
          `Failed to launch Sci Python sidecar (${resolved.executable}): ${error.message}`,
        ),
      );
      return kernel;
    }
    child.once("exit", (code, signal) => {
      killProcessGroup(child);
      // A kernel that ends in order has ended these itself.
      for (const pid of kernel.workers) killGroup(pid);
      onGone(
        `Sci Python sidecar exited (code=${String(code)}, signal=${String(signal)})${stderrTail ? `: ${stderrTail.trim()}` : ""}`,
      );
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-4096);
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      const lines = chunk.split("\n");
      lines[0] = partialLine + lines[0];
      partialLine = lines.pop() ?? "";
      for (const line of lines) {
        let frame: Record<string, unknown>;
        try {
          frame = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (frame.event === "ready") {
          kernel.ready = true;
          clearTimeout(startTimer);
        } else if (frame.event === "worker") {
          if (frame.running) kernel.workers.add(Number(frame.pid));
          else kernel.workers.delete(Number(frame.pid));
        } else {
          settleRequest(kernel, frame);
        }
      }
    });
    return kernel;
  }
}

function killGroup(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 1) return;
  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
      windowsHide: true,
      stdio: "ignore",
    });
    killer.on("error", () => undefined);
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Nothing is left of the group.
  }
}

function send(kernel: Kernel, request: Record<string, unknown>): void {
  // A process that could not be launched or has already exited has no writable stdin.
  const stdin = kernel.child.stdin;
  if (
    kernel.child.pid === undefined ||
    !stdin ||
    stdin.destroyed ||
    !stdin.writable
  ) {
    return;
  }
  try {
    stdin.write(`${JSON.stringify(request)}\n`);
  } catch {
    // The process error/exit listener will reject pending requests.
  }
}

function settleRequest(kernel: Kernel, frame: Record<string, unknown>): void {
  const entry = kernel.pending.get(String(frame.id));
  if (!entry) return;
  if (frame.ok === true) {
    entry.resolve(frame.result);
    return;
  }
  const error = frame.error as { type?: string; message?: string } | undefined;
  entry.reject(
    new Error(
      error?.message
        ? `${error.type ? `${error.type}: ` : ""}${error.message}`
        : "Sci sidecar call failed",
    ),
  );
}

/** Let a kernel finish its current step and end; use force if that takes too long. */
async function endKernel(kernel: Kernel): Promise<void> {
  if (kernel.ready) {
    kernel.child.stdin.end();
    if (await isGoneWithin(kernel, STOP_GRACE_MS)) return;
  }
  terminateProcessTree(kernel.child);
  if (await isGoneWithin(kernel, 2_000)) return;
  killProcessGroup(kernel.child);
  await isGoneWithin(kernel, 1_000);
}

async function isGoneWithin(kernel: Kernel, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([kernel.gone.then(() => true), expired]);
  } finally {
    clearTimeout(timer);
  }
}
