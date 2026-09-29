import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { _electron as electron } from "playwright";

const executable = path.resolve(
  process.argv[2] ?? "dist/win-unpacked/TSUNAMI.exe",
);
const dataDir = await fs.mkdtemp(
  path.join(os.tmpdir(), "tsunami-electron-smoke-"),
);
const projectRoot = path.join(dataDir, "fixture-project");
await fs.mkdir(projectRoot);
await fs.mkdir(path.resolve("artifacts/screenshots"), { recursive: true });
await fs.writeFile(
  path.join(projectRoot, "index.html"),
  "<!doctype html><title>TSUNAMI browser fixture</title><h1>Browser ready</h1>",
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
  const project = await page.evaluate(async (rootPath) => {
    const created = (await window.tsunami.request("createProject", {
      rootPath,
      name: "Workspace fixture",
    })) as { id: string };
    await window.tsunami.request("createSession", {
      projectId: created.id,
      title: "Smoke session",
    });
    await window.tsunami.request("saveProvider", {
      id: "smoke-provider",
      name: "Smoke model",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:9/v1",
      modelId: "fixture",
      images: true,
      enabled: true,
    });
    return created;
  }, projectRoot);
  await page.reload();
  await page.locator(".host-dot.ready").first().waitFor({ timeout: 20_000 });
  await page.locator(".conversation-column .composer textarea").waitFor();
  const rail = page.locator(".right-dock-rail");
  await rail.getByRole("button", { name: "终端" }).click();
  await page.locator(".terminal-tab-dot.live").waitFor({ timeout: 15_000 });
  await page.screenshot({
    path: path.resolve("artifacts/screenshots/tsunami-terminal.png"),
  });
  const terminalsBefore = await page.evaluate(
    (projectId) =>
      window.tsunami.request("terminalList", { projectId }) as Promise<
        Array<{ terminalId: string }>
      >,
    project.id,
  );
  assert.equal(terminalsBefore.length, 1);
  await rail.getByRole("button", { name: "文件" }).click();
  await page.locator(".file-explorer").waitFor();
  await page
    .locator(".file-tree-row")
    .filter({ hasText: "index.html" })
    .click();
  await page.locator(".file-viewer-code").getByText("Browser ready").waitFor();
  await page.screenshot({
    path: path.resolve("artifacts/screenshots/tsunami-files.png"),
  });
  await rail.getByRole("button", { name: "终端" }).click();
  await page.locator(".terminal-tab-dot.live").waitFor();
  const terminalsAfter = await page.evaluate(
    (projectId) =>
      window.tsunami.request("terminalList", { projectId }) as Promise<
        Array<{ terminalId: string }>
      >,
    project.id,
  );
  assert.deepEqual(
    terminalsAfter.map((item) => item.terminalId),
    terminalsBefore.map((item) => item.terminalId),
  );

  await rail.getByRole("button", { name: "浏览器" }).click();
  const fixtureUrl = pathToFileURL(path.join(projectRoot, "index.html")).href;
  await page.getByRole("textbox", { name: "网页地址" }).fill(fixtureUrl);
  await page.getByRole("button", { name: "前往" }).click();
  await page.waitForFunction(async (url) => {
    const surface = window.tsunami.browserSurface;
    if (!surface) return false;
    const state = await surface.state();
    return state.tabs.some(
      (tab) => tab.url === url && !tab.loading && !tab.error,
    );
  }, fixtureUrl);
  const nativePage = await app.evaluate(async ({ webContents }, url) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const contents = webContents
        .getAllWebContents()
        .find((item) => item.getURL() === url && !item.isLoading());
      if (contents) {
        const text = await contents.executeJavaScript(
          "document.body.innerText",
        );
        const capture = await contents.capturePage();
        return {
          text: String(text),
          size: capture.getSize(),
          png: capture.toPNG().toString("base64"),
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return null;
  }, fixtureUrl);
  const browserContents = await app.evaluate(({ webContents }) =>
    webContents.getAllWebContents().map((contents) => ({
      id: contents.id,
      type: contents.getType(),
      url: contents.getURL(),
      loading: contents.isLoading(),
      destroyed: contents.isDestroyed(),
    })),
  );
  const browserState = await page.evaluate(async () => ({
    state: await window.tsunami.browserSurface?.state(),
    viewport: document
      .querySelector(".browser-native-viewport")
      ?.getBoundingClientRect()
      .toJSON(),
  }));
  assert.ok(
    nativePage,
    `Native browser view is missing: ${JSON.stringify({ browserContents, browserState })}`,
  );
  assert.match(nativePage.text, /Browser ready/);
  assert.ok(nativePage.size.width > 0 && nativePage.size.height > 0);
  await fs.writeFile(
    path.resolve("artifacts/screenshots/tsunami-browser-native.png"),
    Buffer.from(nativePage.png, "base64"),
  );
  await page.screenshot({
    path: path.resolve("artifacts/screenshots/tsunami-browser.png"),
  });
  await rail.getByRole("button", { name: "聊天" }).click();
  await page.getByRole("textbox", { name: "侧边聊天消息" }).waitFor();
  await page.getByRole("button", { name: "选择模型" }).click();
  await page.locator(".model-picker-popover").waitFor();
  const popoverVisible = await page
    .locator(".model-picker-popover")
    .evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return Boolean(
        document
          .elementFromPoint(bounds.right - 12, bounds.top + 40)
          ?.closest(".model-picker-popover"),
      );
    });
  assert.equal(popoverVisible, true, "Model picker is behind the right dock");
  await page.screenshot({
    path: path.resolve("artifacts/screenshots/tsunami-model-picker.png"),
  });
  await page.getByRole("button", { name: "选择模型" }).click();

  await page
    .locator(".conversation-column .composer textarea")
    .evaluate((textarea) => {
      const bytes = Uint8Array.from(
        atob(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/3ioAAAAASUVORK5CYII=",
        ),
        (char) => char.charCodeAt(0),
      );
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], "pixel.png", { type: "image/png" }));
      textarea.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: transfer,
        }),
      );
    });
  await page.locator(".composer-attachment img").waitFor();
  const thumbnailLoaded = await page
    .locator(".composer-attachment img")
    .evaluate((image) => {
      const thumbnail = image as HTMLImageElement;
      return thumbnail.complete && thumbnail.naturalWidth > 0;
    });
  assert.equal(thumbnailLoaded, true, "Pasted image thumbnail did not load");
  await page.screenshot({
    path: path.resolve("artifacts/screenshots/tsunami-attachment.png"),
  });
  await page.getByRole("button", { name: "移除 pixel.png" }).click();
  assert.equal(await page.locator(".composer-attachment").count(), 0);
  await page.screenshot({
    path: path.resolve("artifacts/screenshots/tsunami-light-zh.png"),
    fullPage: true,
  });
  const settings = page.getByRole("button", { name: /设置|Settings/ });
  await settings.click();
  await page.getByRole("button", { name: "深色主题" }).click();
  await page.locator('html[data-theme="dark"]').waitFor();
  await page.getByRole("tab", { name: "常规" }).click();
  await page.getByRole("button", { name: "English", exact: true }).click();
  await page.locator('html[lang="en-US"]').waitFor();
  const languageSaved = await page.evaluate(async () => {
    for (let attempt = 0; attempt < 30; attempt++) {
      const snapshot = (await window.tsunami.request("snapshot")) as {
        settings: { language: string };
      };
      if (snapshot.settings.language === "en-US") return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  });
  assert.equal(languageSaved, true, "English setting did not persist");
  await page.reload();
  await page.locator('html[lang="en-US"][data-theme="dark"]').waitFor();
  await page
    .locator(".right-dock-rail")
    .getByRole("button", { name: "Chat" })
    .waitFor();
  const appearance = await page.evaluate(async () => {
    const snapshot = (await window.tsunami.request("snapshot")) as {
      settings: { language: string; theme: string };
    };
    return {
      settings: snapshot.settings,
      theme: document.documentElement.dataset.theme,
      background: getComputedStyle(document.body).backgroundColor,
    };
  });
  assert.equal(appearance.settings.language, "en-US");
  assert.equal(appearance.settings.theme, "dark");
  assert.equal(appearance.theme, "dark");
  assert.equal(appearance.background, "rgb(22, 22, 23)");
  await page.screenshot({
    path: path.resolve("artifacts/screenshots/tsunami-dark-en.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".right-dock.narrow.open").waitFor();
  const topbarBounds = await page.evaluate(() => {
    const breadcrumbs = document.querySelector(".topbar .breadcrumbs");
    const picker = document.querySelector(".topbar .model-picker");
    const actions = document.querySelector(".topbar .top-actions");
    if (!breadcrumbs || !picker || !actions) return null;
    return {
      breadcrumbRight:
        breadcrumbs.lastElementChild?.getBoundingClientRect().right ?? 0,
      pickerLeft: picker.getBoundingClientRect().left,
      pickerRight: picker.getBoundingClientRect().right,
      actionsRight:
        actions.lastElementChild?.getBoundingClientRect().right ?? 0,
    };
  });
  assert.ok(topbarBounds, "Workspace topbar is missing");
  assert.ok(
    topbarBounds.breadcrumbRight + 4 <= topbarBounds.pickerLeft &&
      topbarBounds.pickerRight <= 390 &&
      topbarBounds.actionsRight <= 390,
    `Workspace topbar controls overlap: ${JSON.stringify(topbarBounds)}`,
  );
  const narrowWidth = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
  }));
  assert.equal(narrowWidth.viewport, 390);
  assert.ok(
    narrowWidth.document <= 390,
    "Narrow layout overflows horizontally",
  );
  await page.screenshot({
    path: path.resolve("artifacts/screenshots/tsunami-narrow-dock.png"),
  });
  await page.keyboard.press("Escape");
  await page.locator(".right-dock:not(.open)").waitFor();
  await page.screenshot({
    path: path.resolve("artifacts/screenshots/tsunami-narrow-chat.png"),
  });
  await page.locator(".sidebar-expand-hint-btn").click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.locator(".topbar-settings").waitFor();
  await page.keyboard.press("Escape");
  const settingsLayout = await page.evaluate(() => {
    const selectors = [
      ".settings-aux-view",
      ".aux-head p",
      ".appearance-settings-view",
      ".theme-cards-row",
      ".theme-card:last-child",
      ".theme-diff-preview-box",
    ];
    return Object.fromEntries(
      selectors.map((selector) => {
        const element = document.querySelector(selector);
        const rect = element?.getBoundingClientRect();
        return [
          selector,
          rect
            ? { left: rect.left, right: rect.right, width: rect.width }
            : null,
        ];
      }),
    );
  });
  assert.ok(
    Object.values(settingsLayout).every(
      (rect) => rect && rect.left >= 0 && rect.right <= 390,
    ),
    `Narrow settings content is clipped: ${JSON.stringify(settingsLayout)}`,
  );
  const settingsRows = await page
    .locator(".appearance-custom-card .custom-row")
    .evaluateAll((rows) =>
      rows.map((row) => ({
        labelWidth:
          row.querySelector(".custom-label")?.getBoundingClientRect().width ??
          0,
        controlsRight:
          row.querySelector(".custom-controls")?.getBoundingClientRect()
            .right ?? 0,
      })),
    );
  assert.ok(
    settingsRows.every(
      (row) => row.labelWidth >= 80 && row.controlsRight <= 390,
    ),
    `Narrow settings controls squeeze their labels: ${JSON.stringify(settingsRows)}`,
  );
  await page.screenshot({
    path: path.resolve("artifacts/screenshots/tsunami-narrow-settings.png"),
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
        "artifacts/screenshots/tsunami-terminal.png",
        "artifacts/screenshots/tsunami-files.png",
        "artifacts/screenshots/tsunami-browser.png",
        "artifacts/screenshots/tsunami-browser-native.png",
        "artifacts/screenshots/tsunami-model-picker.png",
        "artifacts/screenshots/tsunami-attachment.png",
        "artifacts/screenshots/tsunami-narrow-dock.png",
        "artifacts/screenshots/tsunami-narrow-chat.png",
        "artifacts/screenshots/tsunami-narrow-settings.png",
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
