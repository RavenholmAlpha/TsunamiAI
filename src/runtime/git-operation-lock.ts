import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Exclusive lock in Git's common directory; stale locks fail closed for manual inspection. */
export async function acquireGitOperationLock(
  cwd: string,
): Promise<() => Promise<void>> {
  const executable = process.platform === "win32" ? "git.exe" : "git";
  const result = await execFileAsync(
    executable,
    ["rev-parse", "--git-common-dir"],
    { cwd, windowsHide: true },
  );
  const common = path.resolve(cwd, result.stdout.trim());
  const lockPath = path.join(common, "tsunami-operation.lock");
  const token = crypto.randomUUID();
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    handle = await fs.open(lockPath, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      let owner = "owner metadata unavailable";
      try {
        const record = JSON.parse(await fs.readFile(lockPath, "utf8")) as {
          pid?: unknown;
          acquiredAt?: unknown;
        };
        owner = `recorded pid=${String(record.pid ?? "unknown")}, acquiredAt=${String(record.acquiredAt ?? "unknown")}`;
      } catch {
        owner = "lock metadata is malformed";
      }
      throw new Error(
        `Another process is operating on this Git repository (${owner}). If it crashed, inspect ${lockPath} and confirm no operation is active before removing it.`,
      );
    }
    throw error;
  }
  try {
    await handle.writeFile(
      JSON.stringify({
        pid: process.pid,
        token,
        acquiredAt: new Date().toISOString(),
      }),
    );
    await handle.close();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await fs.rm(lockPath, { force: true }).catch(() => undefined);
    throw error;
  }
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    try {
      const record = JSON.parse(await fs.readFile(lockPath, "utf8")) as {
        token?: unknown;
      };
      if (record.token === token) await fs.rm(lockPath);
    } catch {
      // Never remove a lock whose ownership cannot be verified.
    }
  };
}
