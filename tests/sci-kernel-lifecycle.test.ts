import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SciRuntimeManager } from "../src/runtime/sci/sci-runtime.js";
import { writeFakeKernel } from "./sci-kernel-fixture.js";

const ON_REQUEST = `
  if (method === "start worker") write("worker", spawn("sleep", ["60"], { stdio: "ignore" }).pid);
  if (method === "crash") process.exit(3);
  if (method === "never end") {
    finish = () => setInterval(() => {}, 1000);
    process.on("SIGTERM", () => {});
  }
  if (method === "slow") setTimeout(() => reply(method), 400);
  else if (method !== "no answer") reply(method)`;

let root: string;
const managers: SciRuntimeManager[] = [];

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "ts-kernel-"));
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(managers.splice(0).map((manager) => manager.stop()));
  await fs.rm(root, { recursive: true, force: true });
});

const fakeKernel = (name: string, readyAfterMs = 0) =>
  writeFakeKernel(path.join(root, name), ON_REQUEST, readyAfterMs);

function manage(kernel: string): SciRuntimeManager {
  const manager = new SciRuntimeManager();
  manager.setCustomPythonPath(kernel);
  managers.push(manager);
  return manager;
}

const read = (kernel: string, name: string) =>
  fs.readFile(path.join(path.dirname(kernel), name), "utf8");

