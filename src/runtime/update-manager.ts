import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import Database from "better-sqlite3";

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
/**
 * Entries of the data directory that are no user data: installers, the address
 * and the lock of the running Host, and browser state that changes while
 * a window is open.
 */
const NOT_BACKED_UP = new Set([
  "updates",
  PENDING_FILE,
  "host.json",
  "host.lock",
  "host.lock-journal",
  "Cache",
  "Code Cache",
  "Crashpad",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUCache",
  "Partitions",
  "Shared Dictionary",
  "blob_storage",
]);

function isUpdateState(value: unknown): value is UpdateState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const state = value as Record<string, unknown>;
  if (
    typeof state.phase !== "string" ||
    ![
      "idle",
      "available",
      "downloading",
      "ready",
      "failed",
      "rollback-required",
    ].includes(state.phase) ||
    typeof state.currentVersion !== "string" ||
    typeof state.updatedAt !== "string" ||
    !Number.isFinite(Date.parse(state.updatedAt))
  )
    return false;
  for (const key of [
    "targetVersion",
    "manifestUrl",
    "artifactPath",
    "backupPath",
    "error",
  ])
    if (state[key] !== undefined && typeof state[key] !== "string")
      return false;
  if (
    state.rollbackRequired !== undefined &&
    typeof state.rollbackRequired !== "boolean"
  )
    return false;
  if (
    state.migrationStatus !== undefined &&
    (typeof state.migrationStatus !== "string" ||
      !["pending", "succeeded", "failed"].includes(state.migrationStatus))
  )
    return false;
  return true;
}

export class UpdateManager {
  private downloadInFlight?: Promise<UpdateState>;

  constructor(
    private readonly dataDir: string,
    private readonly currentVersion = "0.1.0",
    private readonly options: {
      manifestPublicKey?: string;
      /** Packaged builds must verify manifests; refuse updates without a key. */
      requireSignature?: boolean;
    } = {},
  ) {}

