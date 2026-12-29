import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

export function resolveElectronVersion(workspaceRoot = root) {
  const installedPkg = path.join(
    workspaceRoot,
    "node_modules",
    "electron",
    "package.json",
  );
  if (fs.existsSync(installedPkg)) {
    const installed = JSON.parse(fs.readFileSync(installedPkg, "utf8"));
    if (typeof installed.version === "string" && installed.version.trim()) {
      return installed.version.trim();
    }
  }
  const rootPkg = JSON.parse(
    fs.readFileSync(path.join(workspaceRoot, "package.json"), "utf8"),
  );
  const declared =
    rootPkg.devDependencies?.electron ?? rootPkg.dependencies?.electron;
  if (typeof declared !== "string" || !declared.trim()) {
    throw new Error("Could not determine Electron version from package.json");
  }
  return declared.trim().replace(/^[^0-9]*/, "");
}

function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const electronVersion = resolveElectronVersion(root);
  let rebuildCli;
  try {
    rebuildCli = require.resolve("@electron/rebuild/lib/cli.js");
  } catch {
    rebuildCli = undefined;
  }

  if (rebuildCli) {
    runCommand(process.execPath, [
      rebuildCli,
      "-f",
      "-o",
      "better-sqlite3",
      "-v",
      electronVersion,
    ]);
  } else {
    const npx = process.platform === "win32" ? "npx.cmd" : "npx";
    runCommand(
      npx,
      [
        "--yes",
        "@electron/rebuild",
        "-f",
        "-o",
        "better-sqlite3",
        "-v",
        electronVersion,
      ],
      { shell: process.platform === "win32" },
    );
  }

  runCommand(process.execPath, [
    path.join(root, "scripts", "prepare-node-pty.mjs"),
  ]);
}
