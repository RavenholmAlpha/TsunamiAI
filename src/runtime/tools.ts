import { spawn } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { PermissionMode } from "../shared/contracts.js";
import type { ToolSchema } from "./providers.js";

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
      const approved = await context.requestApproval({
        tool: name,
        args,
        risk:
          name === "run_command"
            ? "This command can change files or run external programs."
            : "This writes a file in the project.",
      });
      if (!approved)
        return { text: "User denied this operation.", state: "cancelled" };
    }
    if (name === "read_file")
      return {
        text: await readFile(
          context.cwd,
          stringArg(args, "path"),
          numberArg(args, "startLine"),
          numberArg(args, "endLine"),
        ),
        state: "succeeded",
      };
    if (name === "write_file")
      return {
        text: await writeFile(
          context.cwd,
          stringArg(args, "path"),
          stringArg(args, "content"),
        ),
        state: "succeeded",
      };
    if (name === "list_files")
      return {
        text: await listFiles(
          context.cwd,
          stringArg(args, "path", "."),
          numberArg(args, "depth") ?? 2,
        ),
        state: "succeeded",
      };
    if (name === "search_files")
      return {
        text: await searchFiles(
          context.cwd,
          stringArg(args, "query"),
          stringArg(args, "path", "."),
        ),
        state: "succeeded",
      };
    if (name === "run_command")
      return await runPowerShell(
        context.cwd,
        stringArg(args, "command"),
        numberArg(args, "timeoutMs") ?? 120_000,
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
      state: "failed",
    };
  }
}

async function readFile(
  cwd: string,
  relative: string,
  start?: number,
  end?: number,
): Promise<string> {
  const target = resolveInside(cwd, relative);
  const content = await fs.readFile(target, "utf8");
  const lines = content.split(/\r?\n/);
  const from = Math.max(1, start ?? 1);
  const to = Math.min(lines.length, end ?? Math.min(lines.length, from + 399));
  return lines
    .slice(from - 1, to)
    .map((line, index) => `${from + index}: ${line}`)
    .join("\n");
}

async function writeFile(
  cwd: string,
  relative: string,
  content: string,
): Promise<string> {
  const target = resolveInside(cwd, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content, "utf8");
  return `Wrote ${path.relative(cwd, target)} (${Buffer.byteLength(content, "utf8")} bytes)`;
}

async function listFiles(
  cwd: string,
  relative: string,
  depth: number,
): Promise<string> {
  const root = resolveInside(cwd, relative);
  const entries: string[] = [];
  async function visit(dir: string, level: number): Promise<void> {
    if (level > depth) return;
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      if ([".git", "node_modules", "dist", "build"].includes(item.name))
        continue;
      const absolute = path.join(dir, item.name);
      entries.push(
        `${"  ".repeat(level)}${item.isDirectory() ? "▸" : "·"} ${path.relative(cwd, absolute)}`,
      );
      if (item.isDirectory()) await visit(absolute, level + 1);
    }
  }
  await visit(root, 0);
  return entries.join("\n") || "(empty)";
}

async function searchFiles(
  cwd: string,
  query: string,
  relative: string,
): Promise<string> {
  const root = resolveInside(cwd, relative);
  const hits: string[] = [];
  async function visit(dir: string): Promise<void> {
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      if ([".git", "node_modules", "dist", "build"].includes(item.name))
        continue;
      const absolute = path.join(dir, item.name);
      if (item.isDirectory()) {
        await visit(absolute);
        continue;
      }
      if (hits.length >= 120) return;
      try {
        const content = await fs.readFile(absolute, "utf8");
        content.split(/\r?\n/).forEach((line, index) => {
          if (
            line.toLowerCase().includes(query.toLowerCase()) &&
            hits.length < 120
          )
            hits.push(
              `${path.relative(cwd, absolute)}:${index + 1}: ${line.trim().slice(0, 240)}`,
            );
        });
      } catch {
        /* binary or unreadable */
      }
    }
  }
  await visit(root);
  return hits.join("\n") || "No matches.";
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
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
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
    const timer = setTimeout(() => {
      child.kill();
      finish({
        text: `${output}\nTimed out after ${timeoutMs}ms`,
        state: "failed",
      });
    }, timeoutMs);
    const append = (chunk: Buffer) => {
      const value = chunk.toString("utf8");
      output += value;
      onOutput?.(value);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const onAbort = () => {
      child.kill();
      finish({ text: `${output}\nCancelled`, state: "cancelled" });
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
        text: output.trim() || `(exit ${code ?? "unknown"})`,
        state: code === 0 ? "succeeded" : "failed",
        exitCode: code ?? undefined,
      });
    });
  });
}

function resolveInside(cwd: string, relative: string): string {
  const target = path.resolve(cwd, relative);
  const root = path.resolve(cwd);
  if (target !== root && !target.startsWith(`${root}${path.sep}`))
    throw new Error("Path is outside the project workspace");
  return target;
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
