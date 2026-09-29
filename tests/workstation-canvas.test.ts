import { describe, expect, it } from "vitest";
import {
  applyCardOffsets,
  buildWorkstationCanvas,
  DESK_HEIGHT,
  DESK_WIDTH,
  deskHeight,
  fitView,
  focusCardView,
  lockCountdown,
  MAX_SCALE,
  MAX_VISIBLE_LOCKS,
  MIN_SCALE,
  relativeAge,
  visibleLockCount,
  zoomAt,
} from "../src/renderer/workstationCanvas.js";
import type { Workstation } from "../src/runtime/workstations.js";

function desk(overrides: Partial<Workstation> = {}): Workstation {
  return {
    sessionId: "s_1",
    title: "Desk",
    projectId: "p_root",
    projectName: "App",
    projectRoot: "C:/proj/app",
    status: "idle",
    mode: "execute",
    isChild: false,
    live: false,
    locks: [],
    results: 0,
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function locks(count: number): Workstation["locks"] {
  return Array.from({ length: count }, (_, index) => ({
    scope: "src/file-" + index + ".ts",
    runId: "r",
    heartbeatAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2026-01-01T00:15:00.000Z",
    contested: false,
  }));
}

const card = (canvas: ReturnType<typeof buildWorkstationCanvas>, id: string) =>
  canvas.cards.find((entry) => entry.desk.sessionId === id)!;

describe("workstation canvas", () => {
  it("returns an empty canvas without desks", () => {
    const canvas = buildWorkstationCanvas([]);
    expect(canvas.cards).toEqual([]);
    expect(canvas.links).toEqual([]);
    expect(canvas.width).toBeGreaterThan(0);
    expect(canvas.height).toBeGreaterThan(0);
  });

  it("places top-level sessions side by side on the first row", () => {
    const canvas = buildWorkstationCanvas([
      desk({ sessionId: "a" }),
      desk({ sessionId: "b" }),
    ]);
    const a = card(canvas, "a");
    const b = card(canvas, "b");
    expect(a.depth).toBe(0);
    expect(b.depth).toBe(0);
    expect(a.y).toBe(b.y);
    expect(b.x).toBeGreaterThanOrEqual(a.x + DESK_WIDTH);
    expect(a.width).toBe(DESK_WIDTH);
    expect(a.height).toBe(DESK_HEIGHT);
  });

  it("nests sub-agents by depth and links each to its own parent", () => {
    const canvas = buildWorkstationCanvas([
      desk({ sessionId: "root" }),
      desk({ sessionId: "kid", isChild: true, parentSessionId: "root" }),
      desk({ sessionId: "grand", isChild: true, parentSessionId: "kid" }),
    ]);
    const root = card(canvas, "root");
    const kid = card(canvas, "kid");
    const grand = card(canvas, "grand");
    expect([root.depth, kid.depth, grand.depth]).toEqual([0, 1, 2]);
    expect(kid.y).toBeGreaterThan(root.y + root.height);
    expect(grand.y).toBeGreaterThan(kid.y + kid.height);
    expect(root.children).toBe(1);
    const pairs = canvas.links
      .map((link) => link.parentSessionId + ">" + link.childSessionId)
      .sort();
    expect(pairs).toEqual(["kid>grand", "root>kid"]);
    const rootLink = canvas.links.find(
      (link) => link.parentSessionId === "root",
    )!;
    // Connector leaves the parent's bottom centre.
    expect(
      rootLink.path.startsWith(
        "M " + (root.x + root.width / 2) + " " + (root.y + root.height),
      ),
    ).toBe(true);
  });

  it("centres a parent over its children without overlapping siblings", () => {
    const kids = ["k1", "k2", "k3"].map((id) =>
      desk({ sessionId: id, isChild: true, parentSessionId: "parent" }),
    );
    const canvas = buildWorkstationCanvas([
      desk({ sessionId: "parent" }),
      ...kids,
    ]);
    const placed = kids.map((kid) => card(canvas, kid.sessionId));
    for (let i = 1; i < placed.length; i += 1)
      expect(placed[i]!.x).toBeGreaterThanOrEqual(
        placed[i - 1]!.x + DESK_WIDTH,
      );
    const parent = card(canvas, "parent");
    const mid = (placed[0]!.x + placed[2]!.x + DESK_WIDTH) / 2;
    expect(parent.x + DESK_WIDTH / 2).toBeCloseTo(mid);
  });

  it("promotes a desk with a missing or cyclic parent to a root", () => {
    const canvas = buildWorkstationCanvas([
      desk({ sessionId: "orphan", isChild: true, parentSessionId: "gone" }),
      desk({ sessionId: "x", parentSessionId: "y" }),
      desk({ sessionId: "y", parentSessionId: "x" }),
    ]);
    expect(canvas.cards).toHaveLength(3);
    expect(card(canvas, "orphan").depth).toBe(0);
    expect(canvas.links.some((l) => l.parentSessionId === "gone")).toBe(false);
  });

  it("grows a card with its lock list and caps the visible rows", () => {
    expect(deskHeight(0)).toBe(DESK_HEIGHT);
    expect(deskHeight(6)).toBeGreaterThan(DESK_HEIGHT);
    expect(visibleLockCount(20)).toBe(MAX_VISIBLE_LOCKS);
    const canvas = buildWorkstationCanvas([
      desk({ sessionId: "busy", locks: locks(6) }),
    ]);
    expect(card(canvas, "busy").height).toBe(deskHeight(6));
  });

  it("moves dragged cards and re-routes their connectors", () => {
    const base = buildWorkstationCanvas([
      desk({ sessionId: "p" }),
      desk({ sessionId: "c", isChild: true, parentSessionId: "p" }),
    ]);
    const moved = applyCardOffsets(base, { c: { dx: 400, dy: 50 } });
    const before = card(base, "c");
    const after = card(moved, "c");
    expect(after.x).toBe(before.x + 400);
    expect(after.y).toBe(before.y + 50);
    expect(moved.links[0]!.path).not.toBe(base.links[0]!.path);
    expect(
      moved.links[0]!.path.endsWith(after.x + after.width / 2 + " " + after.y),
    ).toBe(true);
    expect(moved.width).toBeGreaterThanOrEqual(after.x + after.width);
  });

  it("zooms around the pointer and clamps the scale", () => {
    const view = zoomAt({ x: 0, y: 0, scale: 1 }, 2, 100, 50);
    expect(view.scale).toBe(2);
    // The stage point under the pointer stays under the pointer.
    expect((100 - view.x) / view.scale).toBeCloseTo(100);
    expect((50 - view.y) / view.scale).toBeCloseTo(50);
    expect(zoomAt({ x: 0, y: 0, scale: 1 }, 100, 0, 0).scale).toBe(MAX_SCALE);
    expect(zoomAt({ x: 0, y: 0, scale: 1 }, 0.001, 0, 0).scale).toBe(MIN_SCALE);
  });

  it("fits a large canvas into the viewport without enlarging a small one", () => {
    const large = fitView({ width: 2000, height: 1000 }, 1000, 800);
    expect(large.scale).toBeCloseTo(0.5);
    expect(fitView({ width: 300, height: 200 }, 1000, 800).scale).toBe(1);
  });

  it("centres a selected desk at a readable scale after fitting a small viewport", () => {
    const card = { x: 600, y: 320, width: 248, height: 168 };
    const view = focusCardView(card, { x: 0, y: 0, scale: 0.38 }, 390, 760);
    expect(view.scale).toBe(1);
    expect((card.x + card.width / 2) * view.scale + view.x).toBe(195);
    expect((card.y + card.height / 2) * view.scale + view.y).toBe(380);
  });

  it("is deterministic for the same desks", () => {
    const desks = [
      desk({ sessionId: "parent" }),
      desk({ sessionId: "child", isChild: true, parentSessionId: "parent" }),
    ];
    expect(buildWorkstationCanvas(desks)).toEqual(
      buildWorkstationCanvas(desks),
    );
  });

  it("formats heartbeat age and lock countdown", () => {
    const now = Date.parse("2026-01-01T01:00:00.000Z");
    expect(relativeAge("2026-01-01T00:59:30.000Z", now)).toBe("30s");
    expect(relativeAge("2026-01-01T00:55:00.000Z", now)).toBe("5m");
    expect(relativeAge("2026-01-01T00:00:00.000Z", now)).toBe("1h0m");
    expect(relativeAge(undefined, now)).toBe("");
    expect(lockCountdown("2026-01-01T01:00:45.000Z", now)).toBe("45s");
    expect(lockCountdown("2026-01-01T00:59:00.000Z", now)).toBe("expired");
  });
});
