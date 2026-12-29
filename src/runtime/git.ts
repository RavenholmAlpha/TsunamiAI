import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { RunChange } from "../shared/contracts.js";

const execFileAsync = promisify(execFile);

const ALLOWED_GIT_OVERRIDES = new Set([
  "GIT_INDEX_FILE",
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "GIT_TERMINAL_PROMPT",
]);

export function buildGitEnvironment(
  inherited: NodeJS.ProcessEnv,
  overrides: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(inherited))
    if (!/^GIT_/i.test(key)) result[key] = value;
  for (const [key, value] of Object.entries(overrides)) {
    if (!/^GIT_/i.test(key) || ALLOWED_GIT_OVERRIDES.has(key.toUpperCase()))
      result[key] = value;
  }
  // Some answers are recognized by their English text.
  result.LANGUAGE = "en";
  return result;
}

let developerGit = "";

/**
 * Apple's /usr/bin/git only starts the Git of the developer tools, which
 * doubles the time of a call. Without these tools it opens an installation
 * dialog instead, and the Host calls Git for every message.
 */
async function gitCommand(): Promise<string> {
  if (process.platform === "win32") return "git.exe";
  if (process.platform !== "darwin") return "git";
  const first = (process.env.PATH ?? "")
    .split(path.delimiter)
    .map((directory) => path.join(directory, "git"))
    .find((file) => existsSync(file));
  if (first !== "/usr/bin/git") return "git";
  if (!existsSync(developerGit)) {
    const tools = await execFileAsync("/usr/bin/xcode-select", ["-p"]);
    developerGit = path.join(tools.stdout.trim(), "usr/bin/git");
  }
  return developerGit;
}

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

/** What a restore did, or would do, to the files of a project. */
export interface SnapshotRestore {
  ok: boolean;
  message: string;
  removed: string[];
  restored: string[];
}

const unchanged = (message: string): SnapshotRestore => ({
  ok: false,
  message,
  removed: [],
  restored: [],
});

/** The library of a project, its run records and its reports stay as they are. */
const restorable = (cwd: string): string[] => [
  ".",
  ...(existsSync(path.join(cwd, "mathskill.json"))
    ? ["mathskill.json", "catalog", "sources", "data/lancedb", "runs"]
    : ["runs/reports"]
  ).map((name) => `:(exclude)${name}`),
];

export class GitService {
  async run(
    cwd: string,
    args: string[],
    timeoutMs = 120_000,
    env?: NodeJS.ProcessEnv,
  ): Promise<GitResult> {
    try {
      const result = await execFileAsync(
        await gitCommand(),
        [
          "--no-pager",
          "-c",
          "core.fsmonitor=false",
          "-c",
          "core.pager=cat",
          "-c",
          "diff.external=",
          // Otherwise a Chinese file name comes as a row of octal codes.
          "-c",
          "core.quotePath=false",
          ...args,
        ],
        {
          cwd,
          windowsHide: true,
          timeout: timeoutMs,
          maxBuffer: 8_000_000,
          env: buildGitEnvironment(process.env, env),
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
      const answered = typeof value.code === "number";
      return {
        ok: false,
        stdout: value.stdout ?? "",
        // Git may fail silently; a Git that did not start leaves only a message.
        stderr: answered
          ? (value.stderr ?? "")
          : value.stderr || value.message || String(error),
        exitCode: answered ? Number(value.code) : 1,
      };
    }
  }

  async status(cwd: string): Promise<GitResult> {
    return this.run(cwd, ["status", "--short", "--branch"]);
  }
  async diff(cwd: string, staged = false): Promise<GitResult> {
    return this.run(cwd, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      ...(staged ? ["--cached"] : []),
    ]);
  }

  /** Includes committed, staged and untracked changes without altering the real index. */
  async diffFromBaseline(
    cwd: string,
    baseline: string | undefined,
  ): Promise<GitResult & { currentTree?: string }> {
    if (!baseline || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(baseline))
      return {
        ok: false,
        stdout: "",
        stderr: "Missing or invalid worktree baseline",
        exitCode: 1,
      };
    const current = await this.worktreeTree(cwd);
    if (!current)
      return {
        ok: false,
        stdout: "",
        stderr: "Cannot capture current worktree for review",
        exitCode: 1,
      };
    const result = await this.run(cwd, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      baseline,
      current,
      "--",
    ]);
    return { ...result, currentTree: current };
  }

