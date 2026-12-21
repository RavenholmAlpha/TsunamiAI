import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { selectUpdatePublicKey } from "../src/runtime/update-public-key.js";

const roots: string[] = [];
const script = path.resolve("scripts/stage-update-key.mjs");
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

describe("packaged update key staging", () => {
  it("pins packaged verification to the bundled key and keeps environment overrides development-only", () => {
    expect(selectUpdatePublicKey(true, "attacker-key", " pinned-key ")).toBe(
      "pinned-key",
    );
    expect(
      selectUpdatePublicKey(true, "attacker-key", undefined),
    ).toBeUndefined();
    expect(selectUpdatePublicKey(false, " dev-key ", "bundled-key")).toBe(
      "dev-key",
    );
    expect(selectUpdatePublicKey(false, "  ", "bundled-key")).toBe(
      "bundled-key",
    );
  });

  it("keeps installer resource and pre-package stage script wired", async () => {
    const config = JSON.parse(
      await fs.readFile(path.resolve("package.json"), "utf8"),
    ) as {
      scripts: Record<string, string>;
      build: { extraResources: Array<{ from: string; to: string }> };
    };
    const packageCommand = config.scripts.package;
    expect(packageCommand).toBeDefined();
    if (!packageCommand) throw new Error("Missing package script");
    expect(packageCommand.indexOf("npm run build:update-key")).toBeLessThan(
      packageCommand.indexOf("electron-builder"),
    );
    expect(config.build.extraResources).toContainEqual({
      from: "dist-update/update-public.pem",
      to: "update-public.pem",
    });
  });

  it("requires only a public Ed25519 key and stages it as the named resource", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-update-key-"),
    );
    roots.push(root);
    const keys = crypto.generateKeyPairSync("ed25519");
    const publicFile = path.join(root, "public.pem");
    await fs.writeFile(
      publicFile,
      keys.publicKey.export({ type: "spki", format: "pem" }),
    );
    const missing = spawnSync(process.execPath, [script], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    });
    expect(missing.status).not.toBe(0);
    const valid = spawnSync(process.execPath, [script], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        TSUNAMI_UPDATE_PUBLIC_KEY_FILE: publicFile,
      },
    });
    expect(valid.status, valid.stderr).toBe(0);
    expect(
      await fs.readFile(
        path.join(root, "dist-update", "update-public.pem"),
        "utf8",
      ),
    ).toContain("BEGIN PUBLIC KEY");
    const privateFile = path.join(root, "private.pem");
    await fs.writeFile(
      privateFile,
      keys.privateKey.export({ type: "pkcs8", format: "pem" }),
    );
    const privateResult = spawnSync(process.execPath, [script], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        TSUNAMI_UPDATE_PUBLIC_KEY_FILE: privateFile,
      },
    });
    expect(privateResult.status).not.toBe(0);
    expect(privateResult.stderr).toContain("public key");
    const rsa = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const rsaFile = path.join(root, "rsa.pem");
    await fs.writeFile(
      rsaFile,
      rsa.publicKey.export({ type: "spki", format: "pem" }),
    );
    const rsaResult = spawnSync(process.execPath, [script], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        TSUNAMI_UPDATE_PUBLIC_KEY_FILE: rsaFile,
      },
    });
    expect(rsaResult.status).not.toBe(0);
    expect(rsaResult.stderr).toContain("Ed25519");
  });

  it("continues without a key only when asked to, and then drops an older one", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-update-key-"),
    );
    roots.push(root);
    const staged = path.join(root, "dist-update", "update-public.pem");
    await fs.mkdir(path.dirname(staged));
    await fs.writeFile(staged, "a key from an earlier build");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      TSUNAMI_ALLOW_MISSING_UPDATE_KEY: "1",
    };
    delete env.TSUNAMI_UPDATE_PUBLIC_KEY_FILE;
    const result = spawnSync(process.execPath, [script], {
      cwd: root,
      encoding: "utf8",
      env,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("will refuse every update");
    await expect(fs.access(staged)).rejects.toThrow("ENOENT");
  });
});
