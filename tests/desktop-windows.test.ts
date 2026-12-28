import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  type ElectronApplication,
  _electron as electron,
  type Page,
} from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RuntimeHost } from "../src/runtime/host";
import { createGroundedSolveReport } from "../src/runtime/sci/sci-report-store";
import type { RunEvent } from "../src/shared/contracts";

/** The built main process with its two kinds of windows; needs `npm run build`. */
describe("windows of the desktop app", () => {
  const onMac = it.runIf(process.platform === "darwin");
  let root: string;
  let host: RuntimeHost;
  let app: ElectronApplication;
  let main: Page;
  let extra: Page;
  let projectId: string;
  let sessionId: string;

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-win-"));
    const project = path.join(root, "project");
    await fs.mkdir(project);
    host = new RuntimeHost(path.join(root, "data"));
    await host.start();
    projectId = host.store.createProject({ rootPath: project }).id;
    sessionId = host.store.createSession(projectId, "Second").id;
    // The main window opens the session that was changed last.
    await new Promise((resolve) => setTimeout(resolve, 5));
    host.store.createSession(projectId, "First");
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env))
      if (
        value !== undefined &&
        !["ELECTRON_RUN_AS_NODE", "VITE_DEV_SERVER_URL"].includes(key)
      )
        env[key] = value;
    env.TSUNAMI_WINDOWS_DATA = path.join(root, "data");
    app = await electron.launch({
      executablePath: createRequire(import.meta.url)("electron") as string,
      args: [
        path.resolve("tests/desktop-windows.fixture.cjs"),
        `--user-data-dir=${path.join(root, "data")}`,
      ],
      env,
    });
    main = await app.firstWindow();
    await main.locator(".app-shell").waitFor();
    const opened = app.waitForEvent("window");
    await main.evaluate(
      (id) => window.tsunami.openSessionWindow(id),
      sessionId,
    );
    extra = await opened;
    await extra.locator(".app-shell").waitFor();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await host?.stop();
    await fs.rm(root, { recursive: true, force: true });
  });

  const emit = (event: Partial<RunEvent>) =>
    (host as unknown as { emit(event: Partial<RunEvent>): void }).emit(event);
  /** Lets the windows paint and the main process handle what they sent. */
  const settle = () => main.waitForTimeout(300);

  it("shows an answer in a session window while it is being written", async () => {
    const runId = "run_windows_fixture";
    emit({ type: "run.started", projectId, sessionId, runId, payload: {} });
    emit({
      type: "assistant.delta",
      projectId,
      sessionId,
      runId,
      payload: { text: "half an answer" },
    });
    // Without events the window would only ask for the state every 15 seconds.
    await extra.getByText("half an answer").first().waitFor({ timeout: 5_000 });
  });

  it("offers the clipboard commands on a right click in text", async () => {
    await app.evaluate(({ Menu }) => {
      const shown: string[][] = [];
      (globalThis as unknown as { shown: string[][] }).shown = shown;
      Menu.prototype.popup = function (this: Electron.Menu) {
        shown.push(this.items.map((item) => item.role ?? item.type));
      };
    });
    const shown = () =>
      app.evaluate(() =>
        (globalThis as unknown as { shown: string[][] }).shown.splice(0),
      );
    for (const page of [main, extra]) {
      const composer = page.locator(".composer textarea").first();
      await composer.fill("rate");
      await composer.click({ button: "right" });
      await settle();
      const [menu] = await shown();
      expect(menu).toEqual(
        expect.arrayContaining(["cut", "copy", "paste", "selectall"]),
      );
    }
    await main.locator(".titlebar-brand").click({ button: "right" });
    await settle();
    expect(await shown()).toEqual([]);
  });

  it("names every window after its session", async () => {
    const titles = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((win) => win.getTitle()),
    );
    expect(titles.sort()).toEqual([
      "First — TSUNAMI Sci",
      "Second — TSUNAMI Sci",
    ]);
  });

  it("notifies and opens a login page once, not once per window", async () => {
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as unknown as { opened: string[] }).opened = opened;
      shell.openExternal = async (url) => void opened.push(url);
    });
    for (const page of [main, extra])
      await page.evaluate(() => {
        const shown: string[] = [];
        document.hasFocus = () => false;
        Object.assign(window, {
          shown,
          Notification: class {
            static permission = "granted";
            onclick?: () => void;
            constructor(_title: string, options: { body: string }) {
              shown.push(options.body);
              Object.assign(window, { notification: this });
            }
          },
        });
      });
    const runId = "run_windows_fixture";
    emit({ type: "run.finished", projectId, sessionId, runId, payload: {} });
    emit({
      type: "oauth.auth_url",
      payload: { url: "https://login.example.invalid/" },
    });
    await settle();
    const notified = await Promise.all(
      [main, extra].map((page) =>
        page.evaluate(() => (window as unknown as { shown: string[] }).shown),
      ),
    );
    expect(notified.flat()).toEqual(["任务已完成"]);
    expect(
      await app.evaluate(
        () => (globalThis as unknown as { opened: string[] }).opened,
      ),
    ).toEqual(["https://login.example.invalid/"]);
  });

  it("shows the window and the session when its notification is clicked", async () => {
    const visible = () =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((win) => win.isVisible()),
      );
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.hide();
    });
    expect(await visible()).toEqual([false, false]);
    await main.evaluate(() =>
      (
        window as unknown as { notification: { onclick(): void } }
      ).notification.onclick(),
    );
    await settle();
    expect((await visible()).filter(Boolean)).toHaveLength(1);
    expect(await main.title()).toBe("Second — TSUNAMI Sci");
  });

  it("keeps the embedded browser inside its panel when the page is zoomed", async () => {
    const file = path.join(root, "project", "page.html");
    await fs.writeFile(file, "<title>Local page</title>");
    await main.getByRole("button", { name: "浏览器", exact: true }).click();
    await main.evaluate(
      ([url, project]) =>
        window.tsunami.browserSurface!.createTab(url!, project),
      [pathToFileURL(file).href, projectId],
    );
    for (const level of [0, 1, -1]) {
      await app.evaluate(({ BrowserWindow }, zoom) => {
        for (const win of BrowserWindow.getAllWindows())
          win.webContents.setZoomLevel(zoom);
      }, level);
      await vi.waitFor(async () => {
        const panel = await main
          .locator(".browser-native-viewport")
          .evaluate((element) => element.getBoundingClientRect().toJSON());
        const view = await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()
            .flatMap((win) => win.contentView.children)
            .map((child) => child.getBounds())
            .at(-1),
        );
        for (const side of ["x", "y", "width", "height"] as const)
          expect(
            Math.abs(view![side] - panel[side] * 1.2 ** level),
            `${side} at zoom level ${level}`,
          ).toBeLessThan(2);
      }, 5_000);
    }
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows())
        win.webContents.setZoomLevel(0);
    });
    await main.getByRole("button", { name: "浏览器", exact: true }).click();
  });

  it("saves a solve report where the user wants it, and answers with that place", async () => {
    const { reportId } = createGroundedSolveReport({
      projectRoot: path.join(root, "project"),
      projectId,
      sessionId,
      prompt: "推导横动量三角形积分雅可比",
      routeResult: {},
    });
    await app.evaluate(({ shell }) => {
      const revealed: string[] = [];
      Object.assign(globalThis, { revealed });
      shell.showItemInFolder = (file) => void revealed.push(file);
    });
    /** The answer to an export that the user puts at a place, or cancels without one. */
    const save = async (
      method: "exportReportHtmlDialog" | "exportReportPdf",
      filePath?: string,
    ) => {
      await app.evaluate(({ dialog }, place) => {
        const answer = { canceled: !place, filePath: place ?? "" };
        dialog.showSaveDialog = async () => answer;
      }, filePath);
      return main.evaluate(
        ([name, project, report]) =>
          window.tsunami[name]!(project, report).catch(String),
        [method, projectId, reportId] as const,
      );
    };
    const saved = [];
    for (const [method, name, start] of [
      ["exportReportHtmlDialog", "out.html", "<!doctype html>"],
      ["exportReportPdf", "out.pdf", "%PDF-"],
    ] as const) {
      const file = path.join(root, name);
      expect(await save(method, file)).toEqual({ ok: true, path: file });
      expect((await fs.readFile(file, "utf8")).startsWith(start)).toBe(true);
      saved.push(file);
      expect(await save(method)).toEqual({ ok: false, canceled: true });
      expect(await save(method, path.join(root, "missing", name))).toContain(
        "ENOENT",
      );
    }
    expect(
      await app.evaluate(
        () => (globalThis as unknown as { revealed: string[] }).revealed,
      ),
    ).toEqual(saved);
  });

  onMac("shows the menu bar in the language of the app", async () => {
    const titles = () =>
      app.evaluate(({ Menu }) =>
        Menu.getApplicationMenu()!.items.map((item) => item.label),
      );
    expect(await titles()).toEqual([
      "TSUNAMI Sci",
      "文件",
      "编辑",
      "显示",
      "窗口",
    ]);
    await main.evaluate(() =>
      window.tsunami.request("setSetting", {
        key: "language",
        value: "en-US",
      }),
    );
    expect(await titles()).toEqual([
      "TSUNAMI Sci",
      "File",
      "Edit",
      "View",
      "Window",
    ]);
    await main.evaluate(() =>
      window.tsunami.request("setSetting", {
        key: "language",
        value: "zh-CN",
      }),
    );
  });

  onMac("opens the settings from the menu bar", async () => {
    await app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()!.items[0]!.submenu!.items.find(
        ({ accelerator }) => accelerator === "Command+,",
      );
      item!.click();
    });
    await main.locator(".topbar-settings").waitFor({ timeout: 5_000 });
  });

  onMac(
    "keeps clear of the window buttons however far the page is zoomed",
    async () => {
      // Three buttons of 14 points with gaps of 9, measured on macOS 26.
      const buttons = { right: 14 + 60, bottom: 12 + 14 };
      for (const level of [0, -1, -2, 1]) {
        await app.evaluate(({ BrowserWindow }, zoom) => {
          for (const win of BrowserWindow.getAllWindows())
            win.webContents.setZoomLevel(zoom);
        }, level);
        await settle();
        const zoomed = await main.evaluate(() => {
          const edge = (selector: string) =>
            document.querySelector(selector)!.getBoundingClientRect();
          return {
            left: edge(".titlebar-left > button").left,
            bottom: edge(".custom-titlebar").bottom,
          };
        });
        const factor = 1.2 ** level;
        expect(
          zoomed.left * factor - buttons.right,
          `gap beside the buttons at zoom level ${level}`,
        ).toBeGreaterThan(6);
        expect(
          zoomed.bottom * factor - buttons.bottom,
          `title bar below the buttons at zoom level ${level}`,
        ).toBeGreaterThan(6);
      }
      await app.evaluate(({ BrowserWindow }) => {
        for (const win of BrowserWindow.getAllWindows())
          win.webContents.setZoomLevel(0);
      });
    },
  );

  onMac("leaves full screen before it hides the window", async () => {
    const calls = await app.evaluate(({ app, BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(
        (item) => !item.webContents.getURL().includes("standalone=1"),
      )!;
      const done: string[] = [];
      win.isFullScreen = () => true;
      win.setFullScreen = (on) => void done.push(`full screen ${on}`);
      win.hide = () => void done.push("hidden");
      win.close();
      win.emit("leave-full-screen");
      // Opened again before it has left full screen, it stays.
      win.close();
      app.emit("activate");
      win.emit("leave-full-screen");
      return done;
    });
    expect(calls).toEqual(["full screen false", "hidden", "full screen false"]);
  });

  // Last: Playwright waits for the blocked navigation before any further step.
  it("keeps every window on the app when a file or link wants to replace it", async () => {
    const file = path.join(root, "paper.txt");
    await fs.writeFile(file, "dropped");
    for (const page of [main, extra]) {
      await page.evaluate((url) => {
        location.href = url;
      }, pathToFileURL(file).href);
      await settle();
      expect(page.url()).toContain("index.html");
      expect(await page.locator(".app-shell").count()).toBe(1);
    }
  });
});
