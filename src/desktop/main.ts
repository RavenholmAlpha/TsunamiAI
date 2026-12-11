import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  session,
  shell,
  Tray,
  WebContentsView,
} from "electron";
import { isHostMethod, RuntimeHost } from "../runtime/host.js";
import { takePendingInstall } from "../runtime/update-manager.js";
import { selectUpdatePublicKey } from "../runtime/update-public-key.js";
import {
  type AppSnapshot,
  type HostMethod,
  PRODUCT,
} from "../shared/contracts.js";
import { isSafeExternalUrl } from "../shared/safe-url.js";
import {
  BrowserSurfaceManager,
  type BrowserViewLike,
  type BrowserWindowLike,
} from "./browser-surface.js";
import { connectOrLaunchHost, HostClient } from "./host-client.js";
import { trayIcon } from "./tray-icon.js";
import {
  loadWindowState,
  resizeRight,
  saveWindowState,
} from "./window-state.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const appIconPath = path.join(
  currentDir,
  "../..",
  app.isPackaged ? "dist-renderer" : "src/renderer/public",
  "branding/icon.png",
);
if (process.platform === "win32") {
  app.setAppUserModelId(PRODUCT.appId);
}
if (!app.isPackaged) {
  app.name = PRODUCT.devAppName;
} else {
  app.name = PRODUCT.name;
}
/** Development override only; packaged builds are pinned to their bundled key. */
async function readUpdatePublicKey(): Promise<string | undefined> {
  let bundled: string | undefined;
  try {
    bundled = await fs.readFile(
      path.join(process.resourcesPath, "update-public.pem"),
      "utf8",
    );
  } catch {
    bundled = undefined;
  }
  return selectUpdatePublicKey(
    app.isPackaged,
    process.env.TSUNAMI_UPDATE_PUBLIC_KEY,
    bundled,
  );
}

const isHostProcess = process.argv.includes("--host");
const dataDirArg = process.argv
  .find((arg) => arg.startsWith("--data-dir="))
  ?.slice("--data-dir=".length);
let mainWindow: BrowserWindow | undefined;
/** Extra windows opened via "Open in → New window", each pinned to one session. */
const sessionWindows = new Set<BrowserWindow>();
let browserSurface: BrowserSurfaceManager | undefined;
let tray: Tray | undefined;
let hostClient: HostClient | undefined;
let hostProcess: ReturnType<typeof spawn> | undefined;
let isQuitting = false;

if (isHostProcess) {
  app
    .whenReady()
    .then(async () => {
      const dataDir = dataDirArg
        ? path.resolve(dataDirArg)
        : app.getPath("userData");
      const host = new RuntimeHost(dataDir, undefined, {
        manifestPublicKey: await readUpdatePublicKey(),
        // Packaged builds must never install an unsigned update.
        requireSignature: app.isPackaged,
      });
      await host.start();
      let stopped = false;
      const stop = () => {
        void host.stop().then(
          () => {
            stopped = true;
            app.quit();
          },
          (error) => {
            console.error("Host finalization failed", error);
            app.exit(1);
          },
        );
      };
      process.once("SIGTERM", stop);
      process.once("SIGINT", stop);
      app.on("before-quit", (event) => {
        if (!stopped) {
          event.preventDefault();
          stop();
        }
      });
    })
    .catch((error) => {
      console.error(error);
      app.exit(1);
    });
} else {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) app.quit();
  else {
    app.on("second-instance", () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    });
    app
      .whenReady()
      .then(async () => {
        console.log("[Main] App ready, ensuring host...");
        const dataDir = app.getPath("userData");
        await ensureHost(dataDir);
        console.log("[Main] Host ready, connecting client...");
        hostClient = new HostClient(dataDir);
        hostClient.onEvent((event) =>
          mainWindow?.webContents.send("tsunami:event", event),
        );
        await hostClient.connect();
        console.log("[Main] Client connected, creating window...");
        installPlatformMenu();
        createWindow();
        createTray();
        app.on("activate", () => {
          if (!mainWindow) createWindow();
          else mainWindow.show();
        });
        app.on("window-all-closed", () => {
          if (process.platform !== "darwin" && !app.isPackaged) {
            isQuitting = true;
            app.quit();
          }
        });
        app.on("before-quit", () => {
          isQuitting = true;
          // Hand a prepared, re-verified installer to the OS as we exit.
          const pending = app.isPackaged
            ? takePendingInstall(dataDir)
            : undefined;
          if (pending) {
            try {
              spawn(pending.artifactPath, [], {
                detached: true,
                stdio: "ignore",
                windowsHide: false,
              }).unref();
            } catch (error) {
              console.error("[Main] Launching update installer failed:", error);
            }
          }
          if (!app.isPackaged && hostProcess && !hostProcess.killed) {
            try {
              hostProcess.kill();
            } catch {
              /* ignore */
            }
          }
        });
      })
      .catch((error) => {
        console.error("[Main] Error during startup:", error);
        dialog.showErrorBox(
          `${PRODUCT.name} Runtime Host`,
          error instanceof Error ? error.message : String(error),
        );
        app.quit();
      });
  }
}

