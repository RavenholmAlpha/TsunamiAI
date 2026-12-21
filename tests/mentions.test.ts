import { describe, expect, it } from "vitest";
import {
  applyMention,
  librarySearch,
  mergeMentions,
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

  it("searches the library for the words behind a namespace", () => {
    expect(librarySearch("bessel")).toEqual({
      words: "bessel",
      kinds: ["doc", "card", "block"],
    });
    expect(librarySearch("doc:Bessel")).toEqual({
      words: "Bessel",
      kinds: ["doc"],
    });
    expect(librarySearch("block:")).toEqual({ words: "", kinds: ["block"] });
    expect(librarySearch("run:2026")).toEqual({ words: "2026", kinds: [] });
    expect(librarySearch("src/a:b")).toEqual({
      words: "src/a:b",
      kinds: ["doc", "card", "block"],
    });
  });

  it("gives every kind of match its share of the menu", () => {
    const list = (name: string, count: number) =>
      Array.from({ length: count }, (_, index) => ({
        target: `${name}${index + 1}`,
      }));
    const targets = (groups: Array<ReturnType<typeof list>>, limit: number) =>
      mergeMentions(groups, limit).map((mention) => mention.target);
    expect(targets([list("f", 9), list("d", 9), list("c", 1)], 6)).toEqual([
      "f1",
      "f2",
      "f3",
      "d1",
      "d2",
      "c1",
    ]);
    expect(targets([[], list("d", 3), []], 6)).toEqual(["d1", "d2", "d3"]);
    expect(targets([], 6)).toEqual([]);
  });

  it("replaces the token and places the caret after it", () => {
    const mention = { start: 4, query: "ap" };
    expect(applyMention("see @ap now", mention, "src/App.tsx")).toEqual({
      text: "see @src/App.tsx  now",
      caret: 17,
    });
  });
});
