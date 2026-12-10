import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { executeTool } from "../src/runtime/tools.js";

it("terminates a shell process tree on timeout", async () => {
  const command =
    process.platform === "win32" ? "Start-Sleep -Seconds 5" : "sleep 5";
  const result = await executeTool(
    "run_command",
    { command, timeoutMs: 50 },
    {
      cwd: process.cwd(),
      permissionMode: "auto",
      signal: new AbortController().signal,
      requestApproval: async () => true,
    },
  );
  expect(result.state).toBe("failed");
  expect(result.text).toContain("Timed out");
}, 5000);

it.skipIf(process.platform === "win32")(
  "timeout kills POSIX shell descendants in the owned process group",
  async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-shell-tree-"),
    );
    const marker = path.join(root, "orphan-ran.txt");
    try {
      const command = `node -e 'setTimeout(()=>require("fs").writeFileSync(${JSON.stringify(marker)},"alive"),1200)' & wait`;
      const result = await executeTool(
        "run_command",
        { command, timeoutMs: 100 },
        {
          cwd: root,
          permissionMode: "auto",
          signal: new AbortController().signal,
          requestApproval: async () => true,
        },
      );
      expect(result.state).toBe("failed");
      expect(result.text).toContain("Timed out");
      await new Promise((resolve) => setTimeout(resolve, 1400));
      await expect(fs.access(marker)).rejects.toThrow();
    } finally {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
