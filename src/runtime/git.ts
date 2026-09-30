import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { RunChange } from "../shared/contracts.js";

const execFileAsync = promisify(execFile);

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
}
export interface WorktreeInfo {
  path: string;
  branch?: string;
  baseRevision?: string;
  createdAt: string;
}

export class GitService {
  async run(
    cwd: string,
    args: string[],
    timeoutMs = 120_000,
    env?: NodeJS.ProcessEnv,
  ): Promise<GitResult> {
    try {
      const result = await execFileAsync(
        process.platform === "win32" ? "git.exe" : "git",
        args,
        {
          cwd,
          windowsHide: true,
          timeout: timeoutMs,
          maxBuffer: 8_000_000,
          ...(env ? { env: { ...process.env, ...env } } : {}),
        },
      );
      return {
        ok: true,
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: 0,
      };
    } catch (error) {
      const value = error as {
        stdout?: string;
        stderr?: string;
        code?: number | string;
        message?: string;
      };
      return {
        ok: false,
        stdout: value.stdout ?? "",
        stderr: value.stderr ?? value.message ?? String(error),
        exitCode: typeof value.code === "number" ? value.code : 1,
      };
    }
  }

  async status(cwd: string): Promise<GitResult> {
    return this.run(cwd, ["status", "--short", "--branch"]);
  }
  async diff(cwd: string, staged = false): Promise<GitResult> {
    return this.run(cwd, staged ? ["diff", "--cached"] : ["diff"]);
  }

  async checkpoint(
    cwd: string,
    label: string,
  ): Promise<{ ok: boolean; ref?: string; message: string }> {
    const base = await this.run(cwd, ["rev-parse", "HEAD"]);
    if (!base.ok) return { ok: false, message: base.stderr };
    const patch = await this.run(cwd, ["diff", "HEAD"]);
    const file = path.join(
      cwd,
      ".tsunami",
      "checkpoints",
      `${Date.now()}-${safeName(label)}.patch`,
    );
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, patch.stdout, "utf8");
    return { ok: true, ref: base.stdout.trim(), message: file };
  }

  async revertCheckpoint(
    cwd: string,
    checkpointPath: string,
  ): Promise<{ ok: boolean; message: string }> {
    const target = path.resolve(checkpointPath);
    const root = path.resolve(cwd);
    if (!target.startsWith(`${root}${path.sep}`))
      return { ok: false, message: "Checkpoint is outside the project" };
    const patch = await fs.readFile(target, "utf8");
    if (!patch.trim()) return { ok: true, message: "Checkpoint was empty" };
    const result = await this.run(cwd, ["apply", "--reverse", target], 120_000);
    return result.ok
      ? { ok: true, message: "Checkpoint reverse applied" }
      : { ok: false, message: result.stderr };
  }

  /**
   * Snapshot the whole working tree (tracked and untracked, minus ignored
   * files) as a commit object under refs/tsunami/checkpoints/. A temporary
   * index is used, so neither the user's index nor their files change, and an
   * unborn HEAD still snapshots. Returns undefined outside a git work tree.
   */
  async snapshot(
    cwd: string,
    label: string,
  ): Promise<{ ref: string; commit: string } | undefined> {
    const inside = await this.run(cwd, ["rev-parse", "--is-inside-work-tree"]);
    if (!inside.ok || inside.stdout.trim() !== "true") return undefined;
    const tree = await this.worktreeTree(cwd);
    if (!tree) return undefined;
    const head = await this.run(cwd, ["rev-parse", "--verify", "-q", "HEAD"]);
    const parent = head.ok ? head.stdout.trim() : "";
    const commit = await this.run(
      cwd,
      [
        "commit-tree",
        tree,
        ...(parent ? ["-p", parent] : []),
        "-m",
        `tsunami checkpoint: ${label}`,
      ],
      120_000,
      identityEnv(),
    );
    if (!commit.ok) return undefined;
    const sha = commit.stdout.trim();
    const ref = `refs/tsunami/checkpoints/${safeName(label)}`;
    const update = await this.run(cwd, ["update-ref", ref, sha]);
    return update.ok ? { ref, commit: sha } : undefined;
  }

  /**
   * Restore the working tree to a snapshot: files are rewritten to their
   * snapshot content, and files created after the snapshot are removed.
   * Ignored files are never touched, because they were never captured.
   */
  async restoreSnapshot(
    cwd: string,
    ref: string,
  ): Promise<{ ok: boolean; message: string; removed: string[] }> {
    if (!ref.startsWith("refs/tsunami/checkpoints/"))
      return {
        ok: false,
        message: "Not a TSUNAMI checkpoint ref",
        removed: [],
      };
    const target = await this.run(cwd, [
      "rev-parse",
      "--verify",
      "-q",
      `${ref}^{tree}`,
    ]);
    if (!target.ok)
      return { ok: false, message: "Checkpoint not found", removed: [] };
    const current = await this.worktreeTree(cwd);
    if (!current)
      return { ok: false, message: "Cannot read working tree", removed: [] };
    const added = await this.run(cwd, [
      "diff-tree",
      "-r",
      "-z",
      "--name-only",
      "--diff-filter=A",
      target.stdout.trim(),
      current,
    ]);
    if (!added.ok) return { ok: false, message: added.stderr, removed: [] };
    const removed = added.stdout.split("\0").filter(Boolean);
    const root = path.resolve(cwd);
    for (const file of removed) {
      const absolute = path.resolve(root, file);
      if (!absolute.startsWith(`${root}${path.sep}`)) continue;
      await fs.rm(absolute, { force: true });
    }
    const restore = await this.run(cwd, [
      ...RAW_BYTES,
      "restore",
      `--source=${ref}`,
      "--worktree",
      "--",
      ":/",
    ]);
    // An empty snapshot tree has nothing to restore; that is not a failure.
    if (!restore.ok && !/did not match any file/.test(restore.stderr))
      return { ok: false, message: restore.stderr, removed };
    return { ok: true, message: "Checkpoint restored", removed };
  }

  /** Write the current working tree into a throwaway index and return its tree. */
  async worktreeTree(cwd: string): Promise<string | undefined> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-index-"));
    const env = { GIT_INDEX_FILE: path.join(dir, "index") };
    try {
      const add = await this.run(
        cwd,
        [...RAW_BYTES, "add", "-A", "--", ":/"],
        120_000,
        env,
      );
      if (!add.ok) return undefined;
      const tree = await this.run(cwd, ["write-tree"], 120_000, env);
      return tree.ok ? tree.stdout.trim() : undefined;
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  async createWorktree(
    cwd: string,
    targetPath: string,
    branch?: string,
    baseRevision = "HEAD",
  ): Promise<WorktreeInfo> {
    const absolute = path.resolve(targetPath);
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    const args = branch
      ? ["worktree", "add", "-b", branch, absolute, baseRevision]
      : ["worktree", "add", "--detach", absolute, baseRevision];
    const result = await this.run(cwd, args, 120_000);
    if (!result.ok) throw new Error(result.stderr || "git worktree add failed");
    return {
      path: absolute,
      ...(branch ? { branch } : {}),
      baseRevision,
      createdAt: new Date().toISOString(),
    };
  }

  async isClean(cwd: string): Promise<boolean> {
    const result = await this.run(cwd, ["status", "--porcelain"]);
    return result.ok && result.stdout.trim() === "";
  }

  /** Merge a branch; on conflict the merge is aborted and files reported. */
  async merge(
    cwd: string,
    branch: string,
  ): Promise<{ ok: true } | { ok: false; conflicts: string[]; error: string }> {
    const result = await this.run(
      cwd,
      ["merge", "--no-ff", "--no-edit", branch],
      120_000,
    );
    if (result.ok) return { ok: true };
    const unmerged = await this.run(cwd, [
      "diff",
      "--name-only",
      "--diff-filter=U",
    ]);
    await this.run(cwd, ["merge", "--abort"]);
    return {
      ok: false,
      conflicts: unmerged.stdout.split(/\r?\n/).filter(Boolean),
      error: result.stderr.trim(),
    };
  }

  async deleteBranch(cwd: string, branch: string): Promise<GitResult> {
    return this.run(cwd, ["branch", "-D", branch]);
  }

  async removeWorktree(
    cwd: string,
    targetPath: string,
    force = false,
  ): Promise<GitResult> {
    return this.run(
      cwd,
      [
        "worktree",
        "remove",
        ...(force ? ["--force"] : []),
        path.resolve(targetPath),
      ],
      120_000,
    );
  }
}

