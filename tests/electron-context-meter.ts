import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-context-ui-"));
const profile = path.join(root, "profile");
await fs.mkdir(profile, { recursive: true });
const app = await electron.launch({
  executablePath: path.resolve("node_modules/electron/dist/electron.exe"),
  args: [path.resolve("."), `--user-data-dir=${profile}`],
  timeout: 30_000,
});
try {
  const page = await app.firstWindow();
  await page.locator(".host-dot.ready").first().waitFor({ timeout: 25_000 });
  const project = path.join(root, "project");
  await fs.mkdir(project, { recursive: true });
  const created = await page.evaluate(async (rootPath) => {
    const project = (await window.tsunami.request("createProject", {
      rootPath,
    })) as { id: string };
    await window.tsunami.request("createSession", {
      projectId: project.id,
      contextMode: "smooth",
    });
    return project.id;
  }, project);
  assert.ok(created);
  await page.reload();
  await page.locator(".project-section").waitFor({ timeout: 20_000 });
  assert.ok(await page.locator(".project-tree-project").count());
  await page.locator(".project-tree-project").first().click();
  await page.locator(".context-meter").waitFor({ timeout: 20_000 });
  assert.ok(
    await page
      .locator(".context-picker-card")
      .filter({ hasText: /平滑|Smooth/ })
      .count(),
  );
  await page.locator(".nav-settings").click();
  assert.ok(await page.locator(".settings-management-links").count());
  await page.locator(".settings-management-links button").first().click();
  await page.locator(".project-tree-project").first().click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".mobile-context-choice select").waitFor();
  await page.locator(".mobile-context-choice select").selectOption("native");
  assert.equal(
    await page.locator(".mobile-context-choice select").inputValue(),
    "native",
  );
  await page.setViewportSize({ width: 1424, height: 837 });
  console.log(
    JSON.stringify({
      ok: true,
      contextBar: true,
      smoothMode: true,
      mobilePicker: true,
    }),
  );
} finally {
  const pid = app.process().pid;
  if (pid)
    await new Promise<void>((resolve) =>
      execFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], () =>
        resolve(),
      ),
    );
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
