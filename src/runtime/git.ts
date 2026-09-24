import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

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
  ): Promise<GitResult> {
    try {
      const result = await execFileAsync(
        process.platform === "win32" ? "git.exe" : "git",
        args,
        { cwd, windowsHide: true, timeout: timeoutMs, maxBuffer: 8_000_000 },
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

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80) || "checkpoint";
}
