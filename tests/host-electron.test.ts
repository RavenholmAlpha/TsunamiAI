import { type ChildProcess, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

const run = promisify(execFile);
const onMac = it.skipIf(process.platform !== "darwin");
const out = path.resolve("output/host-electron-fixture");

let root: string;
let host: ChildProcess;

beforeAll(async () => {
  await build({
    entryPoints: ["src/desktop/main.ts"],
    outfile: path.join(out, "main.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
    plugins: [
      {
        name: "stand-in for the runtime",
        setup: (build) =>
          build.onResolve({ filter: /runtime\/host\.js$/ }, () => ({
            path: path.resolve("tests/host-electron.fixture.ts"),
          })),
      },
    ],
  });
});

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "ts-host-electron-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  host = spawn(
    createRequire(import.meta.url)("electron") as unknown as string,
    [
      path.join(out, "main.mjs"),
      "--host",
      `--data-dir=${root}`,
      `--user-data-dir=${path.join(root, "electron")}`,
    ],
    { env, stdio: ["ignore", "ignore", "ignore", "ipc"] },
  );
  await logged("started");
}, 60_000);

afterEach(async () => {
  if (host.exitCode === null && host.signalCode === null) {
    host.kill("SIGKILL");
    await once(host, "exit");
  }
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10 });
});

const log = () =>
  fs.readFile(path.join(root, "logs", "runtime.log"), "utf8").catch(() => "");
const logged = (text: string) =>
  vi.waitFor(async () => expect(await log()).toContain(text), 30_000);

onMac(
  "has no icon in the Dock where somebody could quit it",
  async () => {
    const { stdout } = await run("lsappinfo", [
      "info",
      "-only",
      "ApplicationType",
      String(host.pid),
    ]);
    expect(stdout).toContain("BackgroundOnly");
  },
  60_000,
);

onMac(
  "notes that it was asked to quit, as a logout does",
  async () => {
    const ended = once(host, "exit");
    await run("osascript", [
      "-l",
      "JavaScript",
      "-e",
      `ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${host.pid}).terminate`,
    ]);
    expect(await ended).toEqual([0, null]);
    expect(await log()).toMatch(
      /stopping: the system or another program asked it to quit\n.*stopped\n$/,
    );
  },
  60_000,
);

it("goes on after an error that nobody caught, without a dialog", async () => {
  await fs.writeFile(path.join(root, "throw-now"), "");
  await logged("still running: Error: nobody catches this");
  const ended = once(host, "exit");
  if (process.platform === "win32") host.send({ stop: true });
  else host.kill("SIGTERM");
  expect(await ended).toEqual([0, null]);
  expect(await log()).toMatch(
    process.platform === "win32"
      ? /stopping: the app asked it to stop\n.*stopped\n$/
      : /stopping: SIGTERM\n.*stopped\n$/,
  );
}, 60_000);