/** Capture the current working tree, including staged and untracked files, without touching the user's index. */
export async function captureRunBaseline(
  rootPath: string,
  git = new GitService(),
): Promise<string | undefined> {
  const inside = await git.run(rootPath, [
    "rev-parse",
    "--is-inside-work-tree",
  ]);
  return inside.ok && inside.stdout.trim() === "true"
    ? git.worktreeTree(rootPath)
    : undefined;
}

export async function collectRunChanges(
  rootPath: string,
  baseline: string | undefined,
  git = new GitService(),
): Promise<RunChange[]> {
  if (!baseline) return [];
  const current = await git.worktreeTree(rootPath);
  if (!current) return [];
  const [numstat, names, untracked] = await Promise.all([
    git.run(rootPath, [
      "diff",
      "--no-renames",
      "--numstat",
      "-z",
      baseline,
      current,
    ]),
    git.run(rootPath, [
      "diff",
      "--no-renames",
      "--name-status",
      "-z",
      baseline,
      current,
    ]),
    git.run(rootPath, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  if (!numstat.ok || !names.ok || !untracked.ok) return [];
  const statuses = new Map<string, RunChange["status"]>();
  const statusParts = names.stdout.split("\0");
  for (let i = 0; i + 1 < statusParts.length; i += 2) {
    const code = statusParts[i];
    const file = statusParts[i + 1];
    if (file)
      statuses.set(
        file,
        code === "A" ? "added" : code === "D" ? "deleted" : "modified",
      );
  }
  const untrackedPaths = new Set(untracked.stdout.split("\0").filter(Boolean));
  const changes: RunChange[] = [];
  for (const part of numstat.stdout.split("\0")) {
    if (!part || changes.length >= 500) continue;
    const first = part.indexOf("\t");
    const second = part.indexOf("\t", first + 1);
    if (first < 0 || second < 0) continue;
    const file = part.slice(second + 1);
    const status = statuses.get(file);
    if (!status) continue;
    changes.push({
      path: file.replaceAll("\\", "/"),
      status: untrackedPaths.has(file) ? "untracked" : status,
      added: Number(part.slice(0, first)) || 0,
      removed: Number(part.slice(first + 1, second)) || 0,
    });
  }
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Snapshots are byte-for-byte backups, so autocrlf must not normalise line
 * endings on the way in or convert them on the way out.
 */
const RAW_BYTES = ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false"];

/** commit-tree needs an identity; fall back when the user has none configured. */
function identityEnv(): NodeJS.ProcessEnv {
  return {
    GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME ?? "TSUNAMI",
    GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL ?? "tsunami@localhost",
    GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME ?? "TSUNAMI",
    GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL ?? "tsunami@localhost",
  };
}

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80) || "checkpoint";
}
