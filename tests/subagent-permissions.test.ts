import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildPermissionExtension } from "../src/runtime/engine-adapter.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

describe("subagent tool restrictions", () => {
  it("blocks tools outside the role allowlist before any approval", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "subagent-permissions-"),
    );
    roots.push(root);
    const file = path.join(root, "permissions.mjs");
    await fs.writeFile(
      file,
      buildPermissionExtension({
        projectRoot: root,
        permissionMode: "yolo",
        includeCompatibilityTools: false,
        mutatingVaultTools: [],
        allowedTools: ["read"],
      }),
    );
    type Handler = (
      event: { toolName: string; input: unknown },
      ctx: { hasUI: boolean; ui: { confirm: () => Promise<boolean> } },
    ) => Promise<{ block?: boolean } | undefined>;
    const extension = (await import(pathToFileURL(file).href)) as {
      default: (engine: {
        on: (name: string, handler: Handler) => void;
        registerTool: () => void;
      }) => void;
    };
    let toolCall: Handler | undefined;
    extension.default({
      on: (name, handler) => {
        if (name === "tool_call") toolCall = handler;
      },
      registerTool: () => undefined,
    });
    let approvals = 0;
    const ctx = {
      hasUI: true,
      ui: {
        confirm: async () => {
          approvals += 1;
          return true;
        },
      },
    };
    expect(
      await toolCall?.({ toolName: "read", input: { path: "file.txt" } }, ctx),
    ).toBeUndefined();
    for (const name of [
      "write",
      "read_file",
      "powershell",
      "agent",
      "mcp_remote",
    ])
      expect(
        (await toolCall?.({ toolName: name, input: {} }, ctx))?.block,
        name,
      ).toBe(true);
    expect(approvals).toBe(0);
  });
});
