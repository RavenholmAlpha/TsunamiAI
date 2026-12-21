/**
 * Stands in for src/runtime/host.ts: the native modules of a checkout are built
 * for Node and cannot be loaded by Electron.
 */
import fsSync from "node:fs";
import path from "node:path";

export class RuntimeHost {
  constructor(private readonly dataDir: string) {}

  async start(): Promise<void> {
    setInterval(() => {
      const file = path.join(this.dataDir, "throw-now");
      if (!fsSync.existsSync(file)) return;
      fsSync.unlinkSync(file);
      throw new Error("nobody catches this");
    }, 50);
  }

  async stop(): Promise<void> {}
}

export const readHostInfo = async () => undefined;
export const isHostOf = () => false;
export const isHostMethod = () => true;
export const endpointFor = () => "";
export const endpointReachable = async () => false;
export const probeHost = async () => false;
export const MAX_HOST_RESPONSE_BYTES = 0;
