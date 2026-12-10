export const branchSourceText =
  "T21-BEGIN-" + "汉😀".repeat(85000) + "-T21-END";
export const electronEntry = `
const { app } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const data = process.env.TSUNAMI_BRANCH_DATA;
if (!data) throw new Error("Dedicated branch test data required");
app.setPath("userData", data);
app.setPath("sessionData", data);
import(pathToFileURL(path.resolve("dist-electron/desktop/main.js")).href).catch((error) => {
  console.error(error); app.exit(1);
});
`;
