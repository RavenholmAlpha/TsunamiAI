import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { RunChange } from "../shared/contracts.js";
import { GitService } from "./git.js";

export type WorkspaceFileSnapshot = Map<
  string,
  { size: number; mtimeMs: number }
>;

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".tsunami",
  "dist",
  "dist-electron",
  "dist-renderer",
  "dist-python",
  "runs",
]);

const MAX_FILES = 4_000;

/**
 * Deterministic workspace digest that works for BOTH Git repositories
 * (delegating to `git.worktreeTree`) AND non-Git scientific research folders
 * (falling back to a content-metadata tree hash excluding generated caches/runs).
 */
export async function computeWorkspaceDigest(
  rootPath: string,
  git: GitService = new GitService(),
): Promise<string | undefined> {
  const gitTree = await git.worktreeTree(rootPath).catch(() => undefined);
  if (gitTree) return gitTree;

  try {
    const resolvedRoot = path.resolve(rootPath);
    const stat = await fs.stat(resolvedRoot);
    if (!stat.isDirectory()) return undefined;
    const entries: string[] = [];
    await walkDir(resolvedRoot, resolvedRoot, entries);
    entries.sort();
    const hash = crypto
      .createHash("sha256")
      .update(entries.join("\n"), "utf8")
      .digest("hex");
    return `fs:${hash}`;
  } catch {
    return undefined;
  }
}

/**
 * Capture a lightweight non-Git snapshot of files under a research folder
 * so RunChanges and scratch sub-agents can report exact added/modified/deleted files.
 */
export async function captureWorkspaceSnapshot(
  rootPath: string,
): Promise<WorkspaceFileSnapshot> {
  const snapshot: WorkspaceFileSnapshot = new Map();
  try {
    const resolvedRoot = path.resolve(rootPath);
    const stat = await fs.stat(resolvedRoot);
    if (!stat.isDirectory()) return snapshot;
    const entries: string[] = [];
    await walkDir(resolvedRoot, resolvedRoot, entries, snapshot);
  } catch {
    /* ignore missing directory */
  }
  return snapshot;
}

export function diffWorkspaceSnapshots(
  before: WorkspaceFileSnapshot,
  after: WorkspaceFileSnapshot,
): RunChange[] {
  const changes: RunChange[] = [];
  for (const [filePath, curr] of after.entries()) {
    const prev = before.get(filePath);
    if (!prev) {
      changes.push({
        path: filePath,
        status: "added",
        added: Math.max(1, Math.round(curr.size / 40)),
        removed: 0,
      });
    } else if (prev.size !== curr.size || prev.mtimeMs !== curr.mtimeMs) {
      changes.push({
        path: filePath,
        status: "modified",
        added: Math.max(0, Math.round((curr.size - prev.size) / 40)),
        removed: Math.max(0, Math.round((prev.size - curr.size) / 40)),
      });
    }
  }
  for (const [filePath, prev] of before.entries()) {
    if (!after.has(filePath)) {
      changes.push({
        path: filePath,
        status: "deleted",
        added: 0,
        removed: Math.max(1, Math.round(prev.size / 40)),
      });
    }
  }
  changes.sort((a, b) => a.path.localeCompare(b.path));
  return changes;
}

async function walkDir(
  root: string,
  current: string,
  out: string[],
  snapshot?: WorkspaceFileSnapshot,
): Promise<void> {
  if (out.length >= MAX_FILES) return;
  const items = await fs.readdir(current, { withFileTypes: true });
  items.sort((a, b) => a.name.localeCompare(b.name));
  for (const item of items) {
    if (out.length >= MAX_FILES) return;
    if (item.isSymbolicLink()) continue;
    const full = path.join(current, item.name);
    const rel = path.relative(root, full).replace(/\\/g, "/");
    if (item.isDirectory()) {
      if (
        IGNORED_DIRS.has(item.name) ||
        rel === "data/lancedb" ||
        rel.startsWith("data/lancedb/")
      ) {
        continue;
      }
      await walkDir(root, full, out, snapshot);
    } else if (item.isFile()) {
      if (
        item.name === ".mathskill.lock" ||
        item.name === ".manifest-state.json"
      )
        continue;
      const st = await fs.stat(full).catch(() => undefined);
      if (!st) continue;
      const mtimeMs = Math.trunc(st.mtimeMs);
      out.push(`${rel}:${st.size}:${mtimeMs}`);
      snapshot?.set(rel, { size: st.size, mtimeMs });
    }
  }
}
