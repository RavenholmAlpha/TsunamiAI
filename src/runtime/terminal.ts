import { spawn as spawnProcess } from "node:child_process";
import crypto from "node:crypto";
import { type IPty, spawn as spawnPty } from "node-pty";

const MAX_CHUNK = 64 * 1024;
const MAX_OUTPUT = 200_000;
const MAX_CONCURRENT = 4;

export interface TerminalEvent {
  type: "terminal.output" | "terminal.exit";
  projectId: string;
  payload: Record<string, unknown>;
}

export interface TerminalStartInput {
  projectId: string;
  cwd: string;
  /** Kept for existing one-shot callers; the interactive UI omits it. */
  command?: string;
  cols?: number;
  rows?: number;
}

export interface PtySubscription {
  dispose(): void;
}

export interface PtyLike {
  pid?: number;
  onData(listener: (data: string) => void): PtySubscription;
  onExit(
    listener: (event: { exitCode: number; signal?: number }) => void,
  ): PtySubscription;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export type PtyFactory = (
  file: string,
  args: string[],
  options: {
    name: string;
    cols: number;
    rows: number;
    cwd: string;
    env: Record<string, string | undefined>;
    useConpty?: boolean;
  },
) => PtyLike;

interface TerminalSession {
  projectId: string;
  cwd: string;
  output: string;
  pty: PtyLike;
  subscriptions: PtySubscription[];
}

const defaultPtyFactory: PtyFactory = (file, args, options) =>
  spawnPty(file, args, {
    ...options,
    env: options.env as Record<string, string>,
  }) as IPty;

export class TerminalService {
  private readonly running = new Map<string, TerminalSession>();

  constructor(
    private emit: (event: TerminalEvent) => void,
    private readonly createPty: PtyFactory = defaultPtyFactory,
  ) {}

  start(input: TerminalStartInput): { terminalId: string } {
    const command = input.command?.trim() ?? "";
    if (input.command !== undefined && command.length === 0)
      throw new Error("Command is empty");
    if (command.length > 8_000) throw new Error("Command is too long");
    if (this.running.size >= MAX_CONCURRENT)
      throw new Error("Too many terminal sessions are running");
    const terminalId = "term_" + crypto.randomUUID();
    const cols = clamp(input.cols, 80, 20, 400);
    const rows = clamp(input.rows, 24, 5, 200);
    const { file, args } = shellCommand(command);
    const pty = this.createPty(file, args, {
      name: "xterm-256color",
      cols,
      rows,
      cwd: input.cwd,
      env: {
        ...process.env,
        TERM: "xterm-256color",
        COLUMNS: String(cols),
        LINES: String(rows),
      },
      ...(process.platform === "win32" ? { useConpty: true } : {}),
    });
    const session: TerminalSession = {
      projectId: input.projectId,
      cwd: input.cwd,
      output: "",
      pty,
      subscriptions: [],
    };
    this.running.set(terminalId, session);
    const forward = (text: string) => {
      const value = String(text);
      session.output = (session.output + value).slice(-MAX_OUTPUT);
      for (let i = 0; i < value.length; i += MAX_CHUNK) {
        this.emit({
          type: "terminal.output",
          projectId: input.projectId,
          payload: { terminalId, text: value.slice(i, i + MAX_CHUNK) },
        });
      }
    };
    session.subscriptions.push(pty.onData(forward));
    session.subscriptions.push(
      pty.onExit(({ exitCode, signal }) => {
        // node-pty reports a process that was ended by a signal with exit code 0.
        this.finish(terminalId, signal ? 128 + signal : exitCode, signal);
      }),
    );
    return { terminalId };
  }

  list(
    projectId: string,
  ): Array<{ terminalId: string; cwd: string; output: string }> {
    return [...this.running.entries()]
      .filter(([, session]) => session.projectId === projectId)
      .map(([terminalId, session]) => ({
        terminalId,
        cwd: session.cwd,
        output: session.output,
      }));
  }

  write(terminalId: string, data: string): boolean {
    const session = this.running.get(terminalId);
    if (!session) return false;
    if (data.length > 16_000) throw new Error("Input is too long");
    session.pty.write(data);
    return true;
  }

  resize(terminalId: string, cols: number, rows: number): boolean {
    const session = this.running.get(terminalId);
    if (!session) return false;
    session.pty.resize(clamp(cols, 80, 20, 400), clamp(rows, 24, 5, 200));
    return true;
  }

  kill(terminalId: string): boolean {
    const session = this.running.get(terminalId);
    if (!session) return false;
    if (process.platform === "win32" && session.pty.pid) {
      const fallbackKill = () => {
        if (this.running.get(terminalId) === session) {
          try {
            session.pty.kill();
          } catch {
            /* already exited */
          }
        }
      };
      const killer = spawnProcess(
        "taskkill",
        ["/pid", String(session.pty.pid), "/t", "/f"],
        { windowsHide: true, stdio: "ignore" },
      );
      killer.on("error", fallbackKill);
      killer.on("exit", (code) => {
        if (code !== 0) fallbackKill();
      });
    } else {
      session.pty.kill();
      // A child that ignores SIGHUP would otherwise outlive its terminal.
      setTimeout(() => {
        if (this.running.get(terminalId) === session) {
          try {
            session.pty.kill("SIGKILL");
          } catch {
            /* already exited */
          }
        }
      }, 2_000).unref();
    }
    return true;
  }

  disposeAll(): void {
    for (const id of [...this.running.keys()]) this.kill(id);
    // The Host closes its store next; how they end is told to nobody.
    this.emit = () => undefined;
  }

  private finish(terminalId: string, exitCode: number, signal?: number) {
    const session = this.running.get(terminalId);
    if (!session) return;
    this.running.delete(terminalId);
    for (const subscription of session.subscriptions) subscription.dispose();
    this.emit({
      type: "terminal.exit",
      projectId: session.projectId,
      payload: {
        terminalId,
        exitCode,
        ...(typeof signal === "number" && signal ? { signal } : {}),
      },
    });
  }
}

function clamp(
  value: number | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.round(value)));
}

function shellCommand(command: string): { file: string; args: string[] } {
  if (process.platform === "win32") {
    return {
      file: "powershell.exe",
      args: [
        "-NoLogo",
        "-NoProfile",
        ...(command
          ? [
              "-EncodedCommand",
              Buffer.from(`${command}\nexit $LASTEXITCODE`, "utf16le").toString(
                "base64",
              ),
            ]
          : []),
      ],
    };
  }
  const file =
    process.env.SHELL ||
    (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash");
  return command ? { file, args: ["-lc", command] } : { file, args: ["-i"] };
}
