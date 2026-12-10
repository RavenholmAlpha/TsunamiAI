const { app, ipcMain } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const fsSync = require("node:fs");
const { pathToFileURL } = require("node:url");
const dataDir = process.env.TSUNAMI_BRANCH_OPERATION_DATA;
const eventFile = process.env.TSUNAMI_BRANCH_OPERATION_EVENTS;
if (!dataDir || !eventFile)
  throw new Error("Dedicated branch operation fixture paths are required");
app.setPath("userData", dataDir);
app.setPath("sessionData", dataDir);
fsSync.appendFileSync(
  eventFile,
  JSON.stringify({
    stage: "fixture-entry",
    dataDir,
    userData: app.getPath("userData"),
    sessionData: app.getPath("sessionData"),
    appPath: app.getAppPath(),
    isReady: app.isReady(),
    argv: process.argv,
    cwd: process.cwd(),
  }) + "\n",
);
app.whenReady().then(() =>
  fsSync.appendFileSync(
    eventFile,
    JSON.stringify({
      stage: "fixture-ready",
      userData: app.getPath("userData"),
      appPath: app.getAppPath(),
      argv: process.argv,
    }) + "\n",
  ),
);
process.on("uncaughtException", (error) =>
  fsSync.appendFileSync(
    eventFile,
    JSON.stringify({
      stage: "uncaught",
      error: String(error),
      stack: error.stack,
    }) + "\n",
  ),
);
process.on("unhandledRejection", (error) =>
  fsSync.appendFileSync(
    eventFile,
    JSON.stringify({
      stage: "unhandled",
      error: String(error),
      stack: error?.stack,
    }) + "\n",
  ),
);
const originalHandle = ipcMain.handle.bind(ipcMain);
let forkDropped = false;
let preAdmissionRejected = false;
let queryHeld = false;
const releaseQueryFile = eventFile + ".release-query";
async function record(event) {
  await fs.mkdir(path.dirname(eventFile), { recursive: true });
  await fs.appendFile(
    eventFile,
    JSON.stringify({ at: new Date().toISOString(), ...event }) + "\n",
  );
}
ipcMain.handle = (channel, listener) => {
  if (channel !== "tsunami:request") return originalHandle(channel, listener);
  return originalHandle(channel, async (event, method, params, options) => {
    await record({
      stage: "ipc-request",
      method,
      operationId: options?.operationId,
      requestId: options?.requestId,
      params,
    });
    if (method === "forkSession" && !preAdmissionRejected) {
      preAdmissionRejected = true;
      await record({
        stage: "pre-admission-not-started",
        operationId: params?.operationId,
        requestId: options?.requestId,
        params,
      });
      return listener(event, method, params, { ...options, timeoutMs: 0 });
    }
    const result = await listener(event, method, params, options);
    if (method === "forkSession") {
      await record({
        stage: "host-client-returned-fork",
        operationId: params.operationId,
        sourceSessionId: params.sessionId,
        result,
      });
      if (
        !forkDropped &&
        process.env.TSUNAMI_BRANCH_OPERATION_MODE ===
          "drop-fork-and-pending-query"
      ) {
        forkDropped = true;
        throw new Error(
          '[TSUNAMI_REQUEST:{"code":"REQUEST_TIMEOUT","outcome":"unknown","operationId":' +
            JSON.stringify(params.operationId) +
            "}]",
        );
      }
    }
    if (method === "getOperation" && params?.operationId && forkDropped) {
      await record({
        stage: "host-client-returned-operation",
        operationId: params.operationId,
        actual: result,
      });
      if (!queryHeld) {
        queryHeld = true;
        await record({
          stage: "operation-query-commit-observed",
          operationId: params.operationId,
          actual: result,
        });
        const deadline = Date.now() + 10000;
        while (
          !(await fs.stat(releaseQueryFile).then(
            () => true,
            () => false,
          ))
        ) {
          if (Date.now() > deadline)
            throw new Error("operation query response barrier expired");
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        await record({
          stage: "operation-query-response-released",
          operationId: params.operationId,
        });
      }
      await record({
        stage: "operation-query-delivered",
        operationId: params.operationId,
        actual: result,
      });
    }
    if (method === "forkSession")
      await record({
        stage: "fork-reply-delivered",
        operationId: params.operationId,
      });
    return result;
  });
};
import(
  pathToFileURL(path.resolve(process.cwd(), "dist-electron/desktop/main.js"))
    .href
).catch((error) => {
  console.error(error);
  app.exit(1);
});
