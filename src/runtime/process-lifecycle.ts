import { type ChildProcess, execFile } from "node:child_process";
import path from "node:path";

/** Best-effort termination of a child owned by this Host; Windows includes descendants. */
export async function terminateOwnedProcess(
  child: ChildProcess,
): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  if (process.platform !== "win32") {
    child.kill("SIGKILL");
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
