export const recoveryElectronEntry = `
const { app } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const data = process.env.TSUNAMI_BRANCH_DATA;
if (!data) throw new Error("Dedicated branch recovery data directory required");
app.setPath("userData", data);
app.setPath("sessionData", data);
import(pathToFileURL(path.resolve("dist-electron/desktop/main.js")).href).catch((error) => {
  console.error(error); app.exit(1);
});
`;
