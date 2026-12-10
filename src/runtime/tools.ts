import { spawn } from "node:child_process";
import fsSync, { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { PermissionMode } from "../shared/contracts.js";
import { scrubbedEnv } from "./child-environment.js";
import {
  processTreeSpawnOptions,
  terminateProcessTree,
} from "./process-tree.js";
import type { ToolSchema } from "./providers.js";

export const MAX_SHELL_OUTPUT_BYTES = 1024 * 1024;
export const MAX_FILE_TOOL_ENTRIES = 5_000;
export const MAX_FILE_TOOL_OUTPUT_BYTES = 1024 * 1024;
export const MAX_READ_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_SEARCH_FILE_BYTES = 1024 * 1024;
export const MAX_SEARCH_TOTAL_BYTES = 32 * 1024 * 1024;
export const MAX_FILE_TOOL_DEPTH = 8;

export const TOOL_SCHEMAS: ToolSchema[] = [
  {
    name: "read_file",
    description: "Read a UTF-8 text file with line numbers.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        startLine: { type: "number" },
        endLine: { type: "number" },
      },
      required: ["path"],
    },
  },
  {
    name: "write_file",
    description: "Create or replace a UTF-8 text file.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"],
    },
  },
  {
    name: "list_files",
    description: "List files under a project directory.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, depth: { type: "number" } },
      required: [],
    },
  },
  {
    name: "search_files",
    description: "Search text in project files.",
    parameters: {
      type: "object",
      properties: { query: { type: "string" }, path: { type: "string" } },
      required: ["query"],
    },
  },
  {
    name: "run_command",
    description: "Run a PowerShell command in the project directory.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string" },
        timeoutMs: { type: "number" },
      },
      required: ["command"],
    },
  },
  {
    name: "git_status",
    description: "Show git status for the project.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "git_diff",
    description: "Show the current git diff.",
    parameters: {
      type: "object",
      properties: { staged: { type: "boolean" } },
      required: [],
    },
  },
];

export interface ToolContext {
  cwd: string;
  permissionMode: PermissionMode;
  requestApproval: (input: {
    tool: string;
    args: Record<string, unknown>;
    risk: string;
  }) => Promise<boolean>;
  signal: AbortSignal;
  onOutput?: (text: string) => void;
}

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  context: ToolContext,
): Promise<{
  text: string;
  state: "succeeded" | "failed" | "cancelled";
  exitCode?: number;
}> {
  try {
    if (context.signal.aborted)
      return { text: "Tool cancelled before start", state: "cancelled" };
    const needsApproval =
      context.permissionMode === "ask" &&
      ["write_file", "run_command"].includes(name);
    if (needsApproval) {
      const approved = await new Promise<boolean>((resolve, reject) => {
        const onAbort = () => {
          context.signal.removeEventListener("abort", onAbort);
          resolve(false);
        };
        context.signal.addEventListener("abort", onAbort, { once: true });
        if (context.signal.aborted) {
          onAbort();
          return;
        }
        Promise.resolve()
          .then(() =>
            context.signal.aborted
              ? false
              : context.requestApproval({
                  tool: name,
                  args,
                  risk:
                    name === "run_command"
                      ? "This command can change files or run external programs."
                      : "This writes a file in the project.",
                }),
          )
          .then(
            (decision) => {
              context.signal.removeEventListener("abort", onAbort);
              resolve(decision);
            },
            (error) => {
              context.signal.removeEventListener("abort", onAbort);
              reject(error);
            },
          );
      });
      if (context.signal.aborted)
        return { text: "Tool cancelled before execution", state: "cancelled" };
      if (!approved)
        return { text: "User denied this operation.", state: "cancelled" };
    }
    if (context.signal.aborted)
      return { text: "Tool cancelled before execution", state: "cancelled" };
    if (name === "read_file")
      return {
        text: await readFile(
          context.cwd,
          stringArg(args, "path"),
          numberArg(args, "startLine"),
          numberArg(args, "endLine"),
          context.signal,
        ),
        state: "succeeded",
      };
    if (name === "write_file")
      return {
        text: await writeFile(
          context.cwd,
          stringArg(args, "path"),
          stringArg(args, "content"),
          context.signal,
        ),
        state: "succeeded",
      };
    if (name === "list_files")
      return {
        text: await listFiles(
          context.cwd,
          stringArg(args, "path", "."),
          numberArg(args, "depth") ?? 2,
          context.signal,
        ),
        state: "succeeded",
      };
    if (name === "search_files")
      return {
        text: await searchFiles(
          context.cwd,
          stringArg(args, "query"),
          stringArg(args, "path", "."),
          context.signal,
        ),
        state: "succeeded",
      };
    if (name === "run_command")
      return await runPowerShell(
        context.cwd,
        stringArg(args, "command"),
        Math.min(Math.max(numberArg(args, "timeoutMs") ?? 120_000, 1), 600_000),
        context.signal,
        context.onOutput,
      );
    if (name === "git_status")
      return await runPowerShell(
        context.cwd,
        "git status --short --branch",
        30_000,
        context.signal,
        context.onOutput,
      );
    if (name === "git_diff")
      return await runPowerShell(
        context.cwd,
        args.staged ? "git diff --cached" : "git diff",
        30_000,
        context.signal,
        context.onOutput,
      );
    return { text: `Unknown tool: ${name}`, state: "failed" };
  } catch (error) {
    return {
      text: error instanceof Error ? error.message : String(error),
      state: context.signal.aborted ? "cancelled" : "failed",
    };
  }
}

