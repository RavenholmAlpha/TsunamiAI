import path from "node:path";
import { DiagnosticsService } from "./diagnostics.js";

/**
 * Notes in logs/runtime.log why the Host started and ended. The app and the
 * Host both write there, so that a lost Host can be explained afterwards.
 */
export function hostLog(
  dataDir: string,
  source: "app" | "host",
): (text: string) => Promise<void> {
  const diagnostics = new DiagnosticsService(path.join(dataDir, "logs"));
  return (text) =>
    diagnostics
      .appendLog(
        `${new Date().toISOString()} [${source} ${process.pid}] ${text.slice(0, 4_000).replace(/\s*\n\s*/g, " ")}\n`,
      )
      .catch(() => undefined);
}
