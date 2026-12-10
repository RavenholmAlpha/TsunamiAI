const { app } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const data = process.env.TSUNAMI_INDEPENDENT_DATA;
if (!data) throw new Error("Dedicated independent data directory required");
app.setPath("userData", data);
app.setPath("sessionData", data);
app.setName("TSUNAMI independent verification");
import(
  pathToFileURL(path.resolve(process.cwd(), "dist-electron/desktop/main.js"))
    .href
).catch((error) => {
  console.error(error);
  app.exit(1);
});
