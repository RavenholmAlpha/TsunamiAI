import { describe, expect, it } from "vitest";
import {
  buildFileTree,
  languageForPath,
} from "../src/renderer/FileExplorer.js";

describe("file explorer", () => {
  it("builds a folders-first sorted tree", () => {
    const tree = buildFileTree([
      "src/b.ts",
      "README.md",
      "src/a.ts",
      "src/ui/x.tsx",
    ]);
    expect(tree.map((n) => n.name)).toEqual(["src", "README.md"]);
    const src = tree[0];
    expect(src?.children?.map((n) => n.name)).toEqual(["ui", "a.ts", "b.ts"]);
    expect(src?.children?.[0]?.children?.[0]?.path).toBe("src/ui/x.tsx");
  });

  it("maps extensions to highlight languages", () => {
    expect(languageForPath("a/b.tsx")).toBe("typescript");
    expect(languageForPath("Makefile")).toBe("");
  });
});
