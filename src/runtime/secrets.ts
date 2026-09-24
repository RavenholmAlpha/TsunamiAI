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
  private loaded = false;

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
  has(ref: string): boolean {
    return this.values.has(ref);
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await fs.readFile(this.file, "utf8");
      const parsed = JSON.parse(raw) as Record<string, EncryptedSecret>;
      for (const [key, value] of Object.entries(parsed))
        this.values.set(key, value);
    } catch {
      /* first run */
    }
  }

  private async persist(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(
      this.file,
      JSON.stringify(Object.fromEntries(this.values), null, 2),
      { encoding: "utf8", mode: 0o600 },
    );
  }

  private encrypt(value: string): EncryptedSecret {
    const safeStorage = getSafeStorage();
    if (safeStorage?.isEncryptionAvailable())
      return {
        mode: "electron",
        value: safeStorage.encryptString(value).toString("base64"),
      };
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
