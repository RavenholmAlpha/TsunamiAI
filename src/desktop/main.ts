import "./host-dock-icon.js";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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
import originalFs from "original-fs";
import { isHostMethod, RuntimeHost } from "../runtime/host.js";
import { hostLog } from "../runtime/host-log.js";
import { requireProjectFolder } from "../runtime/project-folder.js";
import {
  installerCommand,
  takePendingInstall,
} from "../runtime/update-manager.js";
import { selectUpdatePublicKey } from "../runtime/update-public-key.js";
import {
  type AppSnapshot,
  type HostMethod,
  type Language,
  PRODUCT,
} from "../shared/contracts.js";
import { isSafeExternalUrl } from "../shared/safe-url.js";
import {
  BrowserSurfaceManager,
  type BrowserViewLike,
  type BrowserWindowLike,
} from "./browser-surface.js";
import type { LaunchedHost } from "./host-client.js";
import { HostConnection } from "./host-connection.js";
import {
  hostArguments,
  launchHostProcess,
  runHostProcess,
} from "./host-process.js";
import {
  desktopMenuTemplate,
  macMenuTemplate,
  textMenuTemplate,
  trayMenuTemplate,
} from "./menus.js";
import { trayIcon } from "./tray-icon.js";
import {
  loadWindowState,
  resizeRight,
  saveWindowState,
} from "./window-state.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const brandingDir = path.join(
  currentDir,
  "../..",
  app.isPackaged ? "dist-renderer" : "src/renderer/public",
  "branding",
);
const appIconPath = path.join(brandingDir, "icon.png");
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
/** Per-window native BrowserSurface managers so standalone windows never collide with mainWindow. */
const browserSurfaces = new Map<BrowserWindow, BrowserSurfaceManager>();
let browserSessionHardened = false;
let tray: Tray | undefined;
let hostConnection: HostConnection | undefined;
/** Set while the app waits for the end of the Host in order to quit. */
let hostEnding: Promise<void> | undefined;
let pendingBeforeQuit: Promise<void> | undefined;
let readyToQuit = false;
let launchedHost: LaunchedHost | undefined;
let connectedBefore = false;
let isQuitting = false;
/** Language of menus and dialogs; the renderer's settings decide. */
let language: Language = "zh-CN";
const text = (zh: string, en: string) => (language === "zh-CN" ? zh : en);