async function readFile(
  cwd: string,
  relative: string,
  start: number | undefined,
  end: number | undefined,
  signal: AbortSignal,
): Promise<string> {
  const target = await resolveRealInside(cwd, resolveInside(cwd, relative));
  const stat = await fs.stat(target);
  if (!stat.isFile())
    throw new Error("read_file target must be a regular file");
  if (stat.size > MAX_READ_FILE_BYTES)
    throw new Error("read_file exceeds the 4 MiB input limit");
  signal.throwIfAborted();
  const handle = await fs.open(target, "r");
  let content: string;
  try {
    if (!(await handle.stat()).isFile())
      throw new Error("read_file target must be a regular file");
    const buffer = Buffer.alloc(MAX_READ_FILE_BYTES + 1);
    let used = 0;
    while (used < buffer.length) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(
        buffer,
        used,
        buffer.length - used,
        null,
      );
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used > MAX_READ_FILE_BYTES)
      throw new Error("read_file exceeds the 4 MiB input limit");
    content = buffer.subarray(0, used).toString("utf8");
  } finally {
    await handle.close();
  }
  signal.throwIfAborted();
  const lines = content.split(/\r?\n/);
  const from = Math.max(1, Math.trunc(start ?? 1));
  const to = Math.min(
    lines.length,
    Math.trunc(end ?? Math.min(lines.length, from + 399)),
  );
  const output: string[] = [];
  let outputBytes = 0;
  for (let index = from - 1; index < to; index++) {
    const line = `${index + 1}: ${lines[index]}`;
    const lineBytes = Buffer.byteLength(line, "utf8") + (output.length ? 1 : 0);
    if (outputBytes + lineBytes > MAX_FILE_TOOL_OUTPUT_BYTES) {
      output.push("[read output truncated by safety limits]");
      break;
    }
    output.push(line);
    outputBytes += lineBytes;
  }
  return output.join("\n");
}

