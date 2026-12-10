import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { takePendingInstall } from "../src/runtime/update-manager.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

async function setup(content: string, recordedHash?: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-pending-"));
  roots.push(root);
  const artifactPath = path.join(root, "setup.exe");
  await fs.writeFile(artifactPath, content);
  const sha256 =
    recordedHash ?? crypto.createHash("sha256").update(content).digest("hex");
  const marker = path.join(root, "update-pending.json");
  await fs.writeFile(
    marker,
    JSON.stringify({ version: "0.2.0", artifactPath, sha256 }),
  );
  return { root, artifactPath, marker };
}

describe("takePendingInstall", () => {
  it("hashes multi-chunk installers without a whole-file read", async () => {
    const { root, artifactPath } = await setup("multi-chunk-".repeat(20000));
    const originalRead = fsSync.readFileSync.bind(fsSync);
    const readFile = vi
      .spyOn(fsSync, "readFileSync")
      .mockImplementation((target, options) => {
        if (String(target) === artifactPath)
          throw new Error("whole artifact read forbidden");
        return originalRead(target, options);
      });
    const close = vi.spyOn(fsSync, "closeSync");
    try {
      expect(takePendingInstall(root)).toEqual({
        version: "0.2.0",
        artifactPath,
      });
      expect(close).toHaveBeenCalled();
    } finally {
      readFile.mockRestore();
      close.mockRestore();
    }
  });

  it("closes installer handles and refuses installation when a chunk read fails", async () => {
    const { root, marker } = await setup("installer");
    const original = fsSync.readSync.bind(fsSync);
    const realOpen = fsSync.openSync.bind(fsSync);
    const close = vi.spyOn(fsSync, "closeSync");
    let artifactFd: number | undefined;
    const open = vi
      .spyOn(fsSync, "openSync")
      .mockImplementation((target, flags, mode) => {
        const result = realOpen(target, flags, mode);
        if (String(target).endsWith("setup.exe")) artifactFd = result;
        return result;
      });
    const failedRead = vi
      .spyOn(fsSync, "readSync")
      .mockImplementation((...args) => {
        if (args[0] === artifactFd)
          throw new Error("fixture chunk read failure");
        return original(...args);
      });
    try {
      expect(takePendingInstall(root)).toBeUndefined();
      expect(artifactFd).toBeDefined();
      expect(close).toHaveBeenCalledWith(artifactFd);
      await expect(fs.access(marker)).rejects.toThrow();
    } finally {
      failedRead.mockRestore();
      open.mockRestore();
      close.mockRestore();
    }
  });
  it("does not launch when another consumer removes the marker after it was read", async () => {
    const { root, artifactPath, marker } = await setup("installer");
    const original = fsSync.readFileSync.bind(fsSync);
    const read = vi
      .spyOn(fsSync, "readFileSync")
      .mockImplementationOnce((target, options) => {
        const bytes = original(target, options);
        fsSync.unlinkSync(marker);
        return bytes;
      });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(takePendingInstall(root)).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
      expect(await fs.readFile(artifactPath, "utf8")).toBe("installer");
      await expect(fs.access(marker)).rejects.toThrow();
    } finally {
      read.mockRestore();
      warn.mockRestore();
    }
  });
  it("refuses to return an installer if its marker cannot be consumed", async () => {
    const { root, artifactPath, marker } = await setup("installer");
    const remove = vi.spyOn(fsSync, "unlinkSync").mockImplementationOnce(() => {
      throw new Error("fixture marker denied");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(takePendingInstall(root)).toBeUndefined();
      expect(warn).toHaveBeenCalled();
      await expect(fs.access(marker)).resolves.toBeUndefined();
      expect(await fs.readFile(artifactPath, "utf8")).toBe("installer");
    } finally {
      remove.mockRestore();
      warn.mockRestore();
    }
    expect(takePendingInstall(root)).toEqual({
      version: "0.2.0",
      artifactPath,
    });
    await expect(fs.access(marker)).rejects.toThrow();
    expect(takePendingInstall(root)).toBeUndefined();
  });
  it.each(["{invalid", "null", "[]", "42", '"text"', "true"])(
    "consumes invalid marker %s without throwing",
    async (raw) => {
      const { root, marker, artifactPath } = await setup("installer");
      await fs.writeFile(marker, raw);
      expect(takePendingInstall(root)).toBeUndefined();
      await expect(fs.access(marker)).rejects.toThrow();
      expect(await fs.readFile(artifactPath, "utf8")).toBe("installer");
      expect(takePendingInstall(root)).toBeUndefined();
    },
  );
  it("returns a verified installer and consumes the marker", async () => {
    const { root, artifactPath, marker } = await setup("installer");
    expect(takePendingInstall(root)).toEqual({
      version: "0.2.0",
      artifactPath,
    });
    await expect(fs.access(marker)).rejects.toThrow();
    expect(takePendingInstall(root)).toBeUndefined();
  });

  it("refuses an artifact whose hash changed, and still clears the marker", async () => {
    const { root, marker } = await setup("installer", "0".repeat(64));
    expect(takePendingInstall(root)).toBeUndefined();
    await expect(fs.access(marker)).rejects.toThrow();
  });

  it("returns undefined without a marker", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-pending-"));
    roots.push(root);
    expect(takePendingInstall(root)).toBeUndefined();
  });
});
