const { app, ipcMain } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const dataDir = process.env.TSUNAMI_T32_DATA;
const eventFile = process.env.TSUNAMI_T32_EVENTS;
if (!dataDir || !eventFile) throw new Error("T32 isolated paths are required");
app.setPath("userData", dataDir);
app.setPath("sessionData", dataDir);
const originalHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => {
  if (channel !== "tsunami:request") return originalHandle(channel, listener);
  return originalHandle(channel, async (event, method, params, options) => {
    await fs.appendFile(
      eventFile,
      JSON.stringify({
        stage: "electron-main-request",
        method,
        params,
        options,
      }) + "\n",
    );
    try {
      const result = await listener(event, method, params, options);
      await fs.appendFile(
        eventFile,
        JSON.stringify({
          stage: "electron-main-response",
          method,
          params,
          result,
        }) + "\n",
      );
      return result;
    } catch (error) {
      await fs.appendFile(
        eventFile,
        JSON.stringify({
          stage: "electron-main-error",
          method,
          params,
          message: String(error),
        }) + "\n",
      );
      throw error;
    }
  });
};
import(
  pathToFileURL(path.resolve(process.cwd(), "dist-electron/desktop/main.js"))
    .href
).catch((error) => {
  console.error(error);
  app.exit(1);
});
