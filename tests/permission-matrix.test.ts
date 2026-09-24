import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "vitest";
import { executeTool } from "../src/runtime/tools.js";

describe("permission matrix", () => {
  it("requires approval for ask-mode writes and commands", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-permission-"),
    );
    const approvals: Array<{ tool: string; risk: string }> = [];
    const context = {
      cwd: root,
      permissionMode: "ask" as const,
      signal: new AbortController().signal,
      requestApproval: async (input: { tool: string; risk: string }) => {
        approvals.push(input);
        return false;
      },
    };
    const write = await executeTool(
      "write_file",
      { path: "blocked.txt", content: "blocked" },
      context,
    );
    const command = await executeTool(
      "run_command",
      { command: "Write-Output blocked" },
      context,
    );
    assert.equal(write.state, "cancelled");
    assert.equal(command.state, "cancelled");
    assert.deepEqual(
      approvals.map((approval) => approval.tool),
      ["write_file", "run_command"],
    );
    await assert.rejects(fs.access(path.join(root, "blocked.txt")));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  it("rejects workspace escape paths in every execution mode", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-permission-"),
    );
    for (const permissionMode of ["auto", "full", "yolo"] as const) {
      const result = await executeTool(
        "write_file",
        { path: "../outside.txt", content: "no" },
        {
          cwd: root,
          permissionMode,
          signal: new AbortController().signal,
          requestApproval: async () => true,
        },
      );
      assert.equal(result.state, "failed");
      assert.match(result.text, /outside/);
    }
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
});
