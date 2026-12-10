import { describe, expect, it } from "vitest";
import { branchParam } from "../src/runtime/host.js";

describe("branchParam", () => {
  it("accepts ordinary branch names", () => {
    for (const branch of ["main", "feature/x-1", "release-2.0", "fix_bug"])
      expect(branchParam({ branch })).toBe(branch);
  });

  it("rejects names git would read as options or refuse as refs", () => {
    for (const branch of [
      "-f",
      "--orphan",
      "a..b",
      "x.lock",
      "trail/",
      "dot.",
      "a@{1}",
      "has space",
      "a~1",
      "a^",
      "a:b",
      "a?",
      "a*",
      "a[",
      "a\\b",
      "a\x01",
    ])
      expect(() => branchParam({ branch })).toThrow(/Invalid branch name/);
    expect(() => branchParam({})).toThrow(/Missing parameter: branch/);
  });
});
