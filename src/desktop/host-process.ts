import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import { promisify } from "node:util";
import { type RuntimeHost, readHostInfo } from "../runtime/host.js";
import { hostLog } from "../runtime/host-log.js";
import { samePath } from "../runtime/paths.js";
import type { LaunchedHost } from "./host-client.js";

/** What the Host process needs from Electron's app object. */
interface HostApp {
  whenReady(): Promise<unknown>;
  on(event: "before-quit", listener: (event: Electron.Event) => void): unknown;
  quit(): void;
  exit(code?: number): void;
}

/** The only message from the Host to the app that started it. */
interface StartFailure {
  startFailure: string;
}

/** These come last in the command line, so that the Host of a folder can be told by them. */
export function hostArguments(dataDir: string): string[] {
  return ["--host", `--data-dir=${dataDir}`];
}

/**
 * The processes that run as the Host of a data directory, by any name of it and
 * whatever host.json and the socket say. Process numbers are used again, so one
 * that was written down proves nothing. Windows has no ps: there none is found.
 */
export async function hostProcesses(dataDir: string): Promise<number[]> {
  try {
    const { stdout } = await promisify(execFile)(
      "/bin/ps",
      ["-ww", "-o", "pid=,command=", "-U", String(os.userInfo().uid)],
      {
        // Without a UTF-8 locale ps rewrites every character that is not ASCII.
        env: { ...process.env, LC_ALL: "en_US.UTF-8" },
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    const marker = ` ${hostArguments("").join(" ")}`;
    return stdout
      .split("\n")
      .filter((line) => {
        const [, folder] = line.split(marker);
        // Only the process itself knows where a relative one is.
        return folder?.startsWith("/") && samePath(folder, dataDir);
      })
      .map((line) => Number.parseInt(line, 10))
      .filter((pid) => pid > 0);
  } catch {
    return [];
  }
}

/** Whether a process exists; one of another user counts as gone. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Starts the Host as a process of its own and notes how it ends. */
export function launchHostProcess(
  command: string,
  args: string[],
  options: { detached: boolean; log: (text: string) => void },
): Promise<LaunchedHost> {
  const child = spawn(command, args, {
    detached: options.detached,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    windowsHide: true,
    env: { ...process.env, TSUNAMI_HOST: "1" },
  });
  // A detached Host goes on working after the app has quit.
  if (options.detached) child.unref();
  const launched: LaunchedHost = {
    pid: child.pid,
    requestStop: () => {
      if (child.connected) child.send({ stop: true });
    },
  };
  let failure: string | undefined;
  child.on("message", (message: StartFailure) => {
    failure = message.startFailure;
  });
  child.once("exit", (code, signal) => {
    const end = () => {
      launched.ended =
        failure ?? (signal ? `ended by ${signal}` : `ended with code ${code}`);
      options.log(`Host process ${child.pid}: ${launched.ended}`);
    };
    // The reason may still be on its way.
    if (child.connected) child.once("disconnect", end);
    else end();
  });
  return new Promise((resolve, reject) => {
    child.once("spawn", () => resolve(launched));
    child.once("error", reject);
  });
}

/** Runs the Host in this process until somebody asks it to end. */
export function runHostProcess(
  app: HostApp,
  dataDir: string,
  createHost: () => Promise<RuntimeHost>,
): void {
  const log = hostLog(dataDir, "host");
  let host: RuntimeHost | undefined;
  let stopping = false;
  let stopped = false;
  const stop = async (reason: string) => {
    if (stopping) return;
    stopping = true;
    if (!host) {
      await log(`ended while starting: ${reason}`);
      app.exit(0);
      return;
    }
    // Flip host.stopping synchronously before awaiting disk I/O for the log line,
    // so no client connecting right after SIGTERM can slip in a request.
    const stoppingHost = host.stop();
    stoppingHost.catch(() => {});
    await log(`stopping: ${reason}`);
    try {
      await stoppingHost;
      await log("stopped");
    } catch (error) {
      await log(`stopped with errors: ${describe(error)}`);
      app.exit(1);
      return;
    }
    stopped = true;
    app.quit();
  };
  app.on("before-quit", (event) => {
    if (stopped) return;
    event.preventDefault();
    void stop("the system or another program asked it to quit");
  });
  // Electron would show a dialog and answer nobody until it is closed.
  process.on("uncaughtException", (error) => {
    void log(`error, still running: ${describe(error)}`);
  });
  process.on("unhandledRejection", (error) => {
    void log(`error, still running: ${describe(error)}`);
  });
  void (async () => {
    try {
      await app.whenReady();
      // Electron installs handlers of its own until then, which replace these.
      // They stay: without one, a second signal would end the Host while it stops.
      for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
        process.on(signal, () => void stop(signal));
      process.on("message", (msg: unknown) => {
        if (msg && typeof msg === "object" && (msg as { stop?: boolean }).stop)
          void stop("the app asked it to stop");
      });
      const crashed = await crashedHost(dataDir);
      const starting = await createHost();
      starting.setShutdownHandler?.(
        () => void stop("the app asked it to stop"),
      );
      await starting.start();
      host = starting;
      await log(
        crashed
          ? `started; process ${crashed} before it did not stop in order`
          : "started",
      );
    } catch (error) {
      await log(`could not start: ${describe(error)}`);
      const failure: StartFailure = { startFailure: message(error) };
      if (process.send)
        process.send(failure, undefined, undefined, () => app.exit(1));
      else app.exit(1);
    }
  })();
}

/** An orderly stop removes the socket; a crash or a forced end leaves it behind. */
async function crashedHost(dataDir: string): Promise<number | undefined> {
  const info = await readHostInfo(dataDir);
  if (!info) return undefined;
  return fs.access(info.endpoint).then(
    () => info.pid,
    () => undefined,
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describe(error: unknown): string {
  return error instanceof Error
    ? (error.stack ?? error.message)
    : String(error);
}
