import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiagnosticsService } from "../src/runtime/diagnostics.js";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});
async function fixture(limit = 64, retainedLogs = 2) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-log-limit-"));
  roots.push(root);
  return {
    root,
    service: new DiagnosticsService(root, { maxLogBytes: limit, retainedLogs }),
  };
}

describe("diagnostic log resource limits", () => {
  it("bounds concurrent writes and retains the latest complete entries", async () => {
    const { root, service } = await fixture(16, 2);
    const lines = Array.from(
      { length: 10 },
      (_, index) => `line-${index.toString().padStart(8, "0")}\n`,
    );
    await Promise.all(lines.map((line) => service.appendLog(line)));
    expect((await fs.readdir(root)).sort()).toEqual([
      "runtime.log",
      "runtime.log.1",
      "runtime.log.2",
    ]);
    for (const [index, name] of [
      "runtime.log",
      "runtime.log.1",
      "runtime.log.2",
    ].entries()) {
      const bytes = await fs.readFile(path.join(root, name));
      expect(bytes.length).toBeLessThanOrEqual(16);
      expect(bytes.toString()).toBe(lines[9 - index]);
    }
  });
  it.each([1, 12, 16, 64])(
    "truncates oversized UTF-8 entries within %i bytes",
    async (limit) => {
      const { root, service } = await fixture(limit);
      await service.appendLog("\u4e2d\u6587".repeat(100));
      const bytes = await fs.readFile(path.join(root, "runtime.log"));
      expect(bytes.length).toBeLessThanOrEqual(limit);
      expect(bytes.toString("utf8")).not.toContain("\ufffd");
      expect((await fs.readdir(root)).length).toBe(1);
    },
  );
  it("rejects failed rotation without exceeding the cap and recovers next write", async () => {
    const { root, service } = await fixture(16);
    await service.appendLog("first-line-1234\n");
    vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("disk unavailable"));
    await expect(service.appendLog("second-line-123\n")).rejects.toThrow(
      "disk unavailable",
    );
    expect(await fs.readFile(path.join(root, "runtime.log"), "utf8")).toBe(
      "first-line-1234\n",
    );
    await service.appendLog("third-line-1234\n");
    expect(await fs.readFile(path.join(root, "runtime.log"), "utf8")).toBe(
      "third-line-1234\n",
    );
  });
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5])(
    "rejects invalid limits %s",
    (value) => {
      expect(
        () => new DiagnosticsService("unused", { maxLogBytes: value }),
      ).toThrow(/positive safe integers/);
      expect(
        () => new DiagnosticsService("unused", { retainedLogs: value }),
      ).toThrow(/positive safe integers/);
    },
  );
});
