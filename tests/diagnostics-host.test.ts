import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("diagnostics Host IPC", () => {
  it("exports redacted runtime data and appends a bounded log line", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-diagnostics-host-"),
    );
    roots.push(root);
    const host = new RuntimeHost(path.join(root, "data"), 60 * 60 * 1000);
    const client = new HostClient(path.join(root, "data"));
    await host.start();
    try {
      await expect(
        client.request("appendDiagnosticLog", { line: "runtime ok" }),
      ).resolves.toEqual({ ok: true });
      const exported = (await client.request("exportDiagnostics")) as {
        runs: unknown[];
        approvals: unknown[];
      };
      expect(Array.isArray(exported.runs)).toBe(true);
      expect(Array.isArray(exported.approvals)).toBe(true);
      expect(JSON.stringify(exported)).not.toContain("apiKey");
      expect(
        await fs.readFile(
          path.join(root, "data", "logs", "runtime.log"),
          "utf8",
        ),
      ).toContain("runtime ok");
    } finally {
      client.close();
      await host.stop();
    }
  });
});
