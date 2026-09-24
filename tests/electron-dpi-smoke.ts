import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright";

const executable = path.resolve("dist/smoke-install-final27/TSUNAMI.exe");
const userData = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-dpi-"));
const app = await electron.launch({
  executablePath: executable,
  args: [
    `--user-data-dir=${userData}`,
    "--force-device-scale-factor=1.25",
    "--high-dpi-support=1",
  ],
  timeout: 30_000,
});
try {
  const page = await app.firstWindow();
  await page.locator(".host-dot.ready").first().waitFor({ timeout: 20_000 });
  await page.setViewportSize({ width: 1280, height: 800 });
  const metrics = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
    title: document.title,
  }));
  assert.equal(metrics.title, "TSUNAMI");
  assert.ok(metrics.innerWidth >= 1024);
  assert.ok(metrics.innerHeight >= 680);
  assert.ok(metrics.devicePixelRatio >= 1);
  await page.screenshot({
    path: path.resolve("artifacts/screenshots/tsunami-dpi-125-1280x800.png"),
    fullPage: true,
  });
  console.log(JSON.stringify({ ok: true, metrics }));
} finally {
  const pid = app.process().pid;
  if (pid)
    await new Promise<void>((resolve) =>
      execFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], () =>
        resolve(),
      ),
    );
  await fs.rm(userData, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 200,
  });
}
