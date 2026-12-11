import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const mathskillRoot = path.join(root, "python", "mathskill");
const isWin = process.platform === "win32";
const candidates = [
  process.env.TSUNAMI_SCI_PYTHON,
  ...(isWin
    ? [path.join(mathskillRoot, ".venv", "Scripts", "python.exe")]
    : [
        path.join(mathskillRoot, ".venv", "bin", "python3"),
        path.join(mathskillRoot, ".venv", "bin", "python"),
      ]),
  isWin ? "python.exe" : "python3",
].filter(Boolean);

const executable =
  candidates.find((item) => !path.isAbsolute(item) || fs.existsSync(item)) ??
  (isWin ? "python.exe" : "python3");

const extraArgs = process.argv.slice(2);
const result = spawnSync(
  executable,
  ["-m", "pytest", path.join(mathskillRoot, "tests"), ...extraArgs],
  {
    cwd: mathskillRoot,
    env: {
      ...process.env,
      PYTHONPATH: path.join(mathskillRoot, "src"),
      MPLBACKEND: "Agg",
    },
    stdio: "inherit",
  },
);

process.exit(result.status ?? 1);
