import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { SciRuntimeManager } from "../src/runtime/sci/sci-runtime.js";

const tempDirs: string[] = [];
const runtimes: SciRuntimeManager[] = [];

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.stop();
  for (const dir of tempDirs.splice(0))
    await fs.rm(dir, { recursive: true, force: true });
});

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntil(condition: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 30_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("waited too long");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

it.skipIf(process.platform === "win32")(
  "ends the script of a kernel that was killed, and what the script detached",
  async () => {
    const project = await fs.mkdtemp(path.join(os.tmpdir(), "sci-workers-"));
    tempDirs.push(project);
    const marker = path.join(project, "pids");
    const sci = new SciRuntimeManager(process.cwd());
    runtimes.push(sci);
    await sci.call("init", { project_root: project });
    const code = [
      "import os, pathlib, subprocess, time",
      `marker = pathlib.Path(${JSON.stringify(marker)})`,
      `subprocess.run(["/bin/sh", "-c", f"/bin/sleep 66 >/dev/null 2>&1 & echo $! > {marker}.detached"])`,
      `marker.write_text(f"{os.getppid()} {os.getpid()} " + pathlib.Path(f"{marker}.detached").read_text())`,
      "time.sleep(60)",
    ].join("\n");
    const run = sci
      .call("run_script", { project_root: project, code, timeout: 120 })
      .catch((error: Error) => error);
    const pids = async () =>
      (await fs.readFile(marker, "utf8").catch(() => ""))
        .split(/\s+/)
        .filter(Boolean)
        .map(Number);
    await waitUntil(async () => (await pids()).length === 3);
    const [kernel, script, detached] = (await pids()) as [
      number,
      number,
      number,
    ];
    expect([script, detached].map(isRunning)).toEqual([true, true]);

    process.kill(kernel, "SIGKILL");

    expect(String(await run)).toContain("exited");
    await waitUntil(() => !isRunning(script) && !isRunning(detached));
  },
  60_000,
);
