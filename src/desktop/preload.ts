import { contextBridge, ipcRenderer } from "electron";
import type { HostMethod, IpcApi, RunEvent } from "../shared/contracts.js";

/** Keep renderer requests on the typed Host boundary and normalize omitted params. */
function invokeHost(method: HostMethod, params?: Record<string, unknown>) {
  return ipcRenderer.invoke("tsunami:request", method, params ?? {});
}

const api: IpcApi = {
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
  openExternal: (url: string) =>
    ipcRenderer.invoke("tsunami:open-external", url) as Promise<void>,
  closeWindow: () =>
    ipcRenderer.invoke("tsunami:close-window") as Promise<void>,
  quitUi: () => ipcRenderer.invoke("tsunami:quit-ui") as Promise<void>,
  minimizeWindow: () =>
    ipcRenderer.invoke("tsunami:window-minimize") as Promise<void>,
  maximizeWindow: () =>
    ipcRenderer.invoke("tsunami:window-maximize") as Promise<void>,
  isWindowMaximized: () =>
    ipcRenderer.invoke("tsunami:window-is-maximized") as Promise<boolean>,
  onWindowStateChange: (listener: (isMaximized: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, isMaximized: boolean) =>
      listener(isMaximized);
    ipcRenderer.on("tsunami:window-maximized-change", handler);
    return () =>
      ipcRenderer.removeListener("tsunami:window-maximized-change", handler);
  },
};
contextBridge.exposeInMainWorld("tsunami", api);
