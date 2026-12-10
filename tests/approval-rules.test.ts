import { describe, expect, it } from "vitest";
import { approvalRuleKey } from "../src/runtime/host.js";

describe("session approval rules", () => {
  it("matches identical payloads without leaking arguments in audit keys", () => {
    const args = { path: "a.ts", content: "private content" };
    const key = approvalRuleKey("write", args, "write risk");
    expect(key).toMatch(/^write:[a-f0-9]{64}$/);
    expect(key).toBe(approvalRuleKey("write", { ...args }, "write risk"));
    expect(key).not.toContain("private content");
    expect(key).not.toBe(
      approvalRuleKey("write", { ...args, path: "b.ts" }, "write risk"),
    );
    expect(key).not.toBe(
      approvalRuleKey("write", { ...args, content: "changed" }, "write risk"),
    );
    expect(key).not.toBe(approvalRuleKey("write", args, "different risk"));
    expect(approvalRuleKey("mcp_fs_write", { path: "a" })).not.toBe(
      approvalRuleKey("mcp_fs_write", { path: "b" }),
    );
  });

  it("does not authorize other subcommands, interpreter code, or directories", () => {
    for (const [approved, other] of [
      ["npm test", "npm publish"],
      ["git status", "git reset --hard"],
      ['python -c "print(1)"', 'python -c "print(2)"'],
      ['node -e "console.log(1)"', 'node -e "console.log(2)"'],
    ]) {
      expect(approvalRuleKey("powershell", { command: approved })).not.toBe(
        approvalRuleKey("powershell", { command: other }),
      );
    }
    expect(approvalRuleKey("bash", { command: "npm test", cwd: "a" })).not.toBe(
      approvalRuleKey("bash", { command: "npm test", cwd: "b" }),
    );
    expect(approvalRuleKey("powershell", { command: "npm test" })).toBe(
      approvalRuleKey("powershell", { command: "npm test" }),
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
