import { truncateSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

/** What a Host says when it gives way to the one that is already there. */
export const HOST_ALREADY_RUNNING = "Runtime Host already running";

/**
 * Lets one process at a time be the Host of a data directory, from before its
 * start until it has stopped: the socket and host.json can be lost or say
 * nothing while their Host is alive. SQLite takes the lock from the operating
 * system, which releases it when the process ends in any way, so a crash
 * leaves nothing stale behind.
 */
export function lockHostStart(dataDir: string, retried = false): () => void {
  const file = path.join(dataDir, "host.lock");
  try {
    return lockFile(file);
  } catch (error) {
    const { code, message } = error as Error & { code?: string };
    if (code === "SQLITE_BUSY") throw new Error(HOST_ALREADY_RUNNING);
    if (retried || (code !== "SQLITE_NOTADB" && code !== "SQLITE_CORRUPT"))
      throw new Error(`The data folder cannot be locked: ${file} (${message})`);
  }
  // Nobody keeps anything in it, so a damaged one starts again empty (at most once).
  truncateSync(file);
  return lockHostStart(dataDir, true);
}

function lockFile(file: string): () => void {
  const lock = new Database(file, { timeout: 0 });
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    lock.close();
    throw error;
  }
  return () => lock.close();
}
