import { describe, expect, it } from "vitest";
import {
  applyMention,
  parseMentionQuery,
  rankFiles,
} from "../src/renderer/mentions.js";

describe("@file mentions", () => {
  it("finds the token at the caret only after whitespace or start", () => {
    expect(parseMentionQuery("see @src/ap", 11)).toEqual({
      start: 4,
      query: "src/ap",
    });
    expect(parseMentionQuery("@", 1)).toEqual({ start: 0, query: "" });
    expect(parseMentionQuery("mail a@b", 8)).toBeUndefined();
    expect(parseMentionQuery("@done here", 10)).toBeUndefined();
  });

  it("ranks basename matches ahead of path and fuzzy matches", () => {
    const files = [
      "src/renderer/App.tsx",
      "docs/apple.md",
      "src/runtime/host.ts",
      "apps/main.ts",
    ];
    // Basename-prefix matches (shorter path first), then path substring.
    expect(rankFiles(files, "app")).toEqual([
      "docs/apple.md",
      "src/renderer/App.tsx",
      "apps/main.ts",
    ]);
    expect(rankFiles(files, "rhst")).toEqual(["src/runtime/host.ts"]);
    expect(rankFiles(files, "zzz")).toEqual([]);
  });

  it("replaces the token and places the caret after it", () => {
    const mention = { start: 4, query: "ap" };
    expect(applyMention("see @ap now", mention, "src/App.tsx")).toEqual({
      text: "see @src/App.tsx  now",
      caret: 17,
    });
  });
});
