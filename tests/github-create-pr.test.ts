import { describe, expect, it } from "vitest";
import { buildCreatePrArgs } from "../src/runtime/github.js";

describe("buildCreatePrArgs", () => {
  it("builds gh pr create argv", () => {
    expect(
      buildCreatePrArgs({
        title: " Fix ",
        body: "b",
        base: "main",
        draft: true,
      }),
    ).toEqual([
      "pr",
      "create",
      "--title",
      "Fix",
      "--body",
      "b",
      "--base",
      "main",
      "--draft",
    ]);
    expect(buildCreatePrArgs({ title: "T" })).toEqual([
      "pr",
      "create",
      "--title",
      "T",
      "--body",
      "",
    ]);
  });

  it("rejects an empty title and option-like base branches", () => {
    expect(() => buildCreatePrArgs({ title: "  " })).toThrow(/title/);
    expect(() => buildCreatePrArgs({ title: "T", base: "--web" })).toThrow(
      /base/,
    );
    expect(() => buildCreatePrArgs({ title: "T", base: "a b" })).toThrow(
      /base/,
    );
  });
});