const pidOf = async (kernel: string, name: string) =>
  Number(await vi.waitFor(() => read(kernel, name), { timeout: 5_000 }));

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(process.platform === "win32")("kernel process", () => {
  test("finishes what it is storing when it is stopped", async () => {
    const kernel = await fakeKernel("a");
    const sci = manage(kernel);
    await sci.call("ping");
    const pid = await pidOf(kernel, "pid");

    await sci.stop();

    expect(await read(kernel, "finished")).toBe("yes");
    expect(isRunning(pid)).toBe(false);
    await expect(sci.call("ping")).rejects.toThrow("stopped");
  });

  test("still answers what it finishes before it stops", async () => {
    const sci = manage(await fakeKernel("a"));
    await sci.call("ping");
    const quick = expect(sci.call("ping")).resolves.toBe("ping");
    const slow = expect(sci.call("slow")).rejects.toThrow("Sci kernel stopped");
    await sci.stop();
    await quick;
    await slow;
  });

  test("is ended by force if it does not stop, together with its workers", async () => {
    const kernel = await fakeKernel("a");
    const sci = manage(kernel);
    await sci.call("start worker");
    await sci.call("never end");
    const unanswered = sci.call("no answer");
    const rejected = expect(unanswered).rejects.toThrow("Sci kernel stopped");
    const pids = [
      await pidOf(kernel, "pid"),
      await pidOf(kernel, "worker"),
    ] as const;

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let stopped = false;
    const stop = sci.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(9_000);
    expect(isRunning(pids[0])).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(stopped).toBe(true), { timeout: 5_000 });
    await stop;
    await rejected;
    for (const pid of pids)
      await vi.waitFor(() => expect(isRunning(pid)).toBe(false));
  });

  test("leaves no worker behind when it stops or crashes", async () => {
    for (const end of ["stop", "crash"]) {
      const kernel = await fakeKernel(end);
      const sci = manage(kernel);
      await sci.call("start worker");
      const worker = await pidOf(kernel, "worker");
      expect(isRunning(worker)).toBe(true);
      if (end === "stop") await sci.stop();
      else await expect(sci.call("crash")).rejects.toThrow("code=3");
      await vi.waitFor(() => expect(isRunning(worker)).toBe(false));
    }
  });

  test("is ended even if it is stopped while it starts", async () => {
    const kernel = await fakeKernel("a", 2_000);
    const sci = manage(kernel);
    const request = expect(sci.call("ping")).rejects.toThrow("stopped");
    const pid = await pidOf(kernel, "pid");
    await sci.stop();
    await request;
    expect(isRunning(pid)).toBe(false);
  });

  test("starts again after a crash", async () => {
    const sci = manage(await fakeKernel("a"));
    await expect(sci.call("crash")).rejects.toThrow("code=3");
    await expect(sci.call("ping")).resolves.toBe("ping");
  });

  test("can die while a request is on its way without taking the Host down", async () => {
    const kernel = await fakeKernel("a");
    const sci = manage(kernel);
    await sci.call("ping");
    const uncaught = vi.fn();
    process.prependListener("uncaughtException", uncaught);
    try {
      process.kill(await pidOf(kernel, "pid"), "SIGKILL");
      // The Host learns of the death only in a later turn of its event loop.
      for (const until = Date.now() + 100; Date.now() < until; );
      await Promise.all(
        [sci.call("ping"), sci.call("ping")].map((request) =>
          expect(request).rejects.toThrow(),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(uncaught).not.toHaveBeenCalled();
    } finally {
      process.off("uncaughtException", uncaught);
    }
  });
});

describe.skipIf(process.platform === "win32")("another Python", () => {
  test("takes over while the old kernel finishes", async () => {
    const [first, second] = [await fakeKernel("a"), await fakeKernel("b", 300)];
    const sci = manage(first);
    await sci.call("ping");
    const old = await pidOf(first, "pid");

    sci.setCustomPythonPath(second);

    // The old kernel ends while this waits for the new one.
    await expect(sci.call("slow")).resolves.toBe("slow");
    expect(await read(first, "finished")).toBe("yes");
    expect(isRunning(old)).toBe(false);
    await sci.stop();
    expect(await read(second, "finished")).toBe("yes");
  });

  test("is not left waiting for by a stop right after the change", async () => {
    const [first, second] = [await fakeKernel("a"), await fakeKernel("b")];
    const sci = manage(first);
    await sci.call("ping");
    sci.setCustomPythonPath(second);
    await sci.stop();
    expect(await read(first, "finished")).toBe("yes");
  });
});

describe.skipIf(process.platform === "win32")("a request", () => {
  test("gives up in time even if the kernel is still starting", async () => {
    const sci = manage(await fakeKernel("a", 800));
    const started = Date.now();
    await expect(sci.call("ping", {}, { timeoutMs: 200 })).rejects.toThrow(
      "timed out after 200ms",
    );
    const abort = new AbortController();
    const aborted = expect(
      sci.call("ping", {}, { signal: abort.signal }),
    ).rejects.toThrow("aborted");
    abort.abort();
    await aborted;
    expect(Date.now() - started).toBeLessThan(700);
    // The kernel goes on starting for others.
    await expect(sci.call("ping")).resolves.toBe("ping");
  });
});

test.skipIf(process.platform === "win32")(
  "no fake kernel outlives a test run that was killed",
  async () => {
    const kernel = await writeFakeKernel(
      path.join(root, "a"),
      "finish = () => undefined; setInterval(() => undefined, 1000)",
    );
    const script = `
      const kernel = require("node:child_process").spawn(process.argv[1], {
        detached: true,
        stdio: ["pipe", "ignore", "ignore"],
      });
      kernel.stdin.write('{"id": 1, "method": "ping"}\\n');
      setInterval(() => undefined, 1000);`;
    const testRun = spawn(process.execPath, ["-e", script, kernel]);
    const pid = await pidOf(kernel, "pid");
    testRun.kill("SIGKILL");
    await vi.waitFor(() => expect(isRunning(pid)).toBe(false), {
      timeout: 5_000,
    });
  },
);

test("a Python that cannot be launched is named in the error", async () => {
  const sci = new SciRuntimeManager();
  const directory = await fs.mkdtemp(path.join(root, "no-python-"));
  sci.setCustomPythonPath(directory);
  await expect(sci.call("ping")).rejects.toThrow(
    `Failed to launch Sci Python sidecar (${directory})`,
  );
  await sci.stop();
});

describe.skipIf(process.platform === "win32")("work of a stopped run", () => {
  async function start() {
    const projectRoot = path.join(root, "project");
    const sci = new SciRuntimeManager();
    managers.push(sci);
    await sci.call("init", { project_root: projectRoot });
    /** Begin a script that would go on for minutes; return its process ID once it runs. */
    const begin = async (
      name: string,
      send: (params: Record<string, unknown>) => unknown,
    ): Promise<number> => {
      const file = path.join(root, name);
      const code = `import os, pathlib, time\npathlib.Path(${JSON.stringify(file)}).write_text(str(os.getpid()))\ntime.sleep(90)`;
      send({ project_root: projectRoot, code, timeout: 120 });
      let pid = 0;
      await vi.waitFor(
        async () => {
          pid = Number(await fs.readFile(file, "utf8"));
          expect(pid).toBeGreaterThan(0);
        },
        { timeout: 20_000 },
      );
      return pid;
    };
    const ends = (pid: number) =>
      vi.waitFor(() => expect(isRunning(pid)).toBe(false), { timeout: 5_000 });
    return { sci, projectRoot, begin, ends };
  }

  test("ends in the kernel when its call is aborted or takes too long", async () => {
    const { sci, projectRoot, begin, ends } = await start();
    const stop = new AbortController();
    const outcomes: Promise<unknown>[] = [];
    const run =
      (options: { timeoutMs?: number; signal?: AbortSignal }) =>
      (params: Record<string, unknown>) =>
        outcomes.push(
          sci.call("run_script", params, options).catch(String) as never,
        );
    const aborted = await begin("aborted", run({ signal: stop.signal }));
    stop.abort();
    await ends(aborted);
    await ends(await begin("late", run({ timeoutMs: 4_000 })));

    expect(await Promise.all(outcomes)).toEqual([
      expect.stringContaining("aborted"),
      expect.stringContaining("timed out"),
    ]);
    await vi.waitFor(
      async () => {
        const { runs } = await sci.call<{
          runs: Array<{ scientific_status: string }>;
        }>("runs_list", { project_root: projectRoot });
        expect(runs.map((run) => run.scientific_status)).toEqual([
          "cancelled",
          "cancelled",
        ]);
      },
      { timeout: 5_000 },
    );
  }, 60_000);

  test("ends in the background too, but not that of other runs", async () => {
    const { sci, begin, ends } = await start();
    const submit = (agentRunId: string) => (params: Record<string, unknown>) =>
      sci.call("job_submit", {
        ...params,
        kind: "run_script",
        agent_run_id: agentRunId,
      });
    const stopped = await begin("stopped", submit("run-1"));
    const other = await begin("other", submit("run-2"));

    sci.cancelRun("run-1");

    await ends(stopped);
    expect(isRunning(other)).toBe(true);
  }, 60_000);

  test("does not start a kernel if there is none", async () => {
    const kernel = await fakeKernel("unused");
    manage(kernel).cancelRun("run-1");
    await expect(read(kernel, "pid")).rejects.toThrow("ENOENT");
  });
});