if (isHostProcess) {
  const dataDir = dataDirArg
    ? path.resolve(dataDirArg)
    : app.getPath("userData");
  // While only the Host runs, macOS takes it for the app that the user wants to
  // open and starts nothing.
  if (process.platform === "darwin" && app.isPackaged)
    app.on("activate", () => {
      const bundle = path.resolve(process.execPath, "../../..");
      spawn(
        "/usr/bin/open",
        ["-n", bundle, "--args", `--user-data-dir=${dataDir}`],
        { stdio: "ignore" },
      );
    });
  runHostProcess(
    app,
    dataDir,
    async () =>
      new RuntimeHost(dataDir, undefined, {
        manifestPublicKey: await readUpdatePublicKey(),
        // Packaged builds must never install an unsigned update.
        requireSignature: app.isPackaged,
        build: await installedBuild(),
      }),
  );
} else {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) app.quit();
  else {
    app.on("second-instance", () => {
      if (mainWindow) showMainWindow();
    });
    app
      .whenReady()
      .then(async () => {
        console.log("[Main] App ready, connecting to the host...");
        const dataDir = app.getPath("userData");
        const connection = createHostConnection();
        // A window that says what it is waiting for is better than none.
        await Promise.race([
          connection.connect().catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, 3_000)),
        ]);
        console.log("[Main] Creating window, host:", connection.state);
        createWindow();
        createTray();
        installMenus();
        app.on("activate", showMainWindow);
        app.on("window-all-closed", () => {
          if (process.platform !== "darwin" && !app.isPackaged) {
            isQuitting = true;
            app.quit();
          }
        });
        app.on("before-quit", (event) => {
          isQuitting = true;
          for (const surface of browserSurfaces.values()) surface.dispose();
          browserSurfaces.clear();
          if (readyToQuit) {
            hostConnection?.close();
            return;
          }
          if (pendingBeforeQuit) {
            event.preventDefault();
            return;
          }
          // Hand a prepared, re-verified installer to the OS as we exit.
          // Stop the Host first so Windows NSIS does not hit file locks on .exe/.pyd/app.asar.
          const pending = app.isPackaged
            ? takePendingInstall(dataDir)
            : undefined;
          if (pending) {
            event.preventDefault();
            for (const window of sessionWindows) window.close();
            hideMainWindow();
            pendingBeforeQuit = (async () => {
              try {
                if (hostEnding) {
                  await hostEnding;
                } else if (hostConnection) {
                  await hostConnection.stopHost();
                }
              } catch (error) {
                console.error(
                  "[Main] Stopping host before update failed:",
                  error,
                );
              } finally {
                hostConnection?.close();
              }
              const { file, args } = installerCommand(pending.artifactPath);
              const failed = (error: unknown) =>
                console.error(
                  "[Main] Launching update installer failed:",
                  error,
                );
              try {
                spawn(file, args, {
                  detached: true,
                  stdio: "ignore",
                  windowsHide: false,
                })
                  .on("error", failed)
                  .unref();
              } catch (error) {
                failed(error);
              }
              readyToQuit = true;
              app.quit();
            })();
            return;
          }
          if (!app.isPackaged && launchedHost?.pid && !launchedHost.ended) {
            if (process.platform === "win32") {
              event.preventDefault();
              launchedHost.requestStop?.();
              pendingBeforeQuit = (async () => {
                try {
                  await hostConnection?.stopHost();
                } catch {
                  /* ignore */
                } finally {
                  hostConnection?.close();
                  readyToQuit = true;
                  app.quit();
                }
              })();
              return;
            }
            hostConnection?.close();
            try {
              process.kill(launchedHost.pid);
            } catch {
              /* ignore */
            }
            return;
          }
          hostConnection?.close();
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

function attachBrowserSurface(win: BrowserWindow): BrowserSurfaceManager {
  if (!browserSessionHardened) {
    browserSessionHardened = true;
    const browserSession = session.fromPartition("persist:tsunami-browser");
    browserSession.setPermissionRequestHandler(
      (_contents, _permission, callback) => callback(false),
    );
    browserSession.setPermissionCheckHandler(() => false);
  }
  const surface = new BrowserSurfaceManager(
    win as unknown as BrowserWindowLike,
    () =>
      new WebContentsView({
        webPreferences: {
          partition: "persist:tsunami-browser",
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      }) as unknown as BrowserViewLike,
    (state) => {
      if (!win.isDestroyed())
        win.webContents.send("tsunami:browser-surface-state", state);
    },
  );
  browserSurfaces.set(win, surface);
  win.on("closed", () => {
    surface.dispose();
    browserSurfaces.delete(win);
  });
  return surface;
}

/** Opens a window that shows the app: the main one or one for a session. */
function openAppWindow(
  options: Electron.BrowserWindowConstructorOptions,
): BrowserWindow {
  const win = new BrowserWindow({
    title: PRODUCT.name,
    icon: appIconPath,
    backgroundColor: "#FAFAF8",
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hiddenInset",
          trafficLightPosition: { x: 14, y: 12 },
          // Tells the page where the window buttons are (titlebar-area-*).
          titleBarOverlay: true,
        }
      : { frame: false, autoHideMenuBar: true }),
    webPreferences: {
      preload: path.join(currentDir, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
    ...options,
  });
  attachBrowserSurface(win);
  win.on("maximize", () => {
    if (!win.isDestroyed())
      win.webContents.send("tsunami:window-maximized-change", true);
  });
  win.on("unmaximize", () => {
    if (!win.isDestroyed())
      win.webContents.send("tsunami:window-maximized-change", false);
  });
  const { webContents } = win;
  webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url);
    return { action: "deny" };
  });
  // The renderer must never navigate away from the app shell; external links
  // go to the OS browser instead (if they pass the protocol allowlist).
  const blockNavigation = (event: Electron.Event, url: string) => {
    if (url === webContents.getURL()) return;
    event.preventDefault();
    openExternalSafely(url);
  };
  webContents.on("will-navigate", blockNavigation);
  webContents.on("will-redirect", blockNavigation);
  webContents.on("context-menu", (_event, params) => {
    const items = textMenuTemplate(params, language, (word) =>
      webContents.replaceMisspelling(word),
    );
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
  return win;
}

function sendToWindows(channel: string, value: unknown): void {
  for (const win of [mainWindow, ...sessionWindows])
    win?.webContents.send(channel, value);
}

function showMainWindow(): void {
  if (hostEnding && !isQuitting) {
    // Opened again before it has quit, the app stays and gets a new Host.
    void createHostConnection(hostEnding)
      .connect()
      .catch(() => undefined);
    hostEnding = undefined;
  }
  if (!mainWindow) createWindow();
  // It may still be leaving full screen in order to hide.
  mainWindow?.removeAllListeners("leave-full-screen");
  if (mainWindow?.isMinimized()) mainWindow.restore();
  mainWindow?.show();
  mainWindow?.focus();
}

function hideMainWindow(): void {
  // macOS keeps the black space of a full-screen window that is only hidden.
  if (process.platform === "darwin" && mainWindow?.isFullScreen()) {
    mainWindow.once("leave-full-screen", () => mainWindow?.hide());
    mainWindow.setFullScreen(false);
  } else mainWindow?.hide();
}

function createWindow(): void {
  const stateDir = app.getPath("userData");
  const saved = loadWindowState(
    stateDir,
    screen.getAllDisplays().map((display) => display.workArea),
    { width: 1024, height: 680 },
  );
  mainWindow = openAppWindow({
    width: saved?.bounds.width ?? 1440,
    height: saved?.bounds.height ?? 900,
    ...(saved ? { x: saved.bounds.x, y: saved.bounds.y } : {}),
    minWidth: 1024,
    minHeight: 680,
    show: true,
  });
  mainWindow.on("closed", () => {
    mainWindow = undefined;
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
      hideMainWindow();
    }
  });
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
    const onMac = process.platform === "darwin";
    // macOS draws an image named "…Template" in the colour of the menu bar.
    const brandIcon = nativeImage.createFromPath(
      onMac ? path.join(brandingDir, "trayTemplate.png") : appIconPath,
    );
    tray = new Tray(
      brandIcon.isEmpty()
        ? trayIcon(nativeImage)
        : onMac
          ? brandIcon
          : brandIcon.resize({ width: 16, height: 16 }),
    );
    tray.setToolTip(PRODUCT.name);
    if (!onMac) {
      tray.on("click", () => {
        if (mainWindow?.isVisible()) mainWindow.hide();
        else showMainWindow();
      });
    }
  } catch {
    /* tray icons are optional on restricted Windows sessions */
  }
}

/** Quitting leaves the Host at work, and the Host has no icon of its own. */
async function quitAndStopWork(): Promise<void> {
  const connection = hostConnection;
  for (const window of sessionWindows) window.close();
  hideMainWindow();
  hostEnding = connection?.stopHost();
  await hostEnding;
  // With another connection the app has been opened again in the meantime.
  if (connection === hostConnection) app.quit();
}

/** The connection of the app from now on; it begins when the previous Host has ended. */
function createHostConnection(previous?: Promise<void>): HostConnection {
  const dataDir = app.getPath("userData");
  const log = hostLog(dataDir, "app");
  const connection = new HostConnection(
    dataDir,
    () => launchHost(dataDir, log),
    log,
    previous,
  );
  let offered = false;
  connection.onState((state) => {
    sendToWindows("tsunami:host-state", state);
    if (state.state !== "connected") return;
    connectedBefore = true;
    // Once, as soon as the Host answers: a busy one may take minutes.
    if (offered) return;
    offered = true;
    void offerNewHost(connection).catch((error) => {
      offered = false;
      log(`the Host was not replaced: ${error}`);
    });
  });
  connection.onEvent((event) => {
    // A new window begins with a snapshot. What happened before is over.
    if (connectedBefore) sendToWindows("tsunami:event", event);
  });
  hostConnection = connection;
  sendToWindows("tsunami:host-state", connection.state);
  return connection;
}

/**
 * Tells one installed build from another; their version numbers can be the
 * same. Electron's own fs looks into the archive instead of at it.
 */
async function installedBuild(): Promise<string> {
  const { size, mtimeMs } = await originalFs.promises.stat(app.getAppPath());
  return `${size}-${Math.floor(mtimeMs / 1000)}`;
}

/** After an update the Host from before it is still at work, with the old code. */
async function offerNewHost(connection: HostConnection): Promise<void> {
  if (!app.isPackaged) return;
  const build = await installedBuild();
  const isOld = () => connection.hostBuild !== build;
  if (!isOld()) return;
  const snapshot = (await connection.request("snapshot")) as AppSnapshot;
  setLanguage(snapshot.settings.language);
  const options: Electron.MessageBoxOptions = {
    type: "question",
    message: text(
      "后台服务还是更新之前的版本",
      "The background service is still the one from before the update",
    ),
    detail: text(
      "重新启动后台服务之后，新版本才会完全生效。正在运行的任务和文献导入会因此中断。如果选择“稍后”，下次打开应用时会再次询问。",
      "The new version only takes full effect after the background service has been restarted. This interrupts running tasks and literature imports. If you choose “Later”, you will be asked again the next time you open the app.",
    ),
    buttons: [text("现在重新启动", "Restart Now"), text("稍后", "Later")],
    defaultId: 0,
    cancelId: 1,
  };
  const { response } = await (mainWindow
    ? dialog.showMessageBox(mainWindow, options)
    : dialog.showMessageBox(options));
  // While the question was open, it may have ended for another reason.
  if (response === 0 && connection === hostConnection && isOld())
    await connection.restartHost();
}

async function launchHost(
  dataDir: string,
  log: (text: string) => void,
): Promise<LaunchedHost> {
  const args = hostArguments(dataDir);
  launchedHost = await launchHostProcess(
    process.execPath,
    app.isPackaged ? args : [app.getAppPath(), ...args],
    { detached: app.isPackaged, log },
  );
  return launchedHost;
}

function registerIpc(): void {
  const projectRootFor = async (projectId: unknown): Promise<string> => {
    if (typeof projectId !== "string" || !projectId)
      throw new Error("Invalid project ID");
    if (!hostConnection) throw new Error("Runtime Host is not ready");
    const snapshot = (await hostConnection.request("snapshot")) as AppSnapshot;
    const root = snapshot.projects.find(
      (project) => project.id === projectId,
    )?.rootPath;
    if (!root) throw new Error("Project not found");
    return root;
  };
  /** For what is shown in Finder or an editor, which need the folder itself. */
  const projectFolderFor = async (projectId: unknown): Promise<string> => {
    const root = await projectRootFor(projectId);
    requireProjectFolder(root, language);
    return fs.realpath(root);
  };
  const requireSurface = (sender: Electron.WebContents) => {
    assertTrustedRenderer(sender);
    const win = BrowserWindow.fromWebContents(sender);
    const surface = win ? browserSurfaces.get(win) : undefined;
    if (!surface) throw new Error("Browser surface is not ready");
    return surface;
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
    // The page measures in its own pixels, the view is placed in the window's.
    const zoom = event.sender.getZoomFactor();
    const { x, y, width, height } = bounds as Electron.Rectangle;
    surface.setBounds({
      x: x * zoom,
      y: y * zoom,
      width: width * zoom,
      height: height * zoom,
    });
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
      if (!hostConnection) throw new Error("Runtime Host is not ready");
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
        const result = await hostConnection.request(method, params, {
          requestId,
          operationId: options.operationId,
          timeoutMs: options.timeoutMs,
          signal: controller.signal,
        });
        if (method === "snapshot")
          setLanguage((result as AppSnapshot).settings.language);
        if (method === "setSetting")
          setLanguage((result as AppSnapshot["settings"]).language);
        return result;
      } finally {
        if (state.pending.get(requestId) === controller) {
          state.pending.delete(requestId);
          remember(state.completed, requestId);
        }
      }
    },
  );
  ipcMain.handle("tsunami:host-state", (event) => {
    assertTrustedRenderer(event.sender);
    return hostConnection?.state;
  });
  ipcMain.handle("tsunami:retry-host", async (event) => {
    assertTrustedRenderer(event.sender);
    // The window learns the outcome from the state.
    await hostConnection?.retry().catch(() => undefined);
  });
  ipcMain.handle("tsunami:restart-host", async (event) => {
    assertTrustedRenderer(event.sender);
    // It has ended; whether a new one started, the window learns from the state.
    return hostConnection?.restartHost().catch(() => true);
  });
  const pickPaths = async (
    event: Electron.IpcMainInvokeEvent,
    title: string,
    options: Electron.OpenDialogOptions,
  ): Promise<string[] | undefined> => {
    assertTrustedRenderer(event.sender);
    const result = await dialog.showOpenDialog(senderWindow(event.sender)!, {
      title,
      // macOS shows no title in this dialog.
      message: title,
      ...options,
    });
    return result.canceled || result.filePaths.length === 0
      ? undefined
      : result.filePaths;
  };
  ipcMain.handle("tsunami:pick-project", async (event) => {
    const picked = await pickPaths(event, text("选择文件夹", "Choose folder"), {
      properties: ["openDirectory", "createDirectory"],
    });
    return picked?.[0];
  });
  ipcMain.handle("tsunami:pick-file", async (event) => {
    const picked = await pickPaths(event, text("添加图片", "Attach image"), {
      properties: ["openFile"],
      filters: [
        {
          name: text("图片", "Images"),
          extensions: ["png", "jpg", "jpeg", "gif", "webp"],
        },
      ],
    });
    return picked?.[0];
  });
  ipcMain.handle("tsunami:pick-literature-files", (event) =>
    pickPaths(
      event,
      text(
        "选择文献文件（PDF / TeX / Markdown / TXT）",
        "Select literature files (PDF / TeX / Markdown / TXT)",
      ),
      {
        properties: ["openFile", "multiSelections"],
        filters: [
          {
            name: text("文献", "Literature"),
            extensions: ["pdf", "tex", "md", "markdown", "txt"],
          },
          { name: text("所有文件", "All Files"), extensions: ["*"] },
        ],
      },
    ),
  );
  ipcMain.handle("tsunami:pick-literature-folder", async (event) => {
    const picked = await pickPaths(
      event,
      text("选择要批量导入的文献文件夹", "Select literature folder to import"),
      { properties: ["openDirectory"] },
    );
    return picked?.[0];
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
      const root = await projectFolderFor(projectId);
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
      const root = await projectFolderFor(projectId);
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
      const win = openAppWindow({
        width: 1100,
        height: 800,
        minWidth: 720,
        minHeight: 520,
      });
      sessionWindows.add(win);
      win.on("closed", () => sessionWindows.delete(win));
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
      hideMainWindow();
    }
  });
  ipcMain.handle("tsunami:window-show", async (event) => {
    assertTrustedRenderer(event.sender);
    showMainWindow();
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
    async (
      event,
      projectId: unknown,
      reportId: unknown,
      theme?: unknown,
      exportLanguage?: unknown,
    ) => {
      assertTrustedRenderer(event.sender);
      if (typeof projectId !== "string" || typeof reportId !== "string") {
        throw new Error("Invalid projectId or reportId");
      }
      if (!hostConnection) throw new Error("Runtime Host is not ready");
      const effectiveLanguage: Language =
        exportLanguage === "en-US" || exportLanguage === "zh-CN"
          ? exportLanguage
          : language;
      const exported = (await hostConnection.request("sciReportExportHtml", {
        projectId,
        reportId,
        defaultTheme: theme === "dark" ? "dark" : "light",
        language: effectiveLanguage,
      })) as { absolutePath: string };
      const parentWin = senderWindow(event.sender);
      const saveOpts = {
        title: text("导出独立 HTML 报告", "Export Standalone HTML Report"),
        defaultPath: exported.absolutePath,
        filters: [
          { name: text("HTML 报告", "HTML Report"), extensions: ["html"] },
        ],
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
      )
        await fs.copyFile(exported.absolutePath, saveResult.filePath);
      shell.showItemInFolder(saveResult.filePath);
      return { ok: true, path: saveResult.filePath };
    },
  );
  ipcMain.handle(
    "tsunami:export-report-pdf",
    async (
      event,
      projectId: unknown,
      reportId: unknown,
      exportLanguage?: unknown,
    ) => {
      assertTrustedRenderer(event.sender);
      if (typeof projectId !== "string" || typeof reportId !== "string") {
        throw new Error("Invalid projectId or reportId");
      }
      if (!hostConnection) throw new Error("Runtime Host is not ready");
      const effectiveLanguage: Language =
        exportLanguage === "en-US" || exportLanguage === "zh-CN"
          ? exportLanguage
          : language;
      const exported = (await hostConnection.request("sciReportExportHtml", {
        projectId,
        reportId,
        defaultTheme: "light",
        language: effectiveLanguage,
      })) as { absolutePath: string };
      const defaultPdfPath = exported.absolutePath.replace(/\.html$/i, ".pdf");
      const parentWin = senderWindow(event.sender);
      const pdfSaveOpts = {
        title: text("导出学术 PDF 报告", "Export Academic PDF Report"),
        defaultPath: defaultPdfPath,
        filters: [
          { name: text("PDF 文档", "PDF Document"), extensions: ["pdf"] },
        ],
      };
      const saveResult = parentWin
        ? await dialog.showSaveDialog(parentWin, pdfSaveOpts)
        : await dialog.showSaveDialog(pdfSaveOpts);
      if (saveResult.canceled || !saveResult.filePath) {
        return { ok: false, canceled: true };
      }
      const reportFilePath = path.resolve(exported.absolutePath);
      const reportFileUrl = pathToFileURL(reportFilePath).href;
      const exportPartition = `tsunami-pdf-export-${crypto.randomUUID()}`;
      const exportSession = session.fromPartition(exportPartition, {
        cache: false,
      });
      exportSession.setPermissionRequestHandler(
        (_contents, _permission, callback) => callback(false),
      );
      exportSession.setPermissionCheckHandler(() => false);
      const isAllowedReportRequest = (requestUrl: string): boolean => {
        try {
          const parsed = new URL(requestUrl);
          if (parsed.protocol === "data:") return true;
          if (parsed.protocol !== "file:") return false;
          const requestedPath = path.resolve(fileURLToPath(parsed));
          return process.platform === "win32"
            ? requestedPath.toLowerCase() === reportFilePath.toLowerCase()
            : requestedPath === reportFilePath;
        } catch {
          return false;
        }
      };
      exportSession.webRequest.onBeforeRequest((details, callback) => {
        callback({ cancel: !isAllowedReportRequest(details.url) });
      });
      const printWin = new BrowserWindow({
        width: 1120,
        height: 1400,
        show: false,
        webPreferences: {
          partition: exportPartition,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      printWin.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      const blockPrintNav = (navEvent: Electron.Event, url: string) => {
        if (url === reportFileUrl) return;
        navEvent.preventDefault();
      };
      printWin.webContents.on("will-navigate", blockPrintNav);
      printWin.webContents.on("will-redirect", blockPrintNav);
      try {
        await printWin.loadFile(reportFilePath);
        await printWin.webContents.executeJavaScript(
          `new Promise((resolve) => {
            const started = Date.now();
            const deadline = started + 8000;
            const finish = () => {
              const fonts = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
              fonts.then(
                () => requestAnimationFrame(() => requestAnimationFrame(resolve)),
                () => requestAnimationFrame(() => requestAnimationFrame(resolve)),
              );
            };
            const check = () => {
              if (document.documentElement.dataset.chartsReady === "1") {
                finish();
                return;
              }
              const hosts = document.querySelectorAll(".chart-host");
              const allChartsPainted =
                hosts.length > 0 &&
                Array.prototype.every.call(hosts, (el) => el.querySelector("svg, canvas"));
              if (
                Date.now() >= deadline ||
                (document.readyState === "complete" &&
                  (hosts.length === 0 ? Date.now() - started >= 450 : allChartsPainted))
              ) {
                finish();
                return;
              }
              setTimeout(check, 50);
            };
            check();
          })`,
          true,
        );
        const pdfBytes = await printWin.webContents.printToPDF({
          printBackground: true,
          pageSize: "A4",
          preferCSSPageSize: true,
        });
        await fs.writeFile(saveResult.filePath, pdfBytes);
        shell.showItemInFolder(saveResult.filePath);
        return { ok: true, path: saveResult.filePath };
      } finally {
        exportSession.webRequest.onBeforeRequest(null);
        if (!printWin.isDestroyed()) printWin.destroy();
      }
    },
  );
  ipcMain.handle("tsunami:quit-ui", async (event) => {
    assertTrustedRenderer(event.sender);
    isQuitting = true;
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

function installMenus(): void {
  const menuActions = {
    openSettings: () => {
      showMainWindow();
      mainWindow?.webContents.send("tsunami:open-settings");
    },
    quitAndStopWork,
  };
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      process.platform === "darwin"
        ? macMenuTemplate(language, menuActions)
        : desktopMenuTemplate(language, menuActions),
    ),
  );
  tray?.setContextMenu(
    Menu.buildFromTemplate(
      trayMenuTemplate(language, {
        show: showMainWindow,
        quit: () => {
          isQuitting = true;
          app.quit();
        },
        quitAndStopWork,
      }),
    ),
  );
}

function setLanguage(next: Language): void {
  if (next === language) return;
  language = next;
  installMenus();
}

registerIpc();
