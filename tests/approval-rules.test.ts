import { describe, expect, it } from "vitest";
import { approvalRuleKey } from "../src/runtime/host.js";

describe("session approval rules", () => {
  it("keys non-shell tools by tool name", () => {
    expect(approvalRuleKey("write", { path: "a.ts" })).toBe("write");
    expect(approvalRuleKey("mcp_fs_write", {})).toBe("mcp_fs_write");
  });

  it("keys simple shell commands by program name only", () => {
    expect(approvalRuleKey("bash", { command: "npm test -- --run" })).toBe(
      "bash:npm",
    );
    expect(approvalRuleKey("powershell", { command: "  NPM run lint" })).toBe(
      "powershell:npm",
    );
  });

  it("never remembers chained, substituted, redirected or multi-line commands", () => {
    for (const command of [
      "npm test; rm -rf x",
      "npm test && del y",
      "npm test | tee out",
      "echo $(whoami)",
      "echo `id`",
      "npm test > out.txt",
      "npm test\nrm -rf x",
      "",
    ])
      expect(approvalRuleKey("bash", { command })).toBeUndefined();
    expect(approvalRuleKey("bash", {})).toBeUndefined();
  });

  it("never remembers requests that leave the project root", () => {
    expect(
      approvalRuleKey("write", {}, "The target is outside the project root."),
    ).toBeUndefined();
    expect(approvalRuleKey(undefined, {})).toBeUndefined();
  });
});
