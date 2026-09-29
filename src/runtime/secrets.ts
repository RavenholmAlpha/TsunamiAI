import crypto from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

interface ElectronSafeStorage {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}
interface EncryptedSecret {
  mode: "electron" | "aes";
  value: string;
  iv?: string;
  tag?: string;
}

export class SecretStore {
  private readonly file: string;
  private readonly values = new Map<string, EncryptedSecret>();
  private loading?: Promise<void>;
  /** Writes are chained so concurrent renames never race on secrets.json. */
  private writing: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.file = path.join(dataDir, "secrets.json");
  }

  async set(ref: string, value: string): Promise<void> {
    await this.load();
    const encrypted = this.encrypt(value);
    this.values.set(ref, encrypted);
    await this.persist();
  }
  async get(ref: string): Promise<string | undefined> {
    await this.load();
    const value = this.values.get(ref);
    return value ? this.decrypt(value) : undefined;
  }
  async delete(ref: string): Promise<void> {
    await this.load();
    this.values.delete(ref);
    await this.persist();
  }
  async has(ref: string): Promise<boolean> {
    await this.load();
    return this.values.has(ref);
  }

  private load(): Promise<void> {
    // Every caller awaits the same read, so none observes a half-loaded map.
    this.loading ??= this.readFile();
    return this.loading;
  }

  private async readFile(): Promise<void> {
    try {
      const raw = await fs.readFile(this.file, "utf8");
      const parsed = JSON.parse(raw) as Record<string, EncryptedSecret>;
      for (const [key, value] of Object.entries(parsed))
        this.values.set(key, value);
    } catch {
      /* first run */
    }
  }

  private persist(): Promise<void> {
    const next = this.writing.then(() => this.writeFile());
    // A failed write must not wedge later writes; the caller still sees it.
    this.writing = next.catch(() => undefined);
    return next;
  }

  private async writeFile(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    // Write-then-rename so a crash mid-write never truncates every credential.
    const temp = `${this.file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    await fs.writeFile(
      temp,
      JSON.stringify(Object.fromEntries(this.values), null, 2),
      { encoding: "utf8", mode: 0o600 },
    );
    try {
      await fs.rename(temp, this.file);
    } catch (error) {
      await fs.rm(temp, { force: true });
      throw error;
    }
  }

  private encrypt(value: string): EncryptedSecret {
    const safeStorage = getSafeStorage();
    if (safeStorage?.isEncryptionAvailable())
      return {
        mode: "electron",
        value: safeStorage.encryptString(value).toString("base64"),
      };
    // The AES fallback key is derived from hostname + username, which any local
    // process can recompute; it is obfuscation, not protection. Inside the app
    // we refuse it rather than silently storing credentials that weakly.
    if (process.versions.electron && !allowInsecureFallback())
      throw new Error(
        "OS credential protection (safeStorage) is unavailable; refusing to store the credential insecurely",
      );
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", machineKey(), iv);
    const ciphertext = Buffer.concat([
      cipher.update(value, "utf8"),
      cipher.final(),
    ]);
    return {
      mode: "aes",
      value: ciphertext.toString("base64"),
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
    };
  }

  private decrypt(value: EncryptedSecret): string {
    const safeStorage = getSafeStorage();
    if (value.mode === "electron") {
      if (!safeStorage?.isEncryptionAvailable())
        throw new Error(
          "OS credential protection is unavailable; cannot decrypt this credential",
        );
      return safeStorage.decryptString(Buffer.from(value.value, "base64"));
    }
    if (!value.iv || !value.tag)
      throw new Error("Invalid encrypted credential record");
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      machineKey(),
      Buffer.from(value.iv, "base64"),
    );
    decipher.setAuthTag(Buffer.from(value.tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(value.value, "base64")),
      decipher.final(),
    ]).toString("utf8");
  }
}

/** Explicit opt-in for headless environments without an OS keyring. */
function allowInsecureFallback(): boolean {
  return process.env.TSUNAMI_ALLOW_INSECURE_SECRETS === "1";
}

function machineKey(): Buffer {
  return crypto
    .createHash("sha256")
    .update(`${os.hostname()}::${os.userInfo().username}::TSUNAMI`)
    .digest();
}

function getSafeStorage(): ElectronSafeStorage | undefined {
  try {
    const runtime = requireElectron();
    return runtime.safeStorage as ElectronSafeStorage | undefined;
  } catch {
    return undefined;
  }
}

function requireElectron(): { safeStorage?: unknown } {
  // Electron is available in the packaged Host process. The guarded lookup keeps
  // provider fixtures runnable under plain Node without importing Electron.
  return createRequire(import.meta.url)("electron") as {
    safeStorage?: unknown;
  };
}
