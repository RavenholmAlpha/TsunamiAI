import os from "node:os";
import { describe, expect, it } from "vitest";
import {
  type TerminalEvent,
  TerminalService,
} from "../src/runtime/terminal.js";

function collect() {
  const events: TerminalEvent[] = [];
  let resolveExit: (event: TerminalEvent) => void = () => {};
  const exited = new Promise<TerminalEvent>((resolve) => {
    resolveExit = resolve;
  });
  const service = new TerminalService((event) => {
    events.push(event);
    if (event.type === "terminal.exit") resolveExit(event);
  });
  return { events, exited, service };
}

describe("TerminalService", () => {
  it("writes raw input and resizes an injected PTY", () => {
    const writes: string[] = [];
    const resizes: Array<[number, number]> = [];
    let emitData: (data: string) => void = () => {};
    const pty = {
      pid: 42,
      onData: (listener: (data: string) => void) => {
        emitData = listener;
        return { dispose() {} };
      },
      onExit: () => ({ dispose() {} }),
      write: (data: string) => writes.push(data),
      resize: (cols: number, rows: number) => resizes.push([cols, rows]),
      kill: () => {},
    };
    const service = new TerminalService(
      () => {},
      () => pty,
    );
    const { terminalId } = service.start({
      projectId: "p",
      cwd: os.tmpdir(),
      cols: 80,
      rows: 24,
    });
    expect(service.write(terminalId, "\u0003")).toBe(true);
    service.resize(terminalId, 120, 40);
    expect(writes).toEqual(["\u0003"]);
    expect(resizes).toEqual([[120, 40]]);
    emitData("PowerShell ready\r\n");
    expect(service.list("p")).toMatchObject([
      { terminalId, output: "PowerShell ready\r\n" },
    ]);
    expect(service.list("other")).toEqual([]);
  });

  it("streams output and reports the exit code", async () => {
    const { events, exited, service } = collect();
    service.start({
      projectId: "p",
      cwd: os.tmpdir(),
      command: "node -e \"console.log('hello'); process.exit(3)\"",
    });
    const exit = await exited;
    expect(exit.payload.exitCode).toBe(3);
    const text = events
      .filter((event) => event.type === "terminal.output")
      .map((event) => String(event.payload.text))
      .join("");
    expect(text).toContain("hello");
  }, 60_000);

  it("kills a long-running command", async () => {
    const { exited, service } = collect();
    const { terminalId } = service.start({
      projectId: "p",
      cwd: os.tmpdir(),
      command: 'node -e "setInterval(() => {}, 1000)"',
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(service.kill(terminalId)).toBe(true);
    const exit = await exited;
    expect(exit.payload.exitCode).not.toBe(0);
    expect(service.kill(terminalId)).toBe(false);
  }, 60_000);

  it("rejects empty commands", () => {
    const { service } = collect();
    expect(() =>
      service.start({ projectId: "p", cwd: os.tmpdir(), command: "  " }),
    ).toThrow();
  });
});

describe("terminal view buffer", () => {
  it("keeps only the tail of long output", async () => {
    const { appendOutput, MAX_VIEW_CHARS } = await import(
      "../src/renderer/TerminalPanel.js"
    );
    const big = appendOutput("x".repeat(MAX_VIEW_CHARS), "tail");
    expect(big).toHaveLength(MAX_VIEW_CHARS);
    expect(big.endsWith("tail")).toBe(true);
  });
});
