import { type ChildProcess, spawn } from "node:child_process";

/** Create a dedicated POSIX process group so cancellation reaches descendants. */
export function processTreeSpawnOptions():
  | { detached: boolean }
  | Record<string, never> {
  return process.platform === "win32" ? {} : { detached: true };
}

/** Terminate every process in an owned child tree using platform-native tools. */
export function terminateProcessTree(child: ChildProcess): void {
  if (process.platform === "win32") {
    if (!child.pid) return;
    const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
      windowsHide: true,
      stdio: "ignore",
    });
    killer.on("error", () => undefined);
    return;
  }
  if (child.pid) {
    try {
      process.kill(-child.pid, "SIGTERM");
      return;
    } catch {
      // Fall back if process-group signaling is unavailable.
    }
  }
  child.kill("SIGTERM");
}