function createWindow(): void {
  const stateDir = app.getPath("userData");
  const saved = loadWindowState(
    stateDir,
    screen.getAllDisplays().map((display) => display.workArea),
    { width: 1024, height: 680 },
  );
  const isMac = process.platform === "darwin";
  mainWindow = new BrowserWindow({
    width: saved?.bounds.width ?? 1440,
    height: saved?.bounds.height ?? 900,
    ...(saved ? { x: saved.bounds.x, y: saved.bounds.y } : {}),
    minWidth: 1024,
    minHeight: 680,
    title: PRODUCT.name,
    icon: appIconPath,
    backgroundColor: "#FAFAF8",
    ...(isMac
      ? {
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: { x: 14, y: 14 },
        }
      : { frame: false }),
    show: true,
    webPreferences: {
      preload: path.join(currentDir, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  browserSurface = new BrowserSurfaceManager(
    mainWindow as unknown as BrowserWindowLike,
    () =>
      new WebContentsView({
        webPreferences: {
          partition: "persist:tsunami-browser",
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      }) as unknown as BrowserViewLike,
    (state) =>
      mainWindow?.webContents.send("tsunami:browser-surface-state", state),
  );
  const browserSession = session.fromPartition("persist:tsunami-browser");
  browserSession.setPermissionRequestHandler(
    (_contents, _permission, callback) => callback(false),
  );
  browserSession.setPermissionCheckHandler(() => false);
  mainWindow.on("closed", () => {
    browserSurface?.dispose();
    browserSurface = undefined;
    mainWindow = undefined;
  });
  mainWindow.on("maximize", () => {
    mainWindow?.webContents.send("tsunami:window-maximized-change", true);
  });
  mainWindow.on("unmaximize", () => {
    mainWindow?.webContents.send("tsunami:window-maximized-change", false);
  });
  mainWindow.once("ready-to-show", () => {
    console.log("[Main] Window ready-to-show");
    mainWindow?.show();
    mainWindow?.focus();
  });
  mainWindow.webContents.on(
    "console-message",
    (_event, level, message, line, sourceId) => {
      console.log(`[Renderer ${level}]: ${message} (${sourceId}:${line})`);
    },
  );
  mainWindow.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, validatedURL) => {
      console.error(
        `[Renderer fail]: ${errorCode} ${errorDescription} (${validatedURL})`,
      );
    },
  );
  if (saved?.maximized) mainWindow.maximize();
  mainWindow.on("close", (event) => {
    if (mainWindow && !mainWindow.isDestroyed())
      saveWindowState(stateDir, {
        bounds: mainWindow.getNormalBounds(),
        maximized: mainWindow.isMaximized(),
      });
    if (!isQuitting) {
      if (!app.isPackaged) {
        isQuitting = true;
        app.quit();
        return;
      }
      event.preventDefault();
      mainWindow?.hide();
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url);
    return { action: "deny" };
  });
  // The renderer must never navigate away from the app shell; external links
  // go to the OS browser instead (if they pass the protocol allowlist).
  const blockNavigation = (event: Electron.Event, url: string) => {
    if (url === mainWindow?.webContents.getURL()) return;
    event.preventDefault();
    openExternalSafely(url);
  };
  mainWindow.webContents.on("will-navigate", blockNavigation);
  mainWindow.webContents.on("will-redirect", blockNavigation);
  mainWindow.webContents.session.setPermissionRequestHandler(
    (_contents, permission, callback) => {
      callback(ALLOWED_PERMISSIONS.has(permission));
    },
  );
  mainWindow.webContents.session.setPermissionCheckHandler(
    (_contents, permission) => ALLOWED_PERMISSIONS.has(permission),
  );
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    console.log("[Main] Loading dev URL:", devUrl);
    void mainWindow.loadURL(devUrl);
  } else if (!app.isPackaged) {
    fetch("http://127.0.0.1:5173")
      .then(() => {
        console.log(
          "[Main] Detected active Vite dev server, loading http://127.0.0.1:5173",
        );
        void mainWindow?.loadURL("http://127.0.0.1:5173");
      })
      .catch(() => {
        const htmlPath = path.join(
          currentDir,
          "../../dist-renderer/index.html",
        );
        console.log("[Main] Vite server not running, loading file:", htmlPath);
        void mainWindow?.loadFile(htmlPath);
      });
  } else {
    const htmlPath = path.join(currentDir, "../../dist-renderer/index.html");
    console.log("[Main] Loading file:", htmlPath);
    void mainWindow.loadFile(htmlPath);
  }
}

function createTray(): void {
  try {
    const brandIcon = nativeImage.createFromPath(appIconPath);
    tray = new Tray(
      brandIcon.isEmpty()
        ? trayIcon(nativeImage)
        : brandIcon.resize({ width: 16, height: 16 }),
    );
    tray.setToolTip(PRODUCT.name);
    const showWindow = () => {
      if (!mainWindow) createWindow();
      mainWindow?.show();
      mainWindow?.focus();
    };
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: `Show ${PRODUCT.name}`, click: showWindow },
        { type: "separator" },
        {
          label: "Quit",
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ]),
    );
    if (process.platform !== "darwin") {
      tray.on("click", () => {
        if (mainWindow?.isVisible()) mainWindow.hide();
        else showWindow();
      });
    }
  } catch {
    /* tray icons are optional on restricted Windows sessions */
  }
}

