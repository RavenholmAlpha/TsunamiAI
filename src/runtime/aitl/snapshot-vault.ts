import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { canonicalizeWorkspacePath } from "./path-lease.js";

/**
 * Out-of-tree Write-Before-Mutate Copy-on-Write (CoW) SnapshotVault.
 *
 * Stores content-addressed blobs under:
 *   `<dataDir>/aitl/snapshots/<runId>/blobs/<sha256[0..1]>/<sha256>`
 * and tracks per-(runId, taskId, attempt, relPath) baseline rows in SQLite
 * (`aitl_task_snapshots`), never polluting project `git status`.
 *
 * Guarantees Theorem 3.2 (Zero Sibling Corruption): rolling back a failed task
 * restores ONLY the files captured by that task's attempt, leaving every
 * concurrent sibling task's files completely untouched.
 */

type SqlDatabase = InstanceType<typeof Database>;

export interface SnapshotRecord {
  runId: string;
  taskId: string;
  attempt: number;
  relPath: string;
  existedBefore: boolean;
  blobSha256?: string;
  fileMode?: number;
  capturedAt: string;
}

export interface CaptureBeforeMutateInput {
  runId: string;
  taskId: string;
  attempt: number;
  workspaceRoot: string;
  targetPath: string;
}

export interface RollbackResult {
  restoredPaths: string[];
  deletedPaths: string[];
}

export class AitlSnapshotVault {
  constructor(
    private readonly db: SqlDatabase,
    private readonly dataDir: string,
  ) {}

  private blobsDir(runId: string): string {
    return path.join(this.dataDir, "aitl", "snapshots", runId, "blobs");
  }

  private blobPath(runId: string, sha256: string): string {
    return path.join(this.blobsDir(runId), sha256.slice(0, 2), sha256);
  }

