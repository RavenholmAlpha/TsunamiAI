const { app, dialog } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const data = process.env.TSUNAMI_WINDOWS_DATA;
if (!data) throw new Error("Dedicated desktop window test data required");
app.setPath("userData", data);
app.setPath("sessionData", data);
// Only a packaged app stays alive when its window is closed.
Object.defineProperty(app, "isPackaged", { get: () => true });
// The Host of the test does not come from an installed app, which would be asked about.
dialog.showMessageBox = async () => ({ response: 1 });
import(pathToFileURL(path.resolve("dist-electron/desktop/main.js")).href).catch(
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
