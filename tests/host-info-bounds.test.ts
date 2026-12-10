import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { readHostInfo } from "../src/runtime/host.js";

it("rejects invalid discovery PIDs and oversized metadata while retaining valid records", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-info-bounds-"));
  const file = path.join(root, "host.json");
  const valid = {
    endpoint: "fixture-endpoint",
    token: "fixture-token",
    pid: process.pid,
    version: "fixture",
  };
  try {
    await fs.writeFile(file, JSON.stringify(valid));
    expect(await readHostInfo(root)).toEqual(valid);
    for (const pid of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await fs.writeFile(file, JSON.stringify({ ...valid, pid }));
      expect(await readHostInfo(root)).toBeUndefined();
    }
    await fs.writeFile(file, JSON.stringify(valid) + " ".repeat(16 * 1024));
    expect(await readHostInfo(root)).toBeUndefined();
    await fs.writeFile(file, JSON.stringify(valid));
    const originalOpen = fs.open.bind(fs);
    let opened: Awaited<ReturnType<typeof fs.open>> | undefined;
    const open = vi
      .spyOn(fs, "open")
      .mockImplementationOnce(async (target, flags, mode) => {
        await fs.truncate(file, 32 * 1024);
        opened = await originalOpen(target, flags, mode);
        return opened;
      });
    try {
      expect(await readHostInfo(root)).toBeUndefined();
      expect(opened?.fd).toBe(-1);
    } finally {
      open.mockRestore();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
