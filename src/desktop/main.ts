import { spawn } from "node:child_process";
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
  session,
  shell,
  Tray,
  WebContentsView,
} from "electron";
import { isHostMethod, RuntimeHost, readHostInfo } from "../runtime/host.js";
import type { AppSnapshot, HostMethod } from "../shared/contracts.js";
import { isSafeExternalUrl } from "../shared/safe-url.js";
import {
  BrowserSurfaceManager,
  type BrowserViewLike,
  type BrowserWindowLike,
} from "./browser-surface.js";
import { HostClient, waitForHost } from "./host-client.js";
import { trayIcon } from "./tray-icon.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const appIconPath = path.join(
  currentDir,
  "../..",
  app.isPackaged ? "dist-renderer" : "src/renderer/public",
  "branding/icon.png",
);
if (!app.isPackaged) {
  app.name = "tsunami-dev";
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
      const host = new RuntimeHost(dataDir);
      await host.start();
      const stop = () => {
        void host.stop().finally(() => app.quit());
      };
      process.once("SIGTERM", stop);
      process.once("SIGINT", stop);
      app.on("before-quit", () => {
        void host.stop();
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
        createWindow();
        createTray();
        app.on("activate", () => {
          if (!mainWindow) createWindow();
          else mainWindow.show();
        });
        app.on("before-quit", () => {
          isQuitting = true;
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
          "TSUNAMI Runtime Host",
          error instanceof Error ? error.message : String(error),
        );
        app.quit();
      });
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: "TSUNAMI",
    icon: appIconPath,
    backgroundColor: "#FAFAF8",
    frame: false,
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
  mainWindow.on("close", (event) => {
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
    tray.setToolTip("TSUNAMI");
    const showWindow = () => {
      mainWindow?.show();
      mainWindow?.focus();
    };
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Show TSUNAMI", click: showWindow },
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
    tray.on("click", () => {
      if (mainWindow?.isVisible()) mainWindow.hide();
      else showWindow();
    });
  } catch {
    /* tray icons are optional on restricted Windows sessions */
  }
}

async function ensureHost(dataDir: string): Promise<void> {
  if (!app.isPackaged) {
    try {
      const info = await readHostInfo(dataDir);
      if (info?.pid && info.pid !== process.pid) {
        try {
          process.kill(info.pid);
        } catch {
          /* already dead */
        }
      }
    } catch {
      /* ignore */
    }
  } else {
    try {
      await waitForHost(dataDir, 300);
      return;
    } catch {
      /* spawn below */
    }
  }
  const args = app.isPackaged
    ? ["--host", `--data-dir=${dataDir}`]
    : [app.getAppPath(), "--host", `--data-dir=${dataDir}`];
  hostProcess = spawn(process.execPath, args, {
    detached: app.isPackaged,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, TSUNAMI_HOST: "1" },
  });
  if (app.isPackaged) {
    hostProcess.unref();
  }
  await waitForHost(dataDir, 20_000);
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
  ipcMain.handle(
    "tsunami:request",
    async (event, method: HostMethod, params?: Record<string, unknown>) => {
      assertTrustedRenderer(event.sender);
      if (!isHostMethod(method)) throw new Error("Unsupported host method");
      if (
        params !== undefined &&
        (params === null || typeof params !== "object" || Array.isArray(params))
      )
        throw new Error("Invalid params");
      if (!hostClient) throw new Error("Runtime Host is not ready");
      return hostClient.request(method, params);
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
        await shell.openExternal(`vscode://file/${encodeURI(normalized)}`);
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
      const win = new BrowserWindow({
        width: 1100,
        height: 800,
        minWidth: 720,
        minHeight: 520,
        title: "TSUNAMI",
        icon: appIconPath,
        backgroundColor: "#0B1214",
        frame: false,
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

registerIpc();
