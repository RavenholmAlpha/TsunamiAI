const { app } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const data = process.env.TSUNAMI_EVIDENCE_DATA;
if (!data) throw new Error("Dedicated local evidence test data required");
app.setPath("userData", data);
app.setPath("sessionData", data);
import(pathToFileURL(path.resolve("dist-electron/desktop/main.js")).href).catch(
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
