import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export interface UpdateManifest {
  version: string;
  url: string;
  sha256: string;
  notes?: string;
  signature?: string;
}

export type UpdatePhase =
  | "idle"
  | "available"
  | "downloading"
  | "ready"
  | "failed";

export interface UpdateState {
  phase: UpdatePhase | "rollback-required";
  currentVersion: string;
  targetVersion?: string;
  manifestUrl?: string;
  artifactPath?: string;
  backupPath?: string;
  error?: string;
  updatedAt: string;
  migrationStatus?: "pending" | "succeeded" | "failed";
  rollbackRequired?: boolean;
}

const STATE_FILE = "update-state.json";
const PENDING_FILE = "update-pending.json";

export class UpdateManager {
  constructor(
    private readonly dataDir: string,
    private readonly currentVersion = "0.1.0",
    private readonly options: { manifestPublicKey?: string } = {},
  ) {}

  async state(): Promise<UpdateState> {
    try {
      const value = JSON.parse(
        await fs.readFile(path.join(this.dataDir, STATE_FILE), "utf8"),
      ) as UpdateState;
      if (value && typeof value.phase === "string") return value;
    } catch {
      /* first run */
    }
    return this.initialState();
  }

  async check(manifestUrl: string): Promise<UpdateState> {
    try {
      const manifest = await this.readManifest(manifestUrl);
      const current = await this.state();
      const next: UpdateState = {
        phase:
          compareVersions(manifest.version, this.currentVersion) > 0
            ? "available"
            : "idle",
        currentVersion: this.currentVersion,
        targetVersion: manifest.version,
        manifestUrl,
        updatedAt: new Date().toISOString(),
      };
      if (current.backupPath) next.backupPath = current.backupPath;
      return this.writeState(next);
    } catch (error) {
      return this.writeState({
        ...(await this.state()),
        phase: "failed",
        error: error instanceof Error ? error.message : String(error),
        updatedAt: new Date().toISOString(),
      });
    }
  }