async function writeFile(
  cwd: string,
  relative: string,
  content: string,
  signal: AbortSignal,
): Promise<string> {
  const target = resolveInside(cwd, relative);
  const parent = path.dirname(target);
  await assertNearestExistingInside(cwd, parent);
  signal.throwIfAborted();
  await fs.mkdir(parent, { recursive: true });
  const parentReal = await resolveRealInside(cwd, parent);
  const canonicalTarget = path.join(parentReal, path.basename(target));
  try {
    const existing = await fs.lstat(canonicalTarget);
    if (!existing.isFile())
      throw new Error(
        "write_file target must be a regular file, not a link or special file",
      );
    await resolveRealInside(cwd, canonicalTarget);
    signal.throwIfAborted();
    if (process.platform === "win32") {
      await fs.writeFile(canonicalTarget, content, "utf8");
    } else {
      const handle = await fs.open(
        canonicalTarget,
        fsConstants.O_WRONLY | fsConstants.O_TRUNC | fsConstants.O_NOFOLLOW,
      );
      try {
        await handle.writeFile(content, "utf8");
      } finally {
        await handle.close();
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    signal.throwIfAborted();
    const noFollow = process.platform === "win32" ? 0 : fsConstants.O_NOFOLLOW;
    const handle = await fs.open(
      canonicalTarget,
      fsConstants.O_WRONLY |
        fsConstants.O_CREAT |
        fsConstants.O_EXCL |
        noFollow,
      0o666,
    );
    try {
      await handle.writeFile(content, "utf8");
    } finally {
      await handle.close();
    }
  }
  return `Wrote ${path.relative(cwd, target)} (${Buffer.byteLength(content, "utf8")} bytes)`;
}

async function listFiles(
  cwd: string,
  relative: string,
  depth: number,
  signal: AbortSignal,
): Promise<string> {
  const logicalRoot = resolveInside(cwd, relative);
  const root = await resolveRealInside(cwd, logicalRoot);
  const requestedDepth = Number.isFinite(depth) ? Math.floor(depth) : 2;
  const safeDepth = Math.min(Math.max(requestedDepth, 0), MAX_FILE_TOOL_DEPTH);
  const entries: string[] = [];
  let entryCount = 0;
  let outputBytes = 0;
  let skippedExternal = false;
  const depthClamped = requestedDepth > MAX_FILE_TOOL_DEPTH;
  let truncated = false;
  const ancestors = new Set<string>([root]);
  const visit = async (
    dir: string,
    logicalDir: string,
    level: number,
  ): Promise<void> => {
    if (truncated || level > safeDepth) return;
    const directory = await fs.opendir(dir);
    for await (const item of directory) {
      signal.throwIfAborted();
      if (truncated) return;
      if ([".git", "node_modules", "dist", "build"].includes(item.name))
        continue;
      if (++entryCount > MAX_FILE_TOOL_ENTRIES) {
        truncated = true;
        return;
      }
      const absolute = path.join(dir, item.name);
      const logical = path.join(logicalDir, item.name);
      let real: string;
      try {
        real = await resolveRealInside(cwd, absolute);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ERR_WORKSPACE_ESCAPE")
          skippedExternal = true;
        continue;
      }
      const stat = await fs.stat(real).catch(() => undefined);
      if (!stat) continue;
      const line = `${"  ".repeat(level)}${stat.isDirectory() ? "▸" : "·"} ${path.relative(cwd, logical)}`;
      const lineBytes =
        Buffer.byteLength(line, "utf8") + (entries.length ? 1 : 0);
      if (outputBytes + lineBytes > MAX_FILE_TOOL_OUTPUT_BYTES) {
        truncated = true;
        return;
      }
      entries.push(line);
      outputBytes += lineBytes;
      if (stat.isDirectory() && level < safeDepth && !ancestors.has(real)) {
        ancestors.add(real);
        await visit(real, logical, level + 1);
        ancestors.delete(real);
      }
    }
  };
  await visit(root, logicalRoot, 0);
  signal.throwIfAborted();
  if (!entries.length && !truncated && !depthClamped && !skippedExternal)
    return "(empty)";
  const marker =
    truncated || depthClamped
      ? "\n[listing truncated by safety limits]"
      : skippedExternal
        ? "\n[external links skipped]"
        : "";
  return `${entries.join("\n")}${marker}`;
}

async function searchFiles(
  cwd: string,
  query: string,
  relative: string,
  signal: AbortSignal,
): Promise<string> {
  const logicalRoot = resolveInside(cwd, relative);
  const root = await resolveRealInside(cwd, logicalRoot);
  const hits: string[] = [];
  let entriesScanned = 0;
  let bytesRead = 0;
  let outputBytes = 0;
  let truncated = false;
  let skippedOversized = false;
  let skippedExternal = false;
  let skippedDepth = false;
  const ancestors = new Set<string>([root]);
  const visit = async (
    dir: string,
    logicalDir: string,
    depth: number,
  ): Promise<void> => {
    if (truncated) return;
    if (depth > MAX_FILE_TOOL_DEPTH) {
      skippedDepth = true;
      return;
    }
    const directory = await fs.opendir(dir);
    for await (const item of directory) {
      signal.throwIfAborted();
      if (truncated) return;
      if ([".git", "node_modules", "dist", "build"].includes(item.name))
        continue;
      if (++entriesScanned > MAX_FILE_TOOL_ENTRIES) {
        truncated = true;
        return;
      }
      const absolute = path.join(dir, item.name);
      const logical = path.join(logicalDir, item.name);
      let realFile: string;
      try {
        realFile = await resolveRealInside(cwd, absolute);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ERR_WORKSPACE_ESCAPE")
          skippedExternal = true;
        continue;
      }
      const stat = await fs.stat(realFile).catch(() => undefined);
      if (!stat) continue;
      if (stat.isDirectory()) {
        if (!ancestors.has(realFile)) {
          ancestors.add(realFile);
          await visit(realFile, logical, depth + 1);
          ancestors.delete(realFile);
        }
        continue;
      }
      if (stat.size > MAX_SEARCH_FILE_BYTES) {
        skippedOversized = true;
        continue;
      }
      if (bytesRead + stat.size > MAX_SEARCH_TOTAL_BYTES) {
        truncated = true;
        return;
      }
      if (!stat.isFile()) continue;
      try {
        const handle = await fs.open(realFile, "r");
        let content: string;
        try {
          if (!(await handle.stat()).isFile()) continue;
          const limit = Math.min(
            MAX_SEARCH_FILE_BYTES,
            MAX_SEARCH_TOTAL_BYTES - bytesRead,
          );
          const buffer = Buffer.alloc(limit + 1);
          let used = 0;
          while (used < buffer.length) {
            signal.throwIfAborted();
            const result = await handle.read(
              buffer,
              used,
              buffer.length - used,
              null,
            );
            if (!result.bytesRead) break;
            used += result.bytesRead;
          }
          bytesRead += used;
          if (bytesRead > MAX_SEARCH_TOTAL_BYTES) {
            truncated = true;
            return;
          }
          if (used > MAX_SEARCH_FILE_BYTES) {
            skippedOversized = true;
            continue;
          }
          content = buffer.subarray(0, used).toString("utf8");
        } finally {
          await handle.close();
        }
        const lines = content.split(/\r?\n/);
        for (let index = 0; index < lines.length; index++) {
          const line = lines[index] ?? "";
          if (!line.toLowerCase().includes(query.toLowerCase())) continue;
          if (hits.length >= 120) {
            truncated = true;
            return;
          }
          const hit = `${path.relative(cwd, logical)}:${index + 1}: ${line.trim().slice(0, 240)}`;
          const hitBytes =
            Buffer.byteLength(hit, "utf8") + (hits.length ? 1 : 0);
          if (outputBytes + hitBytes > MAX_FILE_TOOL_OUTPUT_BYTES) {
            truncated = true;
            return;
          }
          hits.push(hit);
          outputBytes += hitBytes;
        }
      } catch {
        signal.throwIfAborted();
        /* binary, unreadable, or changed while scanning */
      }
    }
  };
  await visit(root, logicalRoot, 0);
  signal.throwIfAborted();
  if (
    !hits.length &&
    !truncated &&
    !skippedOversized &&
    !skippedExternal &&
    !skippedDepth
  )
    return "No matches.";
  const marker =
    truncated || skippedOversized || skippedDepth
      ? "\n[search truncated by safety limits]"
      : skippedExternal
        ? "\n[external links skipped]"
        : "";
  return `${hits.join("\n")}${marker}`;
}

async function runPowerShell(
  cwd: string,
  command: string,
  timeoutMs: number,
  signal: AbortSignal,
  onOutput?: (text: string) => void,
): Promise<{
  text: string;
  state: "succeeded" | "failed" | "cancelled";
  exitCode?: number;
}> {
  const executable =
    process.platform === "win32"
      ? fsSync.existsSync("C:\\Program Files\\PowerShell\\7\\pwsh.exe")
        ? "C:\\Program Files\\PowerShell\\7\\pwsh.exe"
        : "powershell.exe"
      : "sh";
  const args =
    process.platform === "win32"
      ? [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          command,
        ]
      : ["-lc", command];
  return new Promise((resolve) => {
    const child = spawn(executable, args, {
      cwd,
      windowsHide: true,
      env: scrubbedEnv(process.env),
      ...processTreeSpawnOptions(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let outputBytes = 0;
    let streamedBytes = 0;
    let outputTruncated = false;
    let truncationNotified = false;
    let settled = false;
    const finish = (value: {
      text: string;
      state: "succeeded" | "failed" | "cancelled";
      exitCode?: number;
    }) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    const killTree = () => terminateProcessTree(child);
    const timer = setTimeout(() => {
      killTree();
      finish({
        text: `${output}${outputTruncated ? "\n[shell output truncated at 1 MiB]" : ""}\nTimed out after ${timeoutMs}ms`,
        state: "failed",
      });
    }, timeoutMs);
    const append = (chunk: Buffer) => {
      const value = chunk.toString("utf8");
      if (!value) return;
      if (!outputTruncated) {
        const kept = utf8Suffix(value, MAX_SHELL_OUTPUT_BYTES - outputBytes);
        output += kept;
        outputBytes += Buffer.byteLength(kept, "utf8");
        if (kept.length < value.length) outputTruncated = true;
      } else outputTruncated = true;

      if (streamedBytes < MAX_SHELL_OUTPUT_BYTES) {
        const streamPart = utf8Prefix(
          value,
          MAX_SHELL_OUTPUT_BYTES - streamedBytes,
        );
        if (streamPart) {
          onOutput?.(streamPart);
          streamedBytes += Buffer.byteLength(streamPart, "utf8");
        }
      }
      if (outputTruncated && !truncationNotified) {
        truncationNotified = true;
        onOutput?.("[shell output truncated]\n");
      }
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const onAbort = () => {
      killTree();
      finish({
        text: `${output}${outputTruncated ? "\n[shell output truncated at 1 MiB]" : ""}\nCancelled`,
        state: "cancelled",
      });
    };
    signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", (error) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      finish({ text: error.message, state: "failed" });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      finish({
        text: output.trim()
          ? `${output.trim()}${outputTruncated ? "\n[shell output truncated at 1 MiB]" : ""}`
          : `(exit ${code ?? "unknown"})`,
        state: code === 0 ? "succeeded" : "failed",
        exitCode: code ?? undefined,
      });
    });
  });
}

function utf8Prefix(value: string, maxBytes: number): string {
  let bytes = 0;
  let end = 0;
  for (const character of value) {
    const size = Buffer.byteLength(character, "utf8");
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += character.length;
  }
  return value.slice(0, end);
}

function utf8Suffix(value: string, maxBytes: number): string {
  let bytes = 0;
  let start = value.length;
  for (let index = value.length; index > 0; ) {
    let begin = index - 1;
    const last = value.charCodeAt(begin);
    if (last >= 0xdc00 && last <= 0xdfff && begin > 0) {
      const previous = value.charCodeAt(begin - 1);
      if (previous >= 0xd800 && previous <= 0xdbff) begin--;
    }
    const character = value.slice(begin, index);
    const size = Buffer.byteLength(character, "utf8");
    if (bytes + size > maxBytes) break;
    bytes += size;
    start = begin;
    index = begin;
  }
  return value.slice(start);
}

function resolveInside(cwd: string, relative: string): string {
  const target = path.resolve(cwd, relative);
  const root = path.resolve(cwd);
  if (target !== root && !target.startsWith(`${root}${path.sep}`))
    throw new Error("Path is outside the project workspace");
  return target;
}

async function resolveRealInside(cwd: string, target: string): Promise<string> {
  const [rootReal, targetReal] = await Promise.all([
    fs.realpath(cwd),
    fs.realpath(target),
  ]);
  if (!isPathInside(rootReal, targetReal)) {
    const error = new Error("Path resolves outside the project workspace");
    (error as NodeJS.ErrnoException).code = "ERR_WORKSPACE_ESCAPE";
    throw error;
  }
  return targetReal;
}

async function assertNearestExistingInside(
  cwd: string,
  target: string,
): Promise<void> {
  const rootReal = await fs.realpath(cwd);
  let candidate = target;
  while (true) {
    try {
      const stat = await fs.lstat(candidate);
      let real: string;
      try {
        real = await fs.realpath(candidate);
      } catch (error) {
        if (stat.isSymbolicLink())
          throw new Error("Cannot write through a dangling symbolic-link path");
        throw error;
      }
      if (!isPathInside(rootReal, real))
        throw new Error("Path resolves outside the project workspace");
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      const parent = path.dirname(candidate);
      if (parent === candidate)
        throw new Error("Cannot resolve a safe workspace parent directory");
      candidate = parent;
    }
  }
}

function isPathInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}
function stringArg(
  args: Record<string, unknown>,
  key: string,
  fallback?: string,
): string {
  const value = args[key];
  if (typeof value === "string" && value.length > 0) return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing argument: ${key}`);
}
function numberArg(
  args: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = args[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}
