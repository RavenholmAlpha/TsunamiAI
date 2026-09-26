import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  shell,
  Tray,
} from "electron";
import { RuntimeHost, readHostInfo } from "../runtime/host.js";
import type { HostMethod } from "../shared/contracts.js";
import { HostClient, waitForHost } from "./host-client.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
if (!app.isPackaged) {
  app.name = "tsunami-dev";
}
const isHostProcess = process.argv.includes("--host");
const dataDirArg = process.argv
  .find((arg) => arg.startsWith("--data-dir="))
  ?.slice("--data-dir=".length);
let mainWindow: BrowserWindow | undefined;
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
    void shell.openExternal(url);
    return { action: "deny" };
  });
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
    tray = new Tray(nativeImage.createEmpty());
    tray.setToolTip("TSUNAMI");
    tray.on("click", () => {
      if (mainWindow?.isVisible()) mainWindow.hide();
      else mainWindow?.show();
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
  ipcMain.handle(
    "tsunami:request",
    async (event, method: HostMethod, params?: Record<string, unknown>) => {
      assertTrustedRenderer(event.sender);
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
  ipcMain.handle("tsunami:open-external", async (event, url: string) => {
    assertTrustedRenderer(event.sender);
    await shell.openExternal(url);
  });
  ipcMain.handle("tsunami:close-window", async (event) => {
    assertTrustedRenderer(event.sender);
    if (!app.isPackaged) {
      isQuitting = true;
      app.quit();
    } else {
      mainWindow?.hide();
    }
  });
  ipcMain.handle("tsunami:window-minimize", async (event) => {
    assertTrustedRenderer(event.sender);
    mainWindow?.minimize();
  });
  ipcMain.handle("tsunami:window-maximize", async (event) => {
    assertTrustedRenderer(event.sender);
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  });
  ipcMain.handle("tsunami:window-is-maximized", async (event) => {
    assertTrustedRenderer(event.sender);
    return mainWindow?.isMaximized() ?? false;
  });
  ipcMain.handle("tsunami:quit-ui", async (event) => {
    assertTrustedRenderer(event.sender);
    isQuitting = true;
    hostClient?.close();
    mainWindow?.destroy();
    app.quit();
  });
}

function assertTrustedRenderer(sender: Electron.WebContents): void {
  if (!mainWindow || sender !== mainWindow.webContents) {
    throw new Error("IPC sender is not the TSUNAMI renderer");
  }
}

registerIpc();