  async download(): Promise<UpdateState> {
    const current = await this.state();
    if (!current.manifestUrl || !current.targetVersion)
      throw new Error("No update manifest is available");
    const manifest = await this.readManifest(current.manifestUrl);
    if (manifest.version !== current.targetVersion)
      throw new Error("Update manifest changed since the availability check");
    const downloading = await this.writeState({
      ...current,
      phase: "downloading",
      error: undefined,
      updatedAt: new Date().toISOString(),
    });
    void downloading;
    try {
      const content = await readUrl(manifest.url);
      const digest = crypto.createHash("sha256").update(content).digest("hex");
      if (digest.toLowerCase() !== manifest.sha256.toLowerCase())
        throw new Error("Update SHA-256 does not match manifest");
      const directory = path.join(this.dataDir, "updates");
      await fs.mkdir(directory, { recursive: true });
      const artifactPath = path.join(
        directory,
        `TSUNAMI-${manifest.version}.exe`,
      );
      const temporary = `${artifactPath}.${process.pid}.tmp`;
      await fs.writeFile(temporary, content);
      await fs.rename(temporary, artifactPath);
      return this.writeState({
        ...current,
        phase: "ready",
        targetVersion: manifest.version,
        artifactPath,
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      return this.writeState({
        ...current,
        phase: "failed",
        error: error instanceof Error ? error.message : String(error),
        updatedAt: new Date().toISOString(),
      });
    }
  }

  async backup(): Promise<UpdateState> {
    const current = await this.state();
    const backupPath = path.join(
      path.dirname(this.dataDir),
      "tsunami-backups",
      `${Date.now()}-${crypto.randomUUID()}`,
    );
    await fs.mkdir(path.dirname(backupPath), { recursive: true });
    await fs.cp(this.dataDir, backupPath, {
      recursive: true,
      filter: (source) =>
        !source.startsWith(path.join(this.dataDir, "updates")),
    });
    return this.writeState({
      ...current,
      backupPath,
      updatedAt: new Date().toISOString(),
    });
  }

  async restore(backupPath?: string): Promise<void> {
    const state = await this.state();
    const source = backupPath ?? state.backupPath;
    if (!source) throw new Error("No update backup is available");
    await fs.access(source);
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.cp(source, this.dataDir, { recursive: true, force: true });
  }

  async prepareInstall(): Promise<UpdateState> {
    const state = await this.state();
    if (state.phase !== "ready" || !state.artifactPath || !state.manifestUrl)
      throw new Error("Downloaded update is not ready");
    const manifest = await this.readManifest(state.manifestUrl);
    if (manifest.version !== state.targetVersion)
      throw new Error("Update manifest changed before installation");
    const artifact = await fs.readFile(state.artifactPath);
    const digest = crypto.createHash("sha256").update(artifact).digest("hex");
    if (digest.toLowerCase() !== manifest.sha256.toLowerCase())
      throw new Error("Downloaded update hash changed before installation");
    await fs.writeFile(
      path.join(this.dataDir, PENDING_FILE),
      `${JSON.stringify({ version: state.targetVersion, artifactPath: state.artifactPath, createdAt: new Date().toISOString() }, null, 2)}\n`,
      "utf8",
    );
    return state;
  }

  async clearPending(): Promise<void> {
    await fs.rm(path.join(this.dataDir, PENDING_FILE), { force: true });
  }

  async uninstallData(policy: "preserve" | "delete"): Promise<void> {
    if (policy === "preserve") return;
    await fs.rm(this.dataDir, { recursive: true, force: true });
  }

  async recordMigrationFailure(error: string): Promise<UpdateState> {
    return this.writeState({
      ...(await this.state()),
      phase: "rollback-required",
      migrationStatus: "failed",
      rollbackRequired: true,
      error,
      updatedAt: new Date().toISOString(),
    });
  }

  private async readManifest(url: string): Promise<UpdateManifest> {
    const raw = (await readUrl(url)).toString("utf8");
    const value = JSON.parse(raw) as Partial<UpdateManifest>;
    if (
      typeof value.version !== "string" ||
      !/^\d+\.\d+\.\d+$/.test(value.version) ||
      typeof value.url !== "string" ||
      typeof value.sha256 !== "string" ||
      !/^([0-9a-f]{64})$/i.test(value.sha256)
    )
      throw new Error("Update manifest is invalid");
    if (this.options.manifestPublicKey) {
      if (!value.signature)
        throw new Error("Update manifest signature is missing");
      const { signature, ...unsigned } = value;
      const valid = crypto.verify(
        null,
        Buffer.from(JSON.stringify(unsigned)),
        this.options.manifestPublicKey,
        Buffer.from(signature, "base64"),
      );
      if (!valid) throw new Error("Update manifest signature is invalid");
    }
    return value as UpdateManifest;
  }

  private initialState(): UpdateState {
    return {
      phase: "idle",
      currentVersion: this.currentVersion,
      updatedAt: new Date(0).toISOString(),
    };
  }

  private async writeState(state: UpdateState): Promise<UpdateState> {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.writeFile(
      path.join(this.dataDir, STATE_FILE),
      `${JSON.stringify(state, null, 2)}\n`,
      "utf8",
    );
    return state;
  }
}

async function readUrl(value: string): Promise<Buffer> {
  const url = new URL(value);
  if (url.protocol === "file:") return fs.readFile(url);
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error("Update URL must use http, https, or file");
  const response = await fetch(url);
  if (!response.ok)
    throw new Error(`Update request failed with HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

function compareVersions(left: string, right: string): number {
  const parse = (value: string) =>
    value.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < 3; index += 1) {
    if ((a[index] ?? 0) !== (b[index] ?? 0))
      return (a[index] ?? 0) > (b[index] ?? 0) ? 1 : -1;
  }
  return 0;
}
