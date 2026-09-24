import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright";

const executable = path.resolve("dist/smoke-install-final27/TSUNAMI.exe");
const dataDir = await fs.mkdtemp(
  path.join(os.tmpdir(), "tsunami-electron-smoke-"),
);
const app = await electron.launch({
  executablePath: executable,
  args: [`--user-data-dir=${dataDir}`],
  timeout: 30_000,
});

async function terminateAppTree(pid: number | undefined): Promise<void> {
  if (!pid) return;
  await new Promise<void>((resolve) => {
    execFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], () =>
      resolve(),
    );
  });
}
try {
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await page.waitForFunction(
    () => typeof window.tsunami !== "undefined",
    undefined,
    { timeout: 10_000 },
  );
  await page.locator(".host-dot.ready").first().waitFor({ timeout: 20_000 });
  await page.screenshot({
    path: path.resolve("artifacts/screenshots/tsunami-light-zh.png"),
    fullPage: true,
  });
  const settings = page.getByRole("button", { name: /设置|Settings/ });
  await settings.click();
  await page.getByRole("button", { name: "深色" }).click();
  await page.getByRole("button", { name: "English" }).click();
  await page.screenshot({
    path: path.resolve("artifacts/screenshots/tsunami-dark-en.png"),
    fullPage: true,
  });
  assert.match(await page.title(), /TSUNAMI/);
  assert.ok((await page.locator("text=TSUNAMI").count()) > 0);
  console.log(
    JSON.stringify({
      ok: true,
      title: await page.title(),
      screenshots: [
        "artifacts/screenshots/tsunami-light-zh.png",
        "artifacts/screenshots/tsunami-dark-en.png",
      ],
      userData: dataDir,
    }),
  );
} finally {
  await terminateAppTree(app.process().pid);
  try {
    await fs.rm(dataDir, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  } catch {
    /* Chromium may keep DIPS locked briefly */
  }
}

process.exit(0);
