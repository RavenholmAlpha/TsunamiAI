import { contextBridge, ipcRenderer } from "electron";
import type { HostMethod, IpcApi, RunEvent } from "../shared/contracts.js";

const api: IpcApi = {
  request: (method: HostMethod, params?: Record<string, unknown>) =>
    ipcRenderer.invoke("tsunami:request", method, params),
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
};
contextBridge.exposeInMainWorld("tsunami", api);
