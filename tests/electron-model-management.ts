import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-model-ui-"));
const profile = path.join(root, "profile");
await fs.mkdir(profile, { recursive: true });
const server = createServer((request, response) => {
  assert.equal(request.url, "/v1/models");
  assert.equal(request.headers.authorization, "Bearer visual-test-key");
  response.setHeader("content-type", "application/json");
  response.end(
    JSON.stringify({
      data: [{ id: "alpha" }, { id: "beta" }, { id: "gamma" }],
    }),
  );
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("No server port");

const app = await electron.launch({
  executablePath: path.resolve("node_modules/electron/dist/electron.exe"),
  args: [path.resolve("."), `--user-data-dir=${profile}`],
  timeout: 30_000,
});
try {
  const page = await app.firstWindow();
  await page.locator(".host-dot.ready").first().waitFor({ timeout: 20_000 });
  await page.locator(".nav-settings").click();
  await page.getByRole("button", { name: "添加供应商" }).click();
  let dialog = page.locator(".modal").last();
  await dialog.getByLabel("连接名称").fill("Fixture");
  await dialog
    .getByLabel("Base URL")
    .fill(`http://127.0.0.1:${address.port}/v1`);
  await dialog.getByLabel("模型 ID").fill("alpha");
  await dialog.getByLabel("API Key（可选）").fill("visual-test-key");
  await dialog.getByRole("button", { name: "保存" }).click();
  await page.locator(".provider-item").filter({ hasText: "alpha" }).waitFor();

  await page
    .locator(".provider-group")
    .getByRole("button", { name: "添加模型" })
    .click();
  dialog = page.locator(".modal").last();
  await dialog.getByRole("button", { name: "获取可用模型" }).click();
  await dialog.locator(".model-option").filter({ hasText: "gamma" }).waitFor();
  await fs.mkdir("output/playwright", { recursive: true });
  await page.screenshot({ path: "output/playwright/model-discovery.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: "output/playwright/model-discovery-mobile.png",
  });
  await page.setViewportSize({ width: 1424, height: 837 });
  assert.equal(
    await dialog
      .locator(".model-option")
      .filter({ hasText: "alpha" })
      .locator("input")
      .isDisabled(),
    true,
  );
  await dialog.getByRole("textbox", { name: "搜索模型" }).fill("beta");
  assert.equal(await dialog.locator(".model-option").count(), 1);
  await dialog
    .locator(".model-option")
    .filter({ hasText: "beta" })
    .locator("input")
    .check();
  await dialog.getByRole("textbox", { name: "搜索模型" }).fill("");
  await dialog
    .locator(".model-option")
    .filter({ hasText: "gamma" })
    .locator("input")
    .check();
  await dialog.getByRole("button", { name: "保存" }).click();
  await page.locator(".provider-item").filter({ hasText: "gamma" }).waitFor();
  assert.equal(await page.locator(".provider-group").count(), 1);
  assert.equal(await page.locator(".provider-item").count(), 3);
  await page.screenshot({
    path: "output/playwright/model-management.png",
    fullPage: true,
  });
  console.log(JSON.stringify({ ok: true, models: ["alpha", "beta", "gamma"] }));
} finally {
  const pid = app.process().pid;
  if (pid)
    await new Promise<void>((resolve) => {
      execFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], () =>
        resolve(),
      );
    });
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