  /**
   * Capture baseline file state before a mutation occurs.
   *
   * Idempotent per `(runId, taskId, attempt, relPath)` — the first capture
   * records the true pre-attempt baseline. Throws fail-closed on any IO or
   * symlink-escape error so the caller MUST refuse the write!
   */
  captureBeforeMutate(input: CaptureBeforeMutateInput): SnapshotRecord {
    const { canonicalTarget, relPath } = canonicalizeWorkspacePath(
      input.workspaceRoot,
      input.targetPath,
    );

    const existing = this.db
      .prepare(
        `SELECT run_id, task_id, attempt, rel_path, existed_before, blob_sha256, file_mode, captured_at
         FROM aitl_task_snapshots
         WHERE run_id = ? AND task_id = ? AND attempt = ? AND rel_path = ?`,
      )
      .get(input.runId, input.taskId, input.attempt, relPath) as
      | {
          run_id: string;
          task_id: string;
          attempt: number;
          rel_path: string;
          existed_before: number;
          blob_sha256: string | null;
          file_mode: number | null;
          captured_at: string;
        }
      | undefined;

    if (existing) {
      return {
        runId: existing.run_id,
        taskId: existing.task_id,
        attempt: existing.attempt,
        relPath: existing.rel_path,
        existedBefore: existing.existed_before === 1,
        ...(existing.blob_sha256 ? { blobSha256: existing.blob_sha256 } : {}),
        ...(existing.file_mode !== null
          ? { fileMode: existing.file_mode }
          : {}),
        capturedAt: existing.captured_at,
      };
    }

    const now = new Date().toISOString();
    let existedBefore = false;
    let blobSha256: string | undefined;
    let fileMode: number | undefined;

    if (fs.existsSync(canonicalTarget)) {
      const st = fs.lstatSync(canonicalTarget);
      if (st.isSymbolicLink()) {
        throw new Error(`Refusing to snapshot symlink: ${relPath}`);
      }
      if (!st.isFile()) {
        throw new Error(`Refusing to snapshot non-file path: ${relPath}`);
      }
      existedBefore = true;
      fileMode = st.mode & 0o777;
      const bytes = fs.readFileSync(canonicalTarget);
      blobSha256 = crypto.createHash("sha256").update(bytes).digest("hex");
      const targetBlob = this.blobPath(input.runId, blobSha256);
      if (!fs.existsSync(targetBlob)) {
        fs.mkdirSync(path.dirname(targetBlob), { recursive: true });
        const tmp = `${targetBlob}.${crypto.randomBytes(6).toString("hex")}.tmp`;
        fs.writeFileSync(tmp, bytes);
        try {
          fs.renameSync(tmp, targetBlob);
        } catch (error) {
          // Concurrent identical blob write may have won the rename on Windows.
          if (!fs.existsSync(targetBlob)) {
            try {
              fs.unlinkSync(tmp);
            } catch {}
            throw error;
          }
          try {
            fs.unlinkSync(tmp);
          } catch {}
        }
      }
    }

    this.db
      .prepare(
        `INSERT OR IGNORE INTO aitl_task_snapshots
         (run_id, task_id, attempt, rel_path, existed_before, blob_sha256, file_mode, captured_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.runId,
        input.taskId,
        input.attempt,
        relPath,
        existedBefore ? 1 : 0,
        blobSha256 ?? null,
        fileMode ?? null,
        now,
      );

    return {
      runId: input.runId,
      taskId: input.taskId,
      attempt: input.attempt,
      relPath,
      existedBefore,
      ...(blobSha256 ? { blobSha256 } : {}),
      ...(fileMode !== undefined ? { fileMode } : {}),
      capturedAt: now,
    };
  }

  /** List all captured baseline entries for a task attempt. */
  listAttemptSnapshots(
    runId: string,
    taskId: string,
    attempt: number,
  ): SnapshotRecord[] {
    const rows = this.db
      .prepare(
        `SELECT run_id, task_id, attempt, rel_path, existed_before, blob_sha256, file_mode, captured_at
         FROM aitl_task_snapshots
         WHERE run_id = ? AND task_id = ? AND attempt = ?
         ORDER BY rel_path ASC`,
      )
      .all(runId, taskId, attempt) as Array<{
      run_id: string;
      task_id: string;
      attempt: number;
      rel_path: string;
      existed_before: number;
      blob_sha256: string | null;
      file_mode: number | null;
      captured_at: string;
    }>;

    return rows.map((row) => ({
      runId: row.run_id,
      taskId: row.task_id,
      attempt: row.attempt,
      relPath: row.rel_path,
      existedBefore: row.existed_before === 1,
      ...(row.blob_sha256 ? { blobSha256: row.blob_sha256 } : {}),
      ...(row.file_mode !== null ? { fileMode: row.file_mode } : {}),
      capturedAt: row.captured_at,
    }));
  }

  /**
   * Surgical single-task CoW rollback (Theorem 3.2):
   * - Deletes newly created files (`existedBefore === false`) and prunes empty
   *   parent directories up to `workspaceRoot`.
   * - Atomically restores modified/deleted files (`existedBefore === true`)
   *   from the content-addressed blob vault along with POSIX mode bits.
   * - Never touches files outside this attempt's snapshot table.
   */
  rollbackAttempt(input: {
    runId: string;
    taskId: string;
    attempt: number;
    workspaceRoot: string;
  }): RollbackResult {
    const entries = this.listAttemptSnapshots(
      input.runId,
      input.taskId,
      input.attempt,
    );
    const restoredPaths: string[] = [];
    const deletedPaths: string[] = [];

    for (const entry of entries) {
      const { canonicalRoot, canonicalTarget } = canonicalizeWorkspacePath(
        input.workspaceRoot,
        entry.relPath,
      );
      if (!entry.existedBefore) {
        if (fs.existsSync(canonicalTarget)) {
          fs.rmSync(canonicalTarget, { force: true });
          deletedPaths.push(entry.relPath);
        }
        this.pruneEmptyParentDirs(path.dirname(canonicalTarget), canonicalRoot);
      } else {
        if (!entry.blobSha256) {
          throw new Error(
            `Missing snapshot blob digest for ${entry.relPath} (attempt ${entry.attempt})`,
          );
        }
        const blobFile = this.blobPath(input.runId, entry.blobSha256);
        if (!fs.existsSync(blobFile)) {
          throw new Error(`Missing snapshot blob file: ${blobFile}`);
        }
        const bytes = fs.readFileSync(blobFile);
        fs.mkdirSync(path.dirname(canonicalTarget), { recursive: true });
        const tmp = `${canonicalTarget}.aitl-restore-${crypto.randomBytes(5).toString("hex")}.tmp`;
        fs.writeFileSync(tmp, bytes);
        if (process.platform !== "win32" && entry.fileMode !== undefined) {
          try {
            fs.chmodSync(tmp, entry.fileMode);
          } catch {
            // Non-fatal if filesystem ignores mode bits.
          }
        }
        fs.renameSync(tmp, canonicalTarget);
        restoredPaths.push(entry.relPath);
      }
    }

    return { restoredPaths, deletedPaths };
  }

  /**
   * Compute a clean unified diff for a task attempt directly from CoW baselines,
   * working identically inside or outside a Git repository.
   */
  computeAttemptDiff(input: {
    runId: string;
    taskId: string;
    attempt: number;
    workspaceRoot: string;
    maxChars?: number;
  }): { changedFiles: string[]; diffText: string } {
    const maxChars = input.maxChars ?? 16_000;
    const entries = this.listAttemptSnapshots(
      input.runId,
      input.taskId,
      input.attempt,
    );
    if (entries.length === 0) {
      return { changedFiles: [], diffText: "(no file mutations recorded)" };
    }

    const changedFiles: string[] = [];
    const chunks: string[] = [];

    for (const entry of entries) {
      const { canonicalTarget } = canonicalizeWorkspacePath(
        input.workspaceRoot,
        entry.relPath,
      );
      const beforeText =
        entry.existedBefore && entry.blobSha256
          ? fs.readFileSync(
              this.blobPath(input.runId, entry.blobSha256),
              "utf8",
            )
          : undefined;
      const afterText = fs.existsSync(canonicalTarget)
        ? fs.readFileSync(canonicalTarget, "utf8")
        : undefined;

      if (beforeText === afterText) continue;
      changedFiles.push(entry.relPath);

      const header = [
        `--- ${entry.existedBefore ? `a/${entry.relPath}` : "/dev/null"}`,
        `+++ ${afterText !== undefined ? `b/${entry.relPath}` : "/dev/null"}`,
      ].join("\n");
      const body = formatSimpleLineDiff(beforeText ?? "", afterText ?? "");
      chunks.push(`${header}\n${body}`);
    }

    const joined = chunks.join("\n\n");
    if (!joined) {
      return { changedFiles: [], diffText: "(no net byte changes)" };
    }
    return {
      changedFiles,
      diffText:
        joined.length > maxChars
          ? `${joined.slice(0, maxChars)}\n... [truncated]`
          : joined,
    };
  }

  /** Remove all snapshot blobs and metadata for a finished run. */
  cleanupRun(runId: string): void {
    this.db
      .prepare("DELETE FROM aitl_task_snapshots WHERE run_id = ?")
      .run(runId);
    const dir = path.join(this.dataDir, "aitl", "snapshots", runId);
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race if files are locked briefly.
    }
  }

  private pruneEmptyParentDirs(startDir: string, stopRoot: string): void {
    let cur = startDir;
    while (cur !== stopRoot && cur.startsWith(stopRoot)) {
      try {
        const entries = fs.readdirSync(cur);
        if (entries.length > 0) break;
        fs.rmdirSync(cur);
        const parent = path.dirname(cur);
        if (parent === cur) break;
        cur = parent;
      } catch {
        break;
      }
    }
  }
}

function formatSimpleLineDiff(before: string, after: string): string {
  const bLines = before ? before.split(/\r?\n/) : [];
  const aLines = after ? after.split(/\r?\n/) : [];
  const out: string[] = [];
  const maxLines = Math.max(bLines.length, aLines.length);
  for (let i = 0; i < maxLines; i += 1) {
    const b = bLines[i];
    const a = aLines[i];
    if (b === a) {
      if (b !== undefined) out.push(` ${b}`);
    } else {
      if (b !== undefined) out.push(`-${b}`);
      if (a !== undefined) out.push(`+${a}`);
    }
  }
  return out.join("\n");
}
