import { type ChildProcess, execFile } from "node:child_process";
import path from "node:path";

/** Best-effort termination of a child owned by this Host and its descendants. */
export async function terminateOwnedProcess(
  child: ChildProcess,
): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  if (process.platform !== "win32") {
    const descendants = await descendantsOf(child.pid);
    child.kill("SIGKILL");
    for (const pid of descendants)
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* ended by itself */
      }
    return;
  }
  const executable = path.join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "taskkill.exe",
  );
  await new Promise<void>((resolve) => {
    execFile(
      executable,
      ["/PID", String(child.pid), "/T", "/F"],
      { windowsHide: true, timeout: 10000 },
      (error) => {
        if (error && child.exitCode === null && child.signalCode === null)
          child.kill();
        resolve();
      },
    );
  });
}

/** The shell commands of the Engine have process groups of their own. */
function descendantsOf(root: number): Promise<number[]> {
  return new Promise((resolve) => {
    execFile("ps", ["-axo", "pid=,ppid="], { timeout: 5000 }, (_, stdout) => {
      const found = [root];
      const rows = stdout.split("\n").map((row) => row.trim().split(/\s+/));
      for (const parent of found)
        for (const [pid, ppid] of rows)
          if (Number(ppid) === parent) found.push(Number(pid));
      resolve(found.slice(1));
    });
  });
}