  async diffRevisions(
    cwd: string,
    baseline: string | undefined,
    revision: string,
  ): Promise<GitResult & { currentTree?: string }> {
    const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
    if (!baseline || !oid.test(baseline) || !oid.test(revision))
      return {
        ok: false,
        stdout: "",
        stderr: "Invalid review revision",
        exitCode: 1,
      };
    const tree = await this.run(cwd, [
      "rev-parse",
      "--verify",
      `${revision}^{tree}`,
    ]);
    if (!tree.ok) return tree;
    const currentTree = tree.stdout.trim();
    const diff = await this.run(cwd, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      baseline,
      currentTree,
      "--",
    ]);
    return { ...diff, currentTree };
  }

  async checkpoint(
    cwd: string,
    label: string,
  ): Promise<{ ok: boolean; ref?: string; message: string }> {
    const base = await this.run(cwd, ["rev-parse", "HEAD"]);
    if (!base.ok) return { ok: false, message: base.stderr };
    const patch = await this.run(cwd, [
      "diff",
      "--binary",
      "--no-color",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--output-indicator-new=+",
      "--output-indicator-old=-",
      "--output-indicator-context= ",
      "--no-ext-diff",
      "--no-textconv",
      base.stdout.trim(),
      "--",
    ]);
    if (!patch.ok)
      return {
        ok: false,
        message:
          patch.stderr.trim() || "Cannot create checkpoint: git diff failed",
      };
    const file = path.join(
      cwd,
      ".tsunami",
      "checkpoints",
      `${Date.now()}-${safeName(label)}-${randomUUID()}.patch`,
    );
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, patch.stdout, { encoding: "utf8", flag: "wx" });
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
    const [realRoot, realTarget] = await Promise.all([
      fs.realpath(root),
      fs.realpath(target),
    ]);
    const relative = path.relative(realRoot, realTarget);
    if (
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    )
      return { ok: false, message: "Checkpoint resolves outside the project" };
    if (!(await fs.stat(realTarget)).isFile())
      return { ok: false, message: "Checkpoint must be a regular file" };
    const patch = await fs.readFile(realTarget, "utf8");
    if (!patch.trim()) return { ok: true, message: "Checkpoint was empty" };
    const result = await this.run(
      cwd,
      ["apply", "--reverse", realTarget],
      120_000,
    );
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
  ): Promise<
    { ref: string; commit: string; filtersBypassed?: boolean } | undefined
  > {
    const inside = await this.run(cwd, ["rev-parse", "--is-inside-work-tree"]);
    if (!inside.ok || inside.stdout.trim() !== "true") return undefined;
    const filterConfig = await this.snapshotFilterOverrides(cwd);
    if (!filterConfig) return undefined;
    const tree = await this.worktreeTree(cwd, filterConfig);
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
    return update.ok
      ? {
          ref,
          commit: sha,
          ...(filterConfig.length ? { filtersBypassed: true } : {}),
        }
      : undefined;
  }

  /** The files of the project that restoreSnapshot would delete and rewrite. */
  async previewRestore(cwd: string, ref: string): Promise<SnapshotRestore> {
    const present = await this.worktreeTree(cwd);
    if (!present) return unchanged("Cannot read working tree");
    return this.snapshotChanges(cwd, ref, present);
  }

  /**
   * Restore the files of the project to a snapshot: files are rewritten to
   * their snapshot content, and files created after the snapshot are removed.
   * The present files are saved as another snapshot before, because they can
   * be the user's own work. Ignored files are never touched, because they were
   * never captured, nor is the rest of the repository around the project.
   */
  async restoreSnapshot(
    cwd: string,
    ref: string,
    backupLabel: string,
  ): Promise<SnapshotRestore & { backup?: string }> {
    const filters = await this.snapshotFilterOverrides(cwd);
    if (!filters)
      return unchanged(
        "Cannot safely inspect Git filters for checkpoint restore",
      );
    const backup = await this.snapshot(cwd, backupLabel);
    if (!backup)
      return unchanged(
        "Cannot save the present files first, so nothing was changed",
      );
    const changes = await this.snapshotChanges(cwd, ref, backup.commit);
    if (!changes.ok) return changes;
    for (const file of changes.removed)
      await fs.rm(path.join(cwd, file), { force: true });
    const restore = await this.run(cwd, [
      ...filters,
      ...RAW_BYTES,
      "restore",
      `--source=${ref}`,
      "--worktree",
      "--",
      ...restorable(cwd),
    ]);
    // An empty snapshot tree has nothing to restore; that is not a failure.
    if (!restore.ok && !/did not match any file/.test(restore.stderr))
      return {
        ...changes,
        ok: false,
        message: restore.stderr,
        backup: backup.ref,
      };
    return { ...changes, backup: backup.ref };
  }

  private async snapshotChanges(
    cwd: string,
    ref: string,
    present: string,
  ): Promise<SnapshotRestore> {
    if (!ref.startsWith("refs/tsunami/checkpoints/"))
      return unchanged("Not a TSUNAMI checkpoint ref");
    const diff = await this.run(cwd, [
      "diff-tree",
      "-r",
      "-z",
      "--raw",
      "--relative",
      `${ref}^{tree}`,
      `${present}^{tree}`,
      "--",
      ...restorable(cwd),
    ]);
    if (!diff.ok) return unchanged(`Checkpoint not found: ${diff.stderr}`);
    const removed: string[] = [];
    const restored: string[] = [];
    const fields = diff.stdout.split("\0");
    for (let index = 0; index + 1 < fields.length; index += 2) {
      const [before, after, , , status] = (fields[index] ?? "").split(" ");
      const file = fields[index + 1] ?? "";
      // Another repository inside the project is not part of a snapshot.
      if (before === ":160000" || after === "160000") continue;
      (status === "A" ? removed : restored).push(file);
    }
    return { ok: true, message: "Checkpoint restored", removed, restored };
  }

  /** Write the current working tree into a throwaway index and return its tree. */
  async worktreeTree(
    cwd: string,
    configuredFilters?: string[],
  ): Promise<string | undefined> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-index-"));
    const env = { GIT_INDEX_FILE: path.join(dir, "index") };
    try {
      if (process.platform !== "win32") await fs.chmod(dir, 0o700);
      // Preserve tracking information: gitignore never excludes already tracked files.
      const index = await this.run(cwd, ["rev-parse", "--git-path", "index"]);
      if (!index.ok) return undefined;
      const filterConfig =
        configuredFilters ?? (await this.snapshotFilterOverrides(cwd));
      if (!filterConfig) return undefined;
      try {
        await fs.copyFile(
          path.resolve(cwd, index.stdout.trim()),
          env.GIT_INDEX_FILE,
        );
        if (process.platform !== "win32")
          await fs.chmod(env.GIT_INDEX_FILE, 0o600);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      const first = await this.captureWorktreeTree(cwd, env, filterConfig);
      if (!first) return undefined;
      const second = await this.captureWorktreeTree(cwd, env, filterConfig);
      if (second !== first) return undefined;
      return second;
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  private async snapshotFilterOverrides(
    cwd: string,
  ): Promise<string[] | undefined> {
    const configured = await this.run(cwd, [
      "config",
      "--null",
      "--name-only",
      "--get-regexp",
      "^filter\\..*\\.(clean|process|smudge)$",
    ]);
    if (!configured.ok) {
      if (configured.exitCode === 1 && !configured.stdout && !configured.stderr)
        return [];
      return undefined;
    }
    if (configured.stdout && !configured.stdout.endsWith("\0"))
      return undefined;
    const names = new Set<string>();
    for (const key of configured.stdout.split("\0").filter(Boolean)) {
      const match = /^filter\.(.+)\.(?:clean|process|smudge)$/is.exec(key);
      if (!match?.[1]) return undefined;
      names.add(match[1]);
      if (names.size > 128) return undefined;
    }
    return [...names].flatMap((name) => [
      "-c",
      `filter.${name}.clean=`,
      "-c",
      `filter.${name}.process=`,
      "-c",
      `filter.${name}.smudge=`,
      "-c",
      `filter.${name}.required=false`,
    ]);
  }

  private async captureWorktreeTree(
    cwd: string,
    env: NodeJS.ProcessEnv,
    filterConfig: string[],
  ): Promise<string | undefined> {
    const add = await this.run(
      cwd,
      [...filterConfig, ...RAW_BYTES, "add", "-A", "--", ":/"],
      120_000,
      env,
    );
    if (!add.ok) return undefined;
    // Rehash tracked content: copied stat metadata may cache CRLF/LF-normalized blobs.
    const rehash = await this.run(
      cwd,
      [...filterConfig, ...RAW_BYTES, "add", "--renormalize", "--", ":/"],
      120_000,
      env,
    );
    if (!rehash.ok) return undefined;
    const tree = await this.run(
      cwd,
      [...filterConfig, ...RAW_BYTES, "write-tree"],
      120_000,
      env,
    );
    return tree.ok ? tree.stdout.trim() : undefined;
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
    if (!branch.trim() || branch.startsWith("-") || /[\r\n\0]/.test(branch))
      return { ok: false, conflicts: [], error: "Invalid merge branch" };
    const gitDir = await this.run(cwd, ["rev-parse", "--absolute-git-dir"]);
    if (!gitDir.ok) return { ok: false, conflicts: [], error: gitDir.stderr };
    for (const marker of [
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "rebase-merge",
      "rebase-apply",
      "sequencer",
    ]) {
      try {
        await fs.lstat(path.join(gitDir.stdout.trim(), marker));
        return {
          ok: false,
          conflicts: [],
          error:
            "An existing Git operation is in progress; resolve it before merging",
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          return {
            ok: false,
            conflicts: [],
            error: "Cannot inspect existing Git operation state",
          };
      }
    }
    const target = await this.run(cwd, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${branch}^{commit}`,
    ]);
    if (!target.ok) return { ok: false, conflicts: [], error: target.stderr };
    const targetCommit = target.stdout.trim();
    const result = await this.run(
      cwd,
      ["merge", "--no-ff", "--no-edit", targetCommit],
      120_000,
    );
    if (result.ok) return { ok: true };
    const unmerged = await this.run(cwd, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--name-only",
      "--diff-filter=U",
    ]);
    const mergeHead = await this.run(cwd, [
      "rev-parse",
      "--verify",
      "-q",
      "MERGE_HEAD",
    ]);
    let rollbackError = "";
    if (mergeHead.ok && mergeHead.stdout.trim() === targetCommit) {
      const aborted = await this.run(cwd, ["merge", "--abort"]);
      if (!aborted.ok)
        rollbackError = `\nMerge abort failed: ${aborted.stderr.trim()}`;
    }
    return {
      ok: false,
      conflicts: unmerged.stdout.split(/\r?\n/).filter(Boolean),
      error: result.stderr.trim() + rollbackError,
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
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--numstat",
      "-z",
      baseline,
      current,
    ]),
    git.run(rootPath, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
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
    GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME || "TSUNAMI",
    GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL || "tsunami@localhost",
    GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME || "TSUNAMI",
    GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL || "tsunami@localhost",
  };
}

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80) || "checkpoint";
}
