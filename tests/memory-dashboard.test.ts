import { describe, expect, it } from "vitest";
import {
  buildMiniTree,
  cappedCount,
  deskTone,
  flattenLocks,
  parseDashCard,
  rankDesks,
  summarizeBoard,
} from "../src/renderer/memoryDashboardModel.js";
import type { Workstation } from "../src/runtime/workstations.js";

function desk(id: string, extra: Partial<Workstation> = {}): Workstation {
  return {
    sessionId: id,
    title: id,
    projectId: "p",
    projectName: "p",
    projectRoot: "/p",
    status: "idle",
    mode: "auto",
    isChild: false,
    live: false,
    locks: [],
    results: 0,
    updatedAt: "2026-09-30T00:00:00.000Z",
    ...extra,
  };
}

const lock = (scope: string, expiresAt: string, contested = false) => ({
  scope,
  runId: "r",
  heartbeatAt: expiresAt,
  expiresAt,
  contested,
});

describe("memory dashboard helpers", () => {
  it("maps desk state to one tone", () => {
    expect(deskTone({ live: true, status: "idle" })).toBe("running");
    expect(deskTone({ live: false, status: "running" })).toBe("running");
    expect(deskTone({ live: false, status: "waiting" })).toBe("waiting");
    expect(deskTone({ live: false, status: "failed" })).toBe("failed");
    expect(deskTone({ live: false, status: "idle" })).toBe("idle");
  });

  it("summarizes desks, running work and locks", () => {
    expect(
      summarizeBoard([
        desk("a", { live: true, locks: [lock("x", "2026-01-01", true)] }),
        desk("b", { locks: [lock("y", "2026-01-01")] }),
        desk("c"),
      ]),
    ).toEqual({ desks: 3, running: 1, locks: 2, contested: 1 });
  });

  it("ranks running desks first and newest first within a tone", () => {
    const ranked = rankDesks([
      desk("old-idle", { updatedAt: "2026-09-01T00:00:00Z" }),
      desk("new-idle", { updatedAt: "2026-09-29T00:00:00Z" }),
      desk("waiting", { status: "waiting" }),
      desk("running", { live: true }),
    ]);
    expect(ranked.map((item) => item.sessionId)).toEqual([
      "running",
      "waiting",
      "new-idle",
      "old-idle",
    ]);
  });

  it("puts contested locks first, then the soonest expiry", () => {
    const rows = flattenLocks([
      desk("a", {
        locks: [
          lock("late", "2026-09-30T02:00:00Z"),
          lock("soon", "2026-09-30T01:00:00Z"),
        ],
      }),
      desk("b", { locks: [lock("fight", "2026-09-30T03:00:00Z", true)] }),
    ]);
    expect(rows.map((row) => row.scope)).toEqual(["fight", "soon", "late"]);
    expect(rows[0]?.deskTitle).toBe("b");
  });

  it("cuts the tree to two levels and counts what it hides", () => {
    const tree = buildMiniTree([
      desk("root"),
      desk("child", { parentSessionId: "root" }),
      desk("grand", { parentSessionId: "child" }),
      desk("great", { parentSessionId: "grand" }),
      desk("orphan", { parentSessionId: "missing" }),
    ]);
    expect(tree.roots.map((node) => node.sessionId).sort()).toEqual([
      "orphan",
      "root",
    ]);
    const root = tree.roots.find((node) => node.sessionId === "root");
    expect(root?.children.map((node) => node.sessionId)).toEqual(["child"]);
    expect(root?.children[0]?.hidden).toBe(2);
    expect(root?.children[0]?.children).toEqual([]);
  });

  it("limits width at each level", () => {
    const kids = Array.from({ length: 6 }, (_, index) =>
      desk("k" + index, { parentSessionId: "root" }),
    );
    const tree = buildMiniTree([desk("root"), ...kids], 2, 4);
    expect(tree.roots[0]?.children).toHaveLength(4);
    expect(tree.roots[0]?.hidden).toBe(2);
    const wide = buildMiniTree(
      Array.from({ length: 7 }, (_, index) => desk("r" + index)),
      2,
      4,
    );
    expect(wide.roots).toHaveLength(4);
    expect(wide.hiddenRoots).toBe(3);
  });

  it("survives a parent cycle", () => {
    const tree = buildMiniTree([
      desk("a", { parentSessionId: "b" }),
      desk("b", { parentSessionId: "a" }),
    ]);
    expect(tree.roots).toEqual([]);
  });

  it("parses the persisted card key and caps counts", () => {
    expect(parseDashCard("graph")).toBe("graph");
    expect(parseDashCard("nope")).toBeUndefined();
    expect(parseDashCard(3)).toBeUndefined();
    expect(cappedCount(50, 50)).toBe("50+");
    expect(cappedCount(3, 50)).toBe("3");
  });
});
