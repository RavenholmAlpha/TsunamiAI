import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { hostLog } from "../src/runtime/host-log.js";

it("writes one dated line per entry, with the process and without secrets", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ts-host-log-"));
  try {
    const log = hostLog(root, "host");
    await log("started");
    await log(
      "uncaught error: Error: refused https://u:p@example.invalid/?token=abc\n    at run (host.js:1)\n    at next (host.js:2)",
    );
    const lines = (
      await fs.readFile(path.join(root, "logs", "runtime.log"), "utf8")
    )
      .trimEnd()
      .split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(
      new RegExp(
        `^\\d{4}-\\d{2}-\\d{2}T[\\d:.]+Z \\[host ${process.pid}\\] started$`,
      ),
    );
    expect(lines[1]).toContain("at run (host.js:1) at next (host.js:2)");
    expect(lines[1]).not.toMatch(/u:p@|abc/);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("never fails the caller when the log cannot be written", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ts-host-log-"));
  try {
    await fs.writeFile(path.join(root, "logs"), "not a folder");
    await expect(hostLog(root, "app")("started")).resolves.toBeUndefined();
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
