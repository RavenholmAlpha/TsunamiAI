import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const executable = require("electron");
if (typeof executable !== "string")
  throw new Error("Run this script with Node, not an Electron main process");
console.log(
  "Running product fixtures under Electron's Node ABI. Synthetic test credentials use the explicit headless fallback in this child process only. No native modules are rebuilt.",
);
const result = spawnSync(
  executable,
  [
    path.join(root, "node_modules", "vitest", "vitest.mjs"),
    "run",
    "--config",
    path.join(root, "vitest.config.ts"),
    "--maxWorkers=2",
    ...process.argv.slice(2),
  ],
  {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      TSUNAMI_ALLOW_INSECURE_SECRETS: "1",
    },
  },
);
if (result.error) throw result.error;
if (result.signal)
  console.error(`Product test process terminated: ${result.signal}`);
process.exit(result.status ?? 1);
