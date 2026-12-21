import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";

export interface PackagedApp {
  /** The .app bundle on macOS, the unpacked folder on Windows. */
  root: string;
  executable: string;
  resources: string;
}

/** The app at this path, or the one that the last build left in dist. */
export function packagedApp(location = process.argv[2]): PackagedApp {
  const { productName } = (
    JSON.parse(fs.readFileSync("package.json", "utf8")) as {
      build: { productName: string };
    }
  ).build;
  const mac = process.platform === "darwin";
  const root = path.resolve(
    location ??
      (mac
        ? `dist/mac${process.arch === "arm64" ? "-arm64" : ""}/${productName}.app`
        : "dist/win-unpacked"),
  );
  const executable = mac
    ? path.join(root, "Contents", "MacOS", productName)
    : path.join(root, `${productName}.exe`);
  if (!fs.existsSync(executable))
    throw new Error(
      `There is no packaged app at ${root}. Build it with "npm run package" or name its path.`,
    );
  return {
    root,
    executable,
    resources: mac
      ? path.join(root, "Contents", "Resources")
      : path.join(root, "resources"),
  };
}

/**
 * Start the app's background Host on a data directory of its own, like an app
 * that was opened from the desktop: no variable of this shell and no file of the
 * current folder may stand in for something that the package lacks.
 */
export function startPackagedHost(
  { executable }: PackagedApp,
  dataDir: string,
): ChildProcess {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(ELECTRON|NODE|PYTHON|TSUNAMI|VAULT)_?/.test(name),
    ),
  );
  const host = spawn(
    executable,
    [
      "--host",
      `--data-dir=${dataDir}`,
      // Chromium would otherwise use the profile and the keychain entry of the
      // app that is installed on this computer.
      `--user-data-dir=${path.join(dataDir, "chromium")}`,
      "--use-mock-keychain",
    ],
    {
      cwd: path.parse(dataDir).root,
      windowsHide: true,
      // Its own process group, so that killPackagedHost reaches its children.
      detached: process.platform !== "win32",
      stdio: ["ignore", "ignore", "pipe"],
      env: {
        ...env,
        // A browser that Playwright installed here is not part of the package.
        PLAYWRIGHT_BROWSERS_PATH: path.join(dataDir, "no-browsers"),
      },
    },
  );
  // The Host would stop at a full pipe if nobody read its messages.
  host.stderr?.resume();
  return host;
}

/** End the Host and all processes it started at once, as a crash would. */
export async function killPackagedHost(host: ChildProcess): Promise<void> {
  if (!host.pid) return;
  const exited =
    host.exitCode !== null || host.signalCode !== null
      ? undefined
      : once(host, "exit");
  if (process.platform === "win32")
    spawnSync("taskkill.exe", ["/PID", String(host.pid), "/T", "/F"], {
      windowsHide: true,
    });
  else
    try {
      process.kill(-host.pid, "SIGKILL");
    } catch {
      /* the whole group has already ended */
    }
  await exited;
}
