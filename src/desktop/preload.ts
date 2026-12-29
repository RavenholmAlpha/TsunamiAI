import { contextBridge, ipcRenderer, webUtils } from "electron";
import { installRendererHostRequests } from "../renderer/host-request.js";
import type {
  BrowserSurfaceBounds,
  BrowserSurfaceState,
  HostConnectionState,
  HostMethod,
  IpcApi,
  Language,
  RunEvent,
} from "../shared/contracts.js";

/** Keep renderer requests on the typed Host boundary and normalize omitted params. */
async function invokeHost(
  method: HostMethod,
  params?: Record<string, unknown>,
  options: import("../shared/request-policy.js").HostRequestOptions = {},
) {
  return ipcRenderer.invoke("tsunami:request", method, params ?? {}, {
    requestId: options.requestId,
    operationId: options.operationId,
    timeoutMs: options.timeoutMs,
  });
}

const api: IpcApi = {
  platform: process.platform,
  cancelRequest: (requestId) =>
    ipcRenderer.send("tsunami:cancel-request", requestId),
  browserSurface: {
    state: () =>
      ipcRenderer.invoke(
        "tsunami:browser-state",
      ) as Promise<BrowserSurfaceState>,
    createTab: (url: string, projectId?: string) =>
      ipcRenderer.invoke(
        "tsunami:browser-create-tab",
        url,
        projectId,
      ) as Promise<BrowserSurfaceState>,
    selectTab: (id: string) =>
      ipcRenderer.invoke(
        "tsunami:browser-select-tab",
        id,
      ) as Promise<BrowserSurfaceState>,
    closeTab: (id: string) =>
      ipcRenderer.invoke(
        "tsunami:browser-close-tab",
        id,
      ) as Promise<BrowserSurfaceState>,
    navigate: (id: string, url: string) =>
      ipcRenderer.invoke(
        "tsunami:browser-navigate",
        id,
        url,
      ) as Promise<BrowserSurfaceState>,
    back: (id: string) =>
      ipcRenderer.invoke(
        "tsunami:browser-back",
        id,
      ) as Promise<BrowserSurfaceState>,
    forward: (id: string) =>
      ipcRenderer.invoke(
        "tsunami:browser-forward",
        id,
      ) as Promise<BrowserSurfaceState>,
    reload: (id: string) =>
      ipcRenderer.invoke(
        "tsunami:browser-reload",
        id,
      ) as Promise<BrowserSurfaceState>,
    setBounds: (bounds: BrowserSurfaceBounds) =>
      ipcRenderer.invoke("tsunami:browser-bounds", bounds) as Promise<void>,
    setVisible: (visible: boolean) =>
      ipcRenderer.invoke("tsunami:browser-visible", visible) as Promise<void>,
    onState: (listener: (state: BrowserSurfaceState) => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        state: BrowserSurfaceState,
      ) => listener(state);
      ipcRenderer.on("tsunami:browser-surface-state", handler);
      return () =>
        ipcRenderer.removeListener("tsunami:browser-surface-state", handler);
    },
  },
  hostConnection: {
    state: () =>
      ipcRenderer.invoke("tsunami:host-state") as Promise<HostConnectionState>,
    onState: (listener: (state: HostConnectionState) => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        state: HostConnectionState,
      ) => listener(state);
      ipcRenderer.on("tsunami:host-state", handler);
      return () => ipcRenderer.removeListener("tsunami:host-state", handler);
    },
    retry: () => ipcRenderer.invoke("tsunami:retry-host") as Promise<void>,
    restart: () =>
      ipcRenderer.invoke("tsunami:restart-host") as Promise<boolean>,
  },
  request: invokeHost,
  onEvent: (listener: (event: RunEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: RunEvent) =>
      listener(value);
    ipcRenderer.on("tsunami:event", handler);
    return () => ipcRenderer.removeListener("tsunami:event", handler);
  },
  pickProject: () =>
    ipcRenderer.invoke("tsunami:pick-project") as Promise<string | undefined>,
  pickFile: () =>
    ipcRenderer.invoke("tsunami:pick-file") as Promise<string | undefined>,
  pickLiteratureFiles: () =>
    ipcRenderer.invoke("tsunami:pick-literature-files") as Promise<
      string[] | undefined
    >,
  pickLiteratureFolder: () =>
    ipcRenderer.invoke("tsunami:pick-literature-folder") as Promise<
      string | undefined
    >,
  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  revealProjectFile: (projectId: string, relativePath: string) =>
    ipcRenderer.invoke(
      "tsunami:reveal-project-file",
      projectId,
      relativePath,
    ) as Promise<void>,
  openExternal: (url: string) =>
    ipcRenderer.invoke("tsunami:open-external", url) as Promise<void>,
  openProjectIn: (projectId: string, target: "vscode" | "explorer") =>
    ipcRenderer.invoke(
      "tsunami:open-project-in",
      projectId,
      target,
    ) as Promise<void>,
  openSessionWindow: (sessionId: string) =>
    ipcRenderer.invoke(
      "tsunami:open-session-window",
      sessionId,
    ) as Promise<void>,
  closeWindow: () =>
    ipcRenderer.invoke("tsunami:close-window") as Promise<void>,
  quitUi: () => ipcRenderer.invoke("tsunami:quit-ui") as Promise<void>,
  showWindow: () => ipcRenderer.invoke("tsunami:window-show") as Promise<void>,
  minimizeWindow: () =>
    ipcRenderer.invoke("tsunami:window-minimize") as Promise<void>,
  maximizeWindow: () =>
    ipcRenderer.invoke("tsunami:window-maximize") as Promise<void>,
  exportReportHtmlDialog: (
    projectId: string,
    reportId: string,
    theme?: "light" | "dark",
    language?: Language,
  ) =>
    ipcRenderer.invoke(
      "tsunami:export-report-html",
      projectId,
      reportId,
      theme,
      language,
    ) as Promise<{ ok: boolean; path?: string; canceled?: boolean }>,
  exportReportPdf: (projectId: string, reportId: string, language?: Language) =>
    ipcRenderer.invoke(
      "tsunami:export-report-pdf",
      projectId,
      reportId,
      language,
    ) as Promise<{
      ok: boolean;
      path?: string;
      canceled?: boolean;
    }>,
  isWindowMaximized: () =>
    ipcRenderer.invoke("tsunami:window-is-maximized") as Promise<boolean>,
  growWindowRight: (delta: number) =>
    ipcRenderer.invoke("tsunami:window-grow-right", delta) as Promise<number>,
  onWindowStateChange: (listener: (isMaximized: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, isMaximized: boolean) =>
      listener(isMaximized);
    ipcRenderer.on("tsunami:window-maximized-change", handler);
    return () =>
      ipcRenderer.removeListener("tsunami:window-maximized-change", handler);
  },
  onOpenSettings: (listener: () => void) => {
    const handler = () => listener();
    ipcRenderer.on("tsunami:open-settings", handler);
    return () => ipcRenderer.removeListener("tsunami:open-settings", handler);
  },
};
contextBridge.exposeInMainWorld("tsunamiTransport", api);
contextBridge.executeInMainWorld({ func: installRendererHostRequests });
