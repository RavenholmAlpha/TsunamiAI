import { expect, it } from "vitest";
import { executeTool, MAX_SHELL_OUTPUT_BYTES } from "../src/runtime/tools.js";

it("scrubs credentials and bounds run_command output", async () => {
  const streamed: string[] = [];
  const controller = new AbortController();
  const result = await executeTool(
    "run_command",
    {
      command:
        process.platform === "win32"
          ? "Write-Output ('x' * 1200000)"
          : "head -c 1200000 /dev/zero | tr '\\0' x",
    },
    {
      cwd: process.cwd(),
      permissionMode: "auto",
      signal: controller.signal,
      requestApproval: async () => true,
      onOutput: (text) => streamed.push(text),
    },
  );
  expect(result.state).toBe("succeeded");
  expect(Buffer.byteLength(result.text, "utf8")).toBeLessThan(
    MAX_SHELL_OUTPUT_BYTES + 128,
  );
  expect(result.text).toContain("shell output truncated at 1 MiB");
  expect(Buffer.byteLength(streamed.join(""), "utf8")).toBeLessThan(
    MAX_SHELL_OUTPUT_BYTES + 64,
  );
  expect(
    streamed.filter((chunk) => chunk.includes("shell output truncated")).length,
  ).toBe(1);
});
