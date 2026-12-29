import { describe, expect, it } from "vitest";
import { paletteItems } from "../src/renderer/CommandPalette.js";

const sessions = [
  { id: "s1", title: "Fix login bug", projectId: "p" },
  { id: "s2", title: "Refactor host", projectId: "p" },
];

describe("command palette", () => {
  it("lists new session, commands and sessions with no query", () => {
    const items = paletteItems("", sessions, "en-US", 50);
    expect(items[0]?.kind).toBe("new-session");
    expect(items.some((item) => item.kind === "command")).toBe(true);
    expect(items.filter((item) => item.kind === "session")).toHaveLength(2);
  });

  it("filters sessions by title and commands by name", () => {
    const items = paletteItems("login", sessions, "en-US");
    expect(items.filter((item) => item.kind === "session")).toEqual([
      expect.objectContaining({ id: "session:s1" }),
    ]);
    const plan = paletteItems("plan", sessions, "en-US");
    expect(plan.some((item) => item.id === "command:plan")).toBe(true);
  });

  it("matches Chinese command queries and returns all commands without a 12-item cap", () => {
    const all = paletteItems("", sessions, "zh-CN");
    expect(
      all.filter((item) => item.kind === "command").length,
    ).toBeGreaterThan(12);
    const zhLit = paletteItems("文献", sessions, "zh-CN");
    expect(
      zhLit.some(
        (item) =>
          item.id === "command:literature" || item.id === "command:ingest",
      ),
    ).toBe(true);
    const zhSolve = paletteItems("解题", sessions, "zh-CN");
    expect(zhSolve.some((item) => item.id === "command:solve")).toBe(true);
  });
});
