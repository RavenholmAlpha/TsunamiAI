import { describe, expect, it } from "vitest";
import { buildProjectTree } from "../src/renderer/FileExplorer.js";

describe("project tree metadata", () => {
  it("keeps directories first and preserves Git status on leaves", () => {
    const tree = buildProjectTree([
      { path: "README.md", kind: "file", size: 12 },
      { path: "src/a.ts", kind: "file", size: 24, gitStatus: "modified" },
      { path: "src", kind: "directory" },
    ]);
    expect(tree.map((node) => node.name)).toEqual(["src", "README.md"]);
    expect(tree[0]?.children?.[0]).toMatchObject({
      path: "src/a.ts",
      size: 24,
      gitStatus: "modified",
    });
  });
});
