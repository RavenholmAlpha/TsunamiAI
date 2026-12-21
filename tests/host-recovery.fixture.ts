/** The app's Host code as a real process under plain Node, for the recovery tests. */
import fsSync from "node:fs";
import path from "node:path";
import { runHostProcess } from "../src/desktop/host-process.js";
import { RuntimeHost } from "../src/runtime/host.js";

const dataDir = process.argv
  .find((arg) => arg.startsWith("--data-dir="))!
  .slice("--data-dir=".length);
const note = (file: string, line: string) =>
  fsSync.appendFileSync(path.join(dataDir, file), `${line}\n`);

note("processes.log", String(process.pid));
const host = RuntimeHost.prototype as unknown as {
  dispatchMethod(
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown>;
  stop(): Promise<void>;
  finishStop(): Promise<void>;
  startLocked(): Promise<unknown>;
  accept(socket: unknown): void;
};
const original = host.dispatchMethod;
const stop = host.stop;
const { startLocked, accept, finishStop } = host;
// A Host that hangs while it starts: it is the Host of this data already, but nobody can ask it.
host.startLocked = async function () {
  if (fsSync.existsSync(path.join(dataDir, "hang-start"))) {
    note("hanging.log", String(process.pid));
    process.kill(process.pid, "SIGSTOP");
  }
  return startLocked.call(this);
};
// Every connection that the Host takes from its queue.
host.accept = function (socket) {
  note("accepted.log", String(process.pid));
  accept.call(this, socket);
};
// The scientific kernel gets more than ten seconds to finish what it writes.
host.stop = async function () {
  if (fsSync.existsSync(path.join(dataDir, "slow-stop")))
    await new Promise((resolve) => setTimeout(resolve, 13_000));
  return stop.call(this);
};
// The same, but from the moment when it takes no more requests.
host.finishStop = async function () {
  if (fsSync.existsSync(path.join(dataDir, "slow-finish")))
    await new Promise((resolve) => setTimeout(resolve, 13_000));
  return finishStop.call(this);
};
// Every change is noted outside the database, so that a repeated one shows.
host.dispatchMethod = async function (method, params) {
  if (method === "createProject") {
    note("executed.log", String(params.name));
    if (String(params.name).startsWith("slow"))
      await new Promise((resolve) => setTimeout(resolve, 60_000));
  }
  return original.call(this, method, params);
};

const app = {
  whenReady: async () => undefined,
  on: () => undefined,
  quit: () => process.exit(0),
  exit: (code?: number) => process.exit(code),
};
runHostProcess(app, dataDir, async () => {
  const reason = path.join(dataDir, "refuse-start");
  if (fsSync.existsSync(reason))
    throw new Error(fsSync.readFileSync(reason, "utf8"));
  const build = path.join(dataDir, "build");
  return new RuntimeHost(dataDir, undefined, {
    build: fsSync.existsSync(build)
      ? fsSync.readFileSync(build, "utf8")
      : undefined,
  });
});
