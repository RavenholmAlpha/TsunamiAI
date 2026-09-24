import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const executable = chromium.executablePath();
const browserDirectory = path.dirname(path.dirname(executable));
const browserName = path.basename(browserDirectory);
const buildNumber = /^chromium-(\d+)$/.exec(browserName)?.[1];
if (!buildNumber)
  throw new Error(`Unexpected Playwright browser layout: ${executable}`);

const source = path.join(
  path.dirname(browserDirectory),
  `chromium_headless_shell-${buildNumber}`,
);
const sourceExecutable = path.join(source, "chrome-win", "headless_shell.exe");
try {
  await fs.access(sourceExecutable);
} catch {
  throw new Error(
    `Playwright Chromium is missing. Run: npx playwright install chromium`,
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
await fs.cp(source, destination, { recursive: true });
console.log(`Staged Playwright Chromium ${buildNumber} at ${destination}`);