  async state(): Promise<UpdateState> {
    try {
      const value: unknown = JSON.parse(
        await fs.readFile(path.join(this.dataDir, STATE_FILE), "utf8"),
      );
      if (isUpdateState(value)) return value;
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
    if (this.downloadInFlight) return this.downloadInFlight;
    const work = this.performDownload();
    this.downloadInFlight = work;
    try {
      return await work;
    } finally {
      if (this.downloadInFlight === work) this.downloadInFlight = undefined;
    }
  }

  private async performDownload(): Promise<UpdateState> {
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
      const directory = path.join(this.dataDir, "updates");
      await fs.mkdir(directory, { recursive: true });
      // macOS opens an installer according to its extension (.dmg or .zip).
      const extension =
        process.platform === "darwin"
          ? path.extname(new URL(manifest.url).pathname) || ".dmg"
          : ".exe";
      const artifactPath = path.join(
        directory,
        `TSUNAMI-${manifest.version}${extension}`,
      );
      const temporary = `${artifactPath}.${crypto.randomUUID()}.tmp`;
      const handle = await fs.open(temporary, "wx", 0o600);
      try {
        let digest: string;
        try {
          digest = await streamUrlToFile(manifest.url, handle);
        } finally {
          await handle.close();
        }
        if (digest.toLowerCase() !== manifest.sha256.toLowerCase())
          throw new Error("Update SHA-256 does not match manifest");
        await fs.rename(temporary, artifactPath);
      } finally {
        await fs.rm(temporary, { force: true });
      }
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
    const partial = `${backupPath}.partial`;
    await fs.mkdir(path.dirname(backupPath), { recursive: true });
    try {
      await fs.mkdir(partial, { mode: 0o700 });
      await copyRunningData(this.dataDir, partial);
      await fs.rename(partial, backupPath);
    } catch (error) {
      await fs.rm(partial, { recursive: true, force: true });
      throw error;
    }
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
    // A log of the newer database would be replayed into the restored one.
    for (const name of await fs.readdir(this.dataDir, { recursive: true })) {
      const database = name.replace(/-(?:wal|shm)$/, "");
      if (database !== name && fsSync.existsSync(path.join(source, database)))
        await fs.rm(path.join(this.dataDir, name), { force: true });
    }
    // Backups of older versions contain more than user data.
    await copyEntries(source, await userData(source), this.dataDir);
  }

  async prepareInstall(): Promise<UpdateState> {
    const state = await this.state();
    if (state.phase !== "ready" || !state.artifactPath || !state.manifestUrl)
      throw new Error("Downloaded update is not ready");
    const manifest = await this.readManifest(state.manifestUrl);
    if (manifest.version !== state.targetVersion)
      throw new Error("Update manifest changed before installation");
    const digest = await hashFileSha256(state.artifactPath);
    if (digest.toLowerCase() !== manifest.sha256.toLowerCase())
      throw new Error("Downloaded update hash changed before installation");
    await fs.writeFile(
      path.join(this.dataDir, PENDING_FILE),
      `${JSON.stringify({ version: state.targetVersion, artifactPath: state.artifactPath, sha256: digest, createdAt: new Date().toISOString() }, null, 2)}\n`,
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
    const raw = (await readUrl(url, 1024 * 1024)).toString("utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("Update manifest is invalid");
    const value = parsed as Partial<UpdateManifest>;
    if (
      typeof value.version !== "string" ||
      !/^\d+\.\d+\.\d+$/.test(value.version) ||
      !value.version
        .split(".")
        .every((part) => Number.isSafeInteger(Number(part))) ||
      (value.notes !== undefined && typeof value.notes !== "string") ||
      (value.signature !== undefined && typeof value.signature !== "string") ||
      typeof value.url !== "string" ||
      typeof value.sha256 !== "string" ||
      !/^([0-9a-f]{64})$/i.test(value.sha256)
    )
      throw new Error("Update manifest is invalid");
    if (this.options.requireSignature && !this.options.manifestPublicKey)
      throw new Error("Update signing key is not configured");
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
    const target = path.join(this.dataDir, STATE_FILE);
    const temporary = `${target}.${crypto.randomUUID()}.tmp`;
    const handle = await fs.open(temporary, "wx", 0o600);
    try {
      try {
        await handle.writeFile(`${JSON.stringify(state, null, 2)}\n`, "utf8");
      } finally {
        await handle.close();
      }
      await fs.rename(temporary, target);
    } finally {
      await fs.rm(temporary, { force: true });
    }
    return state;
  }
}

/**
 * The entries of a data directory or a backup that belong to the user. Sockets
 * and the links of Chromium's instance lock belong to a running process.
 */
async function userData(directory: string): Promise<string[]> {
  return (await fs.readdir(directory, { withFileTypes: true }))
    .filter(
      (entry) =>
        (entry.isFile() || entry.isDirectory()) &&
        !NOT_BACKED_UP.has(entry.name),
    )
    .map((entry) => entry.name);
}

async function copyEntries(
  from: string,
  names: string[],
  to: string,
  filter?: (source: string) => boolean,
): Promise<void> {
  for (const name of names)
    await fs.cp(path.join(from, name), path.join(to, name), {
      recursive: true,
      ...(filter ? { filter } : {}),
    });
}

/** Copies the data directory while the Host is using it. */
async function copyRunningData(dataDir: string, target: string): Promise<void> {
  const entries = await userData(dataDir);
  // SQLite holds Windows byte-range locks on active -shm files, and active WAL
  // databases (plus their -wal/-shm sidecars) are replaced below by a consistent
  // online SQLite backup rather than copied twice with fs.cp.
  const skipWalSidecars = (source: string) =>
    !source.endsWith(".db-wal") &&
    !source.endsWith(".db-shm") &&
    !(source.endsWith(".db") && fsSync.existsSync(`${source}-wal`));
  if (process.platform === "darwin" && entries.length) {
    // Clones the files on APFS, which Node cannot do: a library of several
    // gigabytes takes a second and no disk space. Fall back to a normal copy
    // when the data directory is on a non-APFS volume (exFAT/HFS+/network).
    try {
      await promisify(execFile)("/bin/cp", [
        "-cpR",
        ...entries.map((name) => path.join(dataDir, name)),
        target,
      ]);
    } catch {
      for (const name of await fs.readdir(target))
        await fs.rm(path.join(target, name), { recursive: true, force: true });
      await copyEntries(dataDir, entries, target, skipWalSidecars);
    }
  } else await copyEntries(dataDir, entries, target, skipWalSidecars);
  // Database and write-ahead log cannot be copied as files at one moment.
  const allowedTop = new Set(entries);
  const walLogs = (await fs.readdir(dataDir, { recursive: true })).filter(
    (entry) => {
      if (!entry.endsWith(".db-wal")) return false;
      const top = entry.split(path.sep)[0];
      return top !== undefined && allowedTop.has(top);
    },
  );
  for (const log of walLogs) {
    const name = log.slice(0, -"-wal".length);
    for (const suffix of ["", "-wal", "-shm"])
      await fs.rm(path.join(target, name + suffix), { force: true });
    await fs.mkdir(path.dirname(path.join(target, name)), { recursive: true });
    const database = new Database(path.join(dataDir, name), { readonly: true });
    try {
      // All pages in one step, so that a busy writer cannot restart the copy.
      await database.backup(path.join(target, name), {
        progress: () => 0x7fffffff,
      });
    } finally {
      database.close();
    }
  }
}

/**
 * Consumes the pending-install marker written by prepareInstall. Returns the
 * installer only if it still hashes to what was verified; the marker is
 * removed either way so a bad artifact is never retried on every quit.
 * Synchronous because it runs inside Electron's before-quit.
 */
export function takePendingInstall(
  dataDir: string,
): { version: string; artifactPath: string } | undefined {
  const file = path.join(dataDir, PENDING_FILE);
  let raw: string;
  try {
    raw = fsSync.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  try {
    fsSync.unlinkSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    console.warn("Removing update-pending marker failed:", error);
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const { version, artifactPath, sha256 } = value as Record<string, unknown>;
  if (
    typeof version !== "string" ||
    typeof artifactPath !== "string" ||
    typeof sha256 !== "string" ||
    !/^[0-9a-f]{64}$/i.test(sha256)
  )
    return undefined;
  try {
    if (!fsSync.statSync(artifactPath).isFile()) return undefined;
    const fd = fsSync.openSync(artifactPath, "r");
    const hash = crypto.createHash("sha256");
    try {
      if (!fsSync.fstatSync(fd).isFile()) return undefined;
      const buffer = Buffer.alloc(64 * 1024);
      let bytesRead: number;
      while (
        (bytesRead = fsSync.readSync(fd, buffer, 0, buffer.length, null)) > 0
      )
        hash.update(buffer.subarray(0, bytesRead));
    } finally {
      fsSync.closeSync(fd);
    }
    const digest = hash.digest("hex");
    if (digest.toLowerCase() !== sha256.toLowerCase()) return undefined;
  } catch {
    return undefined;
  }
  return { version, artifactPath };
}

/** A Windows installer is a program; a Mac disk image or archive is opened. */
export function installerCommand(
  artifactPath: string,
  platform: NodeJS.Platform = process.platform,
): { file: string; args: string[] } {
  return platform === "darwin"
    ? { file: "/usr/bin/open", args: [artifactPath] }
    : { file: artifactPath, args: [] };
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Updates come over https; plain http is only allowed to a local test server.
 * The Mac disk image has more than 550 MB; the time limit is for a server that
 * stops sending, not for the whole download.
 */
export async function readUrl(
  value: string,
  maxBytes = 2 * 1024 * 1024 * 1024,
  timeoutMs = 120_000,
): Promise<Buffer> {
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2_147_483_647
  )
    throw new RangeError(
      "Update timeout must be an integer between 1 and 2147483647 milliseconds",
    );
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new RangeError("Update byte limit must be a positive safe integer");
  let url = new URL(value);
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error("Update request timed out")),
    timeoutMs,
  );
  timer.unref();
  try {
    for (let redirects = 0; ; redirects++) {
      const local =
        url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
      if (url.protocol !== "https:" && !local)
        throw new Error("Update URL must use https");
      controller.signal.throwIfAborted();
      const response = await fetch(url, {
        redirect: "manual",
        signal: controller.signal,
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        if (redirects >= 5) throw new Error("Update redirect limit exceeded");
        const location = response.headers.get("location");
        if (!location) throw new Error("Update redirect is missing Location");
        url = new URL(location, url);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`Update request failed with HTTP ${response.status}`);
      }
      const declared = response.headers.get("content-length");
      if (declared && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
        await response.body?.cancel();
        throw new Error("Update response exceeds the byte limit");
      }
      if (!response.body) return Buffer.alloc(0);
      const reader = response.body.getReader();
      const chunks: Buffer[] = [];
      let bytes = 0;
      try {
        while (true) {
          const { done, value: chunk } = await reader.read();
          if (done) break;
          timer.refresh();
          bytes += chunk.byteLength;
          if (bytes > maxBytes)
            throw new Error("Update response exceeds the byte limit");
          chunks.push(Buffer.from(chunk));
        }
        return Buffer.concat(chunks, bytes);
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
      } finally {
        reader.releaseLock();
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

async function hashFileSha256(filePath: string): Promise<string> {
  const handle = await fs.open(filePath, "r");
  const hash = crypto.createHash("sha256");
  try {
    const buffer = Buffer.alloc(64 * 1024);
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

async function streamUrlToFile(
  value: string,
  handle: fs.FileHandle,
  maxBytes = 2 * 1024 * 1024 * 1024,
  timeoutMs = 120_000,
): Promise<string> {
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2_147_483_647
  )
    throw new RangeError(
      "Update timeout must be an integer between 1 and 2147483647 milliseconds",
    );
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new RangeError("Update byte limit must be a positive safe integer");
  let url = new URL(value);
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error("Update request timed out")),
    timeoutMs,
  );
  timer.unref();
  const hash = crypto.createHash("sha256");
  try {
    for (let redirects = 0; ; redirects++) {
      const local =
        url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
      if (url.protocol !== "https:" && !local)
        throw new Error("Update URL must use https");
      controller.signal.throwIfAborted();
      const response = await fetch(url, {
        redirect: "manual",
        signal: controller.signal,
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        if (redirects >= 5) throw new Error("Update redirect limit exceeded");
        const location = response.headers.get("location");
        if (!location) throw new Error("Update redirect is missing Location");
        url = new URL(location, url);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`Update request failed with HTTP ${response.status}`);
      }
      const declared = response.headers.get("content-length");
      if (declared && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
        await response.body?.cancel();
        throw new Error("Update response exceeds the byte limit");
      }
      if (!response.body) return hash.digest("hex");
      const reader = response.body.getReader();
      let bytes = 0;
      try {
        while (true) {
          const { done, value: chunk } = await reader.read();
          if (done) break;
          timer.refresh();
          bytes += chunk.byteLength;
          if (bytes > maxBytes)
            throw new Error("Update response exceeds the byte limit");
          hash.update(chunk);
          let written = 0;
          while (written < chunk.byteLength) {
            const res = await handle.write(
              chunk,
              written,
              chunk.byteLength - written,
            );
            if (res.bytesWritten <= 0)
              throw new Error("Short write while saving update artifact");
            written += res.bytesWritten;
          }
        }
        return hash.digest("hex");
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
      } finally {
        reader.releaseLock();
      }
    }
  } finally {
    clearTimeout(timer);
  }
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
