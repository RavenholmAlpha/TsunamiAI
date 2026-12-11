import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const executable = chromium.executablePath();
let browserDirectory = path.dirname(executable);
let buildNumber;
while (true) {
  const match = /^chromium-(\d+)$/.exec(path.basename(browserDirectory));
  if (match) {
    buildNumber = match[1];
    break;
  }
  const parent = path.dirname(browserDirectory);
  if (parent === browserDirectory) break;
  browserDirectory = parent;
}
if (!buildNumber)
  throw new Error(`Unexpected Playwright browser layout: ${executable}`);

const source = path.join(
  path.dirname(browserDirectory),
  `chromium_headless_shell-${buildNumber}`,
);

const relativeCandidates =
  process.platform === "win32"
    ? [
        path.join("chrome-headless-shell-win64", "chrome-headless-shell.exe"),
        path.join("chrome-win", "headless_shell.exe"),
      ]
    : process.platform === "darwin"
      ? process.arch === "arm64"
        ? [
            path.join(
              "chrome-headless-shell-mac-arm64",
              "chrome-headless-shell",
            ),
            path.join("chrome-mac-arm64", "headless_shell"),
            path.join("chrome-mac", "headless_shell"),
          ]
        : [
            path.join("chrome-headless-shell-mac-x64", "chrome-headless-shell"),
            path.join("chrome-mac-x64", "headless_shell"),
            path.join("chrome-mac", "headless_shell"),
          ]
      : [
          path.join("chrome-headless-shell-linux64", "chrome-headless-shell"),
          path.join("chrome-linux", "headless_shell"),
        ];

let foundExecutable = null;
for (const relative of relativeCandidates) {
  const candidate = path.join(source, relative);
  try {
    await fs.access(candidate);
    foundExecutable = candidate;
    break;
  } catch {
    /* try next layout */
  }
}

if (!foundExecutable) {
  throw new Error(
    `Playwright Chromium headless shell is missing under ${source}. Run: npx playwright install chromium`,
  );
}

const workspace = process.cwd();
const destination = path.resolve(
  workspace,
  "dist-browser",
  "chromium_headless_shell",
);
if (!destination.startsWith(path.resolve(workspace, "dist-browser") + path.sep))
  throw new Error("Browser staging target escaped the workspace");
await fs.rm(destination, { recursive: true, force: true });
await fs.mkdir(path.dirname(destination), { recursive: true });
await fs.cp(source, destination, {
  recursive: true,
  verbatimSymlinks: process.platform !== "win32",
});
console.log(
  `Staged Playwright Chromium ${buildNumber} (${process.platform}/${process.arch}) at ${destination}`,
);
