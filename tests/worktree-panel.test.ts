import { describe, expect, it } from "vitest";
import {
  isValidBranchName,
  worktreePathFor,
} from "../src/renderer/WorktreePanel.js";

describe("worktree panel helpers", () => {
  it("accepts ordinary branch names and rejects unsafe ones", () => {
    for (const ok of ["feature/login", "fix-1", "v2.0"])
      expect(isValidBranchName(ok), ok).toBe(true);
    for (const bad of ["", "-x", "a..b", "a/", "x.lock", "a b", "../up"])
      expect(isValidBranchName(bad), bad).toBe(false);
  });

  it("places worktrees beside the project root", () => {
    expect(worktreePathFor("D:\\code\\app\\", "feature/login")).toBe(
      "D:\\code\\app-worktrees\\feature-login",
    );
    expect(worktreePathFor("/home/u/app", "fix")).toBe(
      "/home/u/app-worktrees/fix",
    );
  });
});
