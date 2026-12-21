/**
 * The built app with real Host processes. They run under Node, because the
 * native modules of a checkout are built for it and not for Electron.
 */
const { app, dialog } = require("electron");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

for (const event of ["uncaughtException", "unhandledRejection"])
  process.on(event, (error) => {
    console.error(error);
    process.exit(1);
  });
const data = process.env.TSUNAMI_HOST_LOSS_DATA;
if (!data) throw new Error("Dedicated Host loss test data required");
app.setPath("userData", data);
app.setPath("sessionData", data);
if (process.platform === "darwin") app.setActivationPolicy("prohibited");
Object.defineProperty(app, "isPackaged", { get: () => true });

// The answer to the question about a Host from before an update.
dialog.showMessageBox = async (_window, { detail, buttons }) => {
  fs.appendFileSync(path.join(data, "questions.log"), `${detail}\n`);
  return {
    response: buttons.indexOf(
      fs.readFileSync(path.join(data, "answer"), "utf8"),
    ),
  };
};

const { spawn } = childProcess;
childProcess.spawn = (command, args, options) =>
  args.includes("--host")
    ? spawn(
        process.env.TSUNAMI_HOST_LOSS_NODE,
        [
          "--import",
          "tsx",
          path.resolve("tests/host-recovery.fixture.ts"),
          ...args,
          // A Host that cannot be told by its command line, as on Windows.
          ...(fs.existsSync(path.join(data, "disguise")) ? ["disguised"] : []),
        ],
        options,
      )
    : spawn(command, args, options);
syncBuiltinESMExports();

import(pathToFileURL(path.resolve("dist-electron/desktop/main.js")).href).catch(
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
