import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EngineAdapter,
  READ_ONLY_TOOL_NAMES,
} from "../src/runtime/engine-adapter.js";
import { executionToolNames } from "../src/runtime/tool-policy.js";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) {
    await fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  }
});

const RPC_FIXTURE = `
let buffer = "";
process.stdin.on("data", chunk => {
  buffer += chunk.toString("utf8");
  let index;
  while ((index = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    const command = JSON.parse(line);
    process.stdout.write(JSON.stringify({ type: "response", id: command.id, success: true }) + "\\n");
    if (command.type === "prompt") {
      process.stdout.write(JSON.stringify({ type: "fixture_env", ambient: Boolean(process.env.TSUNAMI_FIXTURE_TOKEN), override: Boolean(process.env.TSUNAMI_OVERRIDE_SECRET), marker: process.env.TSUNAMI_FIXTURE_MARKER, startupHooks: Boolean(process.env.NODE_OPTIONS || process.env.NODE_PATH), hasPath: Boolean(process.env.PATH || process.env.Path) }) + "\\n");
      process.stdout.write(JSON.stringify({ type: "fixture_argv", args: process.argv.slice(2) }) + "\\n");
      process.stdout.write(JSON.stringify({ type: "agent_end", messages: [] }) + "\\n");
      process.stdout.write(JSON.stringify({ type: "agent_settled" }) + "\\n");
    }
  }
});
`;

describe("desktop tool selection", () => {
  it("selects PowerShell on Windows and Bash elsewhere with native search tools", () => {
    expect(executionToolNames("win32")).toEqual([
      "read",
      "powershell",
      "edit",
      "write",
      "grep",
      "find",
      "ls",
    ]);
    for (const platform of ["linux", "darwin"] as const) {
      expect(executionToolNames(platform)).toEqual([
        "read",
        "bash",
        "edit",
        "write",
        "grep",
        "find",
        "ls",
      ]);
    }
  });

  it.each(["execute", "plan", "disabled"] as const)(
    "passes the %s tool policy to the actual child process",
    async (mode) => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), "tsunami-tool-policy-"),
      );
      roots.push(root);
      await fs.writeFile(path.join(root, "rpc-entry.js"), RPC_FIXTURE);
      vi.stubEnv("TSUNAMI_FIXTURE_TOKEN", "synthetic-ambient");
      const adapter = new EngineAdapter({
        env: {
          TSUNAMI_OVERRIDE_SECRET: "synthetic-override",
          NODE_OPTIONS: "--require=tsunami-nonexistent-preload-fixture",
          NODE_PATH: "tsunami-untrusted-module-path",
          TSUNAMI_FIXTURE_MARKER: "kept",
        },
        engineRoot: root,
        projectRoot: root,
        model: {
          protocol: "openai-chat",
          baseUrl: "http://127.0.0.1:1/v1",
          modelId: "fixture",
        },
        persistSession: false,
        enableTools: mode !== "disabled",
        readOnlyTools: mode === "plan",
      });
      try {
        const result = await adapter.run({
          message: "fixture",
          timeoutMs: 5000,
          idleTimeoutMs: 5000,
        });
        expect(result.settled, result.error).toBe(true);
        expect(
          result.events.find((entry) => entry.type === "fixture_env")?.raw,
        ).toMatchObject({
          ambient: false,
          override: false,
          marker: "kept",
          startupHooks: false,
          hasPath: true,
        });
        expect(process.env.TSUNAMI_FIXTURE_TOKEN).toBe("synthetic-ambient");
        const event = result.events.find(
          (entry) => entry.type === "fixture_argv",
        );
        const args = event?.raw.args as string[];
        expect(args).toBeDefined();
        if (mode === "disabled") {
          expect(args).toContain("--no-tools");
          expect(args).not.toContain("--tools");
        } else {
          expect(args).not.toContain("--no-tools");
          const selected = args[args.indexOf("--tools") + 1]?.split(",");
          expect(selected).toEqual(
            mode === "plan" ? [...READ_ONLY_TOOL_NAMES] : executionToolNames(),
          );
        }
      } finally {
        await adapter.dispose();
      }
    },
  );
});
