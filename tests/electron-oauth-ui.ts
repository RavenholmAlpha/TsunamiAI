import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright";
import { SecretStore } from "../src/runtime/secrets.js";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-oauth-ui-"));
const profile = path.join(root, "profile");
await fs.mkdir(profile, { recursive: true });
await new SecretStore(profile).set(
  "oauth:openai-codex",
  JSON.stringify({
    type: "oauth",
    access: "fixture-access",
    refresh: "fixture-refresh",
    expires: Date.now() + 3_600_000,
    accountId: "fixture-account",
  }),
);

const app = await electron.launch({
  executablePath: path.resolve("node_modules/electron/dist/electron.exe"),
  args: [path.resolve("."), `--user-data-dir=${profile}`],
  timeout: 30_000,
});
try {
  const actualProfile = await app.evaluate(({ app }) =>
    app.getPath("userData"),
  );
  assert.equal(path.resolve(actualProfile), path.resolve(profile));
  const page = await app.firstWindow();
  await page.locator(".host-dot.ready").first().waitFor({ timeout: 20_000 });
  await page.locator(".nav-settings").click();
  await page.getByRole("button", { name: /添加供应商/ }).click();
  const dialog = page.locator(".modal").last();
  await dialog.getByLabel("协议").selectOption("openai-codex");
  assert.equal(await dialog.getByLabel("模型 ID").inputValue(), "gpt-5.6-luna");
  assert.equal(
    await dialog.getByLabel("Base URL").inputValue(),
    "https://chatgpt.com/backend-api",
  );
  assert.equal(
    await dialog.getByLabel("Base URL").getAttribute("readonly"),
    "",
  );
  await dialog.getByText("已连接 ChatGPT", { exact: false }).waitFor();
  assert.equal(
    await dialog.getByRole("button", { name: "保存" }).isEnabled(),
    true,
  );
  await dialog.getByRole("button", { name: "保存" }).click();
  const provider = page
    .locator(".provider-item")
    .filter({ hasText: "gpt-5.6-luna" });
  await provider.waitFor();
  assert.equal(await provider.count(), 1);
  await provider.getByRole("button", { name: "编辑" }).click();
  const editDialog = page.locator(".modal").last();
  await editDialog.getByRole("button", { name: "注销" }).click();
  await editDialog.getByText("尚未登录 ChatGPT").waitFor();
  assert.equal(
    await editDialog.getByRole("button", { name: "保存" }).isEnabled(),
    false,
  );
  console.log(
    JSON.stringify({
      ok: true,
      provider: "openai-codex",
      oauthUi: "connected-and-signed-out",
    }),
  );
} finally {
  const pid = app.process().pid;
  if (pid) {
    await new Promise<void>((resolve) => {
      execFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], () =>
        resolve(),
      );
    });
  }
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
