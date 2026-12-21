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

/**
 * Kill what is left of an owned child tree: descendants that outlived the child, or a child that
 * ignores SIGTERM. Windows has no process groups; taskkill above is already unconditional.
 */
export function killProcessGroup(child: ChildProcess): void {
  if (process.platform === "win32" || !child.pid) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // Nothing is left of the group.
  }
}