async function ensureHost(dataDir: string): Promise<void> {
  await connectOrLaunchHost(dataDir, () => {
    const args = app.isPackaged
      ? ["--host", `--data-dir=${dataDir}`]
      : [app.getAppPath(), "--host", `--data-dir=${dataDir}`];
    hostProcess = spawn(process.execPath, args, {
      detached: app.isPackaged,
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env, TSUNAMI_HOST: "1" },
    });
    if (app.isPackaged) hostProcess.unref();
    return new Promise<void>((resolve, reject) => {
      hostProcess!.once("spawn", resolve);
      hostProcess!.once("error", reject);
    });
  });
}

function registerIpc(): void {
  const projectRootFor = async (projectId: unknown): Promise<string> => {
    if (typeof projectId !== "string" || !projectId)
      throw new Error("Invalid project ID");
    if (!hostClient) throw new Error("Runtime Host is not ready");
    const snapshot = (await hostClient.request("snapshot")) as AppSnapshot;
    const root = snapshot.projects.find(
      (project) => project.id === projectId,
    )?.rootPath;
    if (!root) throw new Error("Project not found");
    return root;
  };
  const requireSurface = (sender: Electron.WebContents) => {
    assertTrustedRenderer(sender);
    if (!browserSurface) throw new Error("Browser surface is not ready");
    return browserSurface;
  };
  const requireTabId = (value: unknown): string => {
    if (typeof value !== "string" || !value.startsWith("web_"))
      throw new Error("Invalid browser tab ID");
    return value;
  };
  const requireUrl = (value: unknown): string => {
    if (typeof value !== "string" || !value.trim() || value.length > 8192)
      throw new Error("Invalid browser URL");
    return value;
  };
  ipcMain.handle("tsunami:browser-state", (event) =>
    requireSurface(event.sender).state(),
  );
  ipcMain.handle(
    "tsunami:browser-create-tab",
    async (event, url: unknown, projectId?: unknown) => {
      const surface = requireSurface(event.sender);
      let projectRoot: string | undefined;
      if (projectId !== undefined)
        projectRoot = await projectRootFor(projectId);
      await surface.createTab(requireUrl(url), projectRoot);
      return surface.state();
    },
  );
  ipcMain.handle("tsunami:browser-select-tab", (event, id: unknown) =>
    requireSurface(event.sender).selectTab(requireTabId(id)),
  );
  ipcMain.handle("tsunami:browser-close-tab", (event, id: unknown) =>
    requireSurface(event.sender).closeTab(requireTabId(id)),
  );
  ipcMain.handle(
    "tsunami:browser-navigate",
    async (event, id: unknown, url: unknown) =>
      requireSurface(event.sender).navigate(requireTabId(id), requireUrl(url)),
  );
  ipcMain.handle("tsunami:browser-back", (event, id: unknown) =>
    requireSurface(event.sender).goBack(requireTabId(id)),
  );
  ipcMain.handle("tsunami:browser-forward", (event, id: unknown) =>
    requireSurface(event.sender).goForward(requireTabId(id)),
  );
  ipcMain.handle("tsunami:browser-reload", (event, id: unknown) =>
    requireSurface(event.sender).reload(requireTabId(id)),
  );
  ipcMain.handle("tsunami:browser-bounds", (event, bounds: unknown) => {
    const surface = requireSurface(event.sender);
    if (!bounds || typeof bounds !== "object" || Array.isArray(bounds))
      throw new Error("Invalid browser bounds");
    surface.setBounds(
      bounds as { x: number; y: number; width: number; height: number },
    );
  });
  ipcMain.handle("tsunami:browser-visible", (event, visible: unknown) => {
    const surface = requireSurface(event.sender);
    if (typeof visible !== "boolean")
      throw new Error("Invalid browser visibility");
    surface.setVisible(visible);
  });
  type RequestState = {
    pending: Map<string, AbortController>;
    cancelled: Set<string>;
    completed: Set<string>;
  };
  const requestStates = new Map<number, RequestState>();
  const stateFor = (sender: Electron.WebContents): RequestState => {
    let state = requestStates.get(sender.id);
    if (state) return state;
    state = { pending: new Map(), cancelled: new Set(), completed: new Set() };
    const owned = state;
    const clear = () => {
      for (const controller of owned.pending.values()) controller.abort();
      owned.pending.clear();
      owned.cancelled.clear();
      owned.completed.clear();
    };
    sender.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) clear();
    });
    sender.once("destroyed", () => {
      clear();
      requestStates.delete(sender.id);
    });
    requestStates.set(sender.id, state);
    return state;
  };
  const remember = (set: Set<string>, id: string) => {
    set.add(id);
    if (set.size > 1024) set.delete(set.values().next().value!);
  };
  ipcMain.on("tsunami:cancel-request", (event, requestId: unknown) => {
    assertTrustedRenderer(event.sender);
    if (typeof requestId !== "string" || !requestId || requestId.length > 200)
      return;
    const state = stateFor(event.sender);
    if (state.completed.has(requestId)) return;
    const controller = state.pending.get(requestId);
    if (controller) controller.abort();
    else remember(state.cancelled, requestId);
  });
  ipcMain.handle(
    "tsunami:request",
    async (
      event,
      method: HostMethod,
      params?: Record<string, unknown>,
      options: {
        requestId?: string;
        operationId?: string;
        timeoutMs?: number;
      } = {},
    ) => {
      assertTrustedRenderer(event.sender);
      if (!isHostMethod(method)) throw new Error("Unsupported host method");
      if (
        params !== undefined &&
        (params === null || typeof params !== "object" || Array.isArray(params))
      )
        throw new Error("Invalid params");
      if (!hostClient) throw new Error("Runtime Host is not ready");
      const requestId =
        typeof options.requestId === "string"
          ? options.requestId
          : crypto.randomUUID();
      if (!requestId || requestId.length > 200)
        throw new Error("Invalid requestId");
      const state = stateFor(event.sender);
      if (state.pending.has(requestId) || state.completed.has(requestId))
        throw new Error("Duplicate requestId");
      const controller = new AbortController();
      if (state.cancelled.delete(requestId)) controller.abort();
      state.pending.set(requestId, controller);
      try {
        return await hostClient.request(method, params, {
          requestId,
          operationId: options.operationId,
          timeoutMs: options.timeoutMs,
          signal: controller.signal,
        });
      } finally {
        if (state.pending.get(requestId) === controller) {
          state.pending.delete(requestId);
          remember(state.completed, requestId);
        }
      }
    },
  );
  ipcMain.handle("tsunami:pick-project", async (event) => {
    assertTrustedRenderer(event.sender);
    const result = await dialog.showOpenDialog({
      title: "Open project",
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? undefined : result.filePaths[0];
  });
  ipcMain.handle("tsunami:pick-file", async (event) => {
    assertTrustedRenderer(event.sender);
    const result = await dialog.showOpenDialog({
      title: "Attach file",
      properties: ["openFile"],
    });
    return result.canceled ? undefined : result.filePaths[0];
  });
  ipcMain.handle("tsunami:pick-literature-files", async (event) => {
    assertTrustedRenderer(event.sender);
    const result = await dialog.showOpenDialog({
      title: "Select scientific literature files (PDF / TeX / Markdown / TXT)",
      properties: ["openFile", "multiSelections"],
      filters: [
        {
          name: "Scientific Literature",
          extensions: ["pdf", "tex", "md", "markdown", "txt"],
        },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    return result.canceled || result.filePaths.length === 0
      ? undefined
      : result.filePaths;
  });
  ipcMain.handle("tsunami:pick-literature-folder", async (event) => {
    assertTrustedRenderer(event.sender);
    const result = await dialog.showOpenDialog({
      title: "Select literature folder for batch ingestion",
      properties: ["openDirectory"],
    });
    return result.canceled ? undefined : result.filePaths[0];
  });
  ipcMain.handle(
    "tsunami:reveal-project-file",
    async (event, projectId: unknown, relativePath: unknown) => {
      assertTrustedRenderer(event.sender);
      if (
        typeof relativePath !== "string" ||
        !relativePath ||
        relativePath.length > 4096
      )
        throw new Error("Invalid project file path");
      const root = await fs.realpath(await projectRootFor(projectId));
      const target = await fs.realpath(path.resolve(root, relativePath));
      const inside = path.relative(root, target);
      if (!inside || inside.startsWith("..") || path.isAbsolute(inside))
        throw new Error("Path is outside the project");
      shell.showItemInFolder(target);
    },
  );
  ipcMain.handle("tsunami:open-external", async (event, url: unknown) => {
    assertTrustedRenderer(event.sender);
    if (!isSafeExternalUrl(url))
      throw new Error("Refusing to open a non-http(s)/mailto URL");
    await shell.openExternal(url);
  });
  ipcMain.handle(
    "tsunami:open-project-in",
    async (event, projectId: unknown, target: unknown) => {
      assertTrustedRenderer(event.sender);
      const root = await fs.realpath(await projectRootFor(projectId));
      if (target === "explorer") {
        const error = await shell.openPath(root);
        if (error) throw new Error(error);
        return;
      }
      if (target === "vscode") {
        // vscode://file/<abs path> is registered by the VS Code installer.
        const normalized = root.replace(/\\/g, "/");
        const leading = normalized.startsWith("/") ? "" : "/";
        await shell.openExternal(
          `vscode://file${leading}${encodeURI(normalized)}`,
        );
        return;
      }
      throw new Error("Unknown open target");
    },
  );
  ipcMain.handle(
    "tsunami:open-session-window",
    async (event, sessionId: unknown) => {
      assertTrustedRenderer(event.sender);
      if (
        typeof sessionId !== "string" ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)
      )
        throw new Error("Invalid session ID");
      if (!mainWindow) throw new Error("Main window is not ready");
      const isMac = process.platform === "darwin";
      const win = new BrowserWindow({
        width: 1100,
        height: 800,
        minWidth: 720,
        minHeight: 520,
        title: PRODUCT.name,
        icon: appIconPath,
        backgroundColor: "#0B1214",
        ...(isMac
          ? {
              titleBarStyle: "hiddenInset" as const,
              trafficLightPosition: { x: 14, y: 14 },
            }
          : { frame: false }),
        webPreferences: {
          preload: path.join(currentDir, "preload.cjs"),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          spellcheck: true,
        },
      });
      sessionWindows.add(win);
      win.on("closed", () => sessionWindows.delete(win));
      win.webContents.setWindowOpenHandler(({ url }) => {
        openExternalSafely(url);
        return { action: "deny" };
      });
      const base = mainWindow.webContents.getURL().split("#")[0];
      await win.loadURL(
        `${base}#session=${encodeURIComponent(sessionId)}&standalone=1`,
      );
    },
  );
  ipcMain.handle("tsunami:close-window", async (event) => {
    assertTrustedRenderer(event.sender);
    const win = senderWindow(event.sender);
    if (win && win !== mainWindow) {
      win.close();
      return;
    }
    if (!app.isPackaged) {
      isQuitting = true;
      app.quit();
    } else {
      mainWindow?.hide();
    }
  });
  ipcMain.handle("tsunami:window-minimize", async (event) => {
    assertTrustedRenderer(event.sender);
    senderWindow(event.sender)?.minimize();
  });
  ipcMain.handle("tsunami:window-maximize", async (event) => {
    assertTrustedRenderer(event.sender);
    const win = senderWindow(event.sender);
    if (!win) return;
    if (win.isMaximized()) {
      win.unmaximize();
    } else {
      win.maximize();
    }
  });
  ipcMain.handle("tsunami:window-is-maximized", async (event) => {
    assertTrustedRenderer(event.sender);
    return senderWindow(event.sender)?.isMaximized() ?? false;
  });
  ipcMain.handle("tsunami:window-grow-right", async (event, delta: unknown) => {
    assertTrustedRenderer(event.sender);
    const win = senderWindow(event.sender);
    if (
      !win ||
      typeof delta !== "number" ||
      !Number.isFinite(delta) ||
      Math.abs(delta) > 4000 ||
      win.isMaximized() ||
      win.isFullScreen()
    )
      return 0;
    const bounds = win.getBounds();
    const { workArea } = screen.getDisplayMatching(bounds);
    const [minWidth] = win.getMinimumSize();
    const next = resizeRight(bounds, workArea, delta, minWidth || 0);
    if (next.applied !== 0) win.setBounds(next.bounds);
    return next.applied;
  });
  ipcMain.handle(
    "tsunami:export-report-html",
    async (event, projectId: unknown, reportId: unknown, theme?: unknown) => {
      assertTrustedRenderer(event.sender);
      if (typeof projectId !== "string" || typeof reportId !== "string") {
        throw new Error("Invalid projectId or reportId");
      }
      if (!hostClient) throw new Error("Runtime Host is not ready");
      const exported = (await hostClient.request("sciReportExportHtml", {
        projectId,
        reportId,
        defaultTheme: theme === "dark" ? "dark" : "light",
      })) as { absolutePath: string; html?: string };
      const parentWin = senderWindow(event.sender);
      const saveOpts = {
        title: "Export Standalone HTML Report",
        defaultPath: exported.absolutePath,
        filters: [{ name: "HTML Report", extensions: ["html"] }],
      };
      const saveResult = parentWin
        ? await dialog.showSaveDialog(parentWin, saveOpts)
        : await dialog.showSaveDialog(saveOpts);
      if (saveResult.canceled || !saveResult.filePath) {
        return { ok: false, canceled: true };
      }
      if (
        path.resolve(saveResult.filePath) !==
        path.resolve(exported.absolutePath)
      ) {
        if (typeof exported.html === "string") {
          await fs.writeFile(saveResult.filePath, exported.html, "utf8");
        } else {
          await fs.copyFile(exported.absolutePath, saveResult.filePath);
        }
      }
      shell.showItemInFolder(saveResult.filePath);
      return { ok: true, path: saveResult.filePath };
    },
  );
  ipcMain.handle(
    "tsunami:export-report-pdf",
    async (event, projectId: unknown, reportId: unknown) => {
      assertTrustedRenderer(event.sender);
      if (typeof projectId !== "string" || typeof reportId !== "string") {
        throw new Error("Invalid projectId or reportId");
      }
      if (!hostClient) throw new Error("Runtime Host is not ready");
      const exported = (await hostClient.request("sciReportExportHtml", {
        projectId,
        reportId,
        defaultTheme: "light",
      })) as { absolutePath: string };
      const defaultPdfPath = exported.absolutePath.replace(/\.html$/i, ".pdf");
      const parentWin = senderWindow(event.sender);
      const pdfSaveOpts = {
        title: "Export Academic PDF Report",
        defaultPath: defaultPdfPath,
        filters: [{ name: "PDF Document", extensions: ["pdf"] }],
      };
      const saveResult = parentWin
        ? await dialog.showSaveDialog(parentWin, pdfSaveOpts)
        : await dialog.showSaveDialog(pdfSaveOpts);
      if (saveResult.canceled || !saveResult.filePath) {
        return { ok: false, canceled: true };
      }
      const printWin = new BrowserWindow({
        width: 1120,
        height: 1400,
        show: false,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      try {
        await printWin.loadFile(exported.absolutePath);
        await new Promise((resolve) => setTimeout(resolve, 450));
        const pdfBytes = await printWin.webContents.printToPDF({
          printBackground: true,
          pageSize: "A4",
          preferCSSPageSize: true,
        });
        await fs.writeFile(saveResult.filePath, pdfBytes);
        shell.showItemInFolder(saveResult.filePath);
        return { ok: true, path: saveResult.filePath };
      } finally {
        if (!printWin.isDestroyed()) printWin.destroy();
      }
    },
  );
  ipcMain.handle("tsunami:quit-ui", async (event) => {
    assertTrustedRenderer(event.sender);
    isQuitting = true;
    hostClient?.close();
    mainWindow?.destroy();
    app.quit();
  });
}

/** Renderer permissions: clipboard writes and run/approval notifications. */
const ALLOWED_PERMISSIONS = new Set<string>([
  "clipboard-sanitized-write",
  "notifications",
]);

function openExternalSafely(url: string): void {
  if (!isSafeExternalUrl(url)) {
    console.warn("[Main] Blocked external URL with a disallowed protocol");
    return;
  }
  void shell.openExternal(url);
}

function assertTrustedRenderer(sender: Electron.WebContents): void {
  const trusted =
    (mainWindow && sender === mainWindow.webContents) ||
    [...sessionWindows].some((win) => win.webContents === sender);
  if (!trusted) {
    throw new Error("IPC sender is not the TSUNAMI renderer");
  }
}

/** Window that sent an IPC call; falls back to the main window. */
function senderWindow(sender: Electron.WebContents): BrowserWindow | undefined {
  return BrowserWindow.fromWebContents(sender) ?? mainWindow;
}

/** Install standard macOS Edit/Window menu so Cmd+C/V/X/A/Z work in Electron. */
function installPlatformMenu(): void {
  if (process.platform !== "darwin") return;
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: PRODUCT.name,
        submenu: [
          { role: "about" },
          { type: "separator" },
          { role: "services" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      {
        label: "Edit",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" },
        ],
      },
      {
        label: "View",
        submenu: [
          { role: "reload" },
          { role: "toggleDevTools" },
          { type: "separator" },
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          { type: "separator" },
          { role: "togglefullscreen" },
        ],
      },
      {
        label: "Window",
        submenu: [
          { role: "minimize" },
          { role: "zoom" },
          { type: "separator" },
          { role: "front" },
        ],
      },
    ]),
  );
}

registerIpc();
