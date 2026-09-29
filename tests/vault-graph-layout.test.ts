import { describe, expect, it } from "vitest";
import {
  buildVaultGraphLayout,
  clusterColumns,
  isActiveRun,
  leaseCountdown,
  type VaultGraphInput,
} from "../src/renderer/vaultGraph.js";

function graph(overrides: Partial<VaultGraphInput> = {}): VaultGraphInput {
  return {
    available: true,
    projectRoot: "C:/repo",
    tasks: [],
    runs: [],
    leases: [],
    conflicts: [],
    commits: [],
    ...overrides,
  };
}

const task = {
  id: "t1",
  title: "Ship graph",
  status: "active",
  updatedAt: "2026-01-01T00:00:00.000Z",
  workspaceName: "repo",
};

function run(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    taskId: "t1",
    agentId: "agent-" + id,
    status: "running",
    startedAt: "2026-01-01T00:00:00.000Z",
    heartbeatAt: "2026-01-01T00:00:10.000Z",
    liveInThisHost: false,
    ...extra,
  };
}

function lease(id: string, runId: string, scope: string) {
  return {
    id,
    taskId: "t1",
    runId,
    scope,
    status: "active",
    acquiredAt: "2026-01-01T00:00:00.000Z",
    heartbeatAt: "2026-01-01T00:00:05.000Z",
    expiresAt: "2026-01-01T00:15:00.000Z",
  };
}

/** Distance from a cluster hub, used to assert ring membership. */
function radius(
  node: { x: number; y: number },
  hub: { x: number; y: number },
): number {
  return Math.hypot(node.x - hub.x, node.y - hub.y);
}

describe("vault graph mesh layout", () => {
  it("renders an empty layout without tasks", () => {
    const layout = buildVaultGraphLayout(graph());
    expect(layout.clusters).toEqual([]);
    expect(layout.totals.tasks).toBe(0);
    // A non-zero viewBox keeps the empty SVG stable instead of collapsing.
    expect(layout.width).toBeGreaterThan(0);
    expect(layout.height).toBe(0);
  });

  it("orbits agents on an inner ring and locked scopes on an outer ring", () => {
    const layout = buildVaultGraphLayout(
      graph({
        tasks: [task],
        runs: [run("r1"), run("r2")],
        leases: [lease("l1", "r1", "src/a.ts"), lease("l2", "r2", "src/b.ts")],
      }),
    );
    const hub = layout.clusters[0]!;
    expect(layout.runNodes).toHaveLength(2);
    expect(layout.scopeNodes).toHaveLength(2);

    // Every scope sits strictly further from the hub than every agent, which
    // is what makes the lock direction readable without arrowheads.
    const agentMax = Math.max(
      ...layout.runNodes.map((node) => radius(node, hub)),
    );
    const scopeMin = Math.min(
      ...layout.scopeNodes.map((node) => radius(node, hub)),
    );
    expect(agentMax).toBeLessThan(scopeMin);

    // Each lock edge joins its own agent to its own scope.
    expect(layout.lockEdges).toHaveLength(2);
    for (const edge of layout.lockEdges) {
      const from = layout.runNodes.find((node) => node.id === edge.runId)!;
      const to = layout.scopeNodes.find((node) => node.key === edge.scopeKey)!;
      expect(edge.x1).toBeCloseTo(from.x, 5);
      expect(edge.y1).toBeCloseTo(from.y, 5);
      expect(edge.x2).toBeCloseTo(to.x, 5);
      expect(edge.y2).toBeCloseTo(to.y, 5);
    }
  });

  it("bows every lock edge toward its hub so overlaps stay separable", () => {
    const layout = buildVaultGraphLayout(
      graph({
        tasks: [task],
        runs: [run("r1")],
        leases: [lease("l1", "r1", "src/a.ts")],
      }),
    );
    const hub = layout.clusters[0]!;
    const edge = layout.lockEdges[0]!;
    const midX = (edge.x1 + edge.x2) / 2;
    const midY = (edge.y1 + edge.y2) / 2;
    // The control point must land closer to the hub than the straight midpoint,
    // otherwise the path degenerates into a line.
    expect(radius({ x: edge.cx, y: edge.cy }, hub)).toBeLessThan(
      radius({ x: midX, y: midY }, hub),
    );
  });

  it("collapses a contested scope into one node with multiple holders", () => {
    const layout = buildVaultGraphLayout(
      graph({
        tasks: [task],
        runs: [run("r1"), run("r2")],
        // Both runs hold the same scope: contention must be one pinch point.
        leases: [
          lease("l1", "r1", "src/same.ts"),
          lease("l2", "r2", "src/same.ts"),
        ],
      }),
    );
    expect(layout.scopeNodes).toHaveLength(1);
    expect(layout.scopeNodes[0]?.holders).toBe(2);
    expect(layout.scopeNodes[0]?.contested).toBe(true);
    expect(layout.totals.contestedScopes).toBe(1);
    // One edge per lease, both landing on the single scope node and both
    // flagged so the renderer can colour the contention.
    expect(layout.lockEdges).toHaveLength(2);
    expect(layout.lockEdges.every((edge) => edge.contested)).toBe(true);
  });

  it("keeps scopes held by one agent from stacking on each other", () => {
    const layout = buildVaultGraphLayout(
      graph({
        tasks: [task],
        runs: [run("r1")],
        // All three scopes want the same angle: their holder's angle.
        leases: [
          lease("l1", "r1", "src/a.ts"),
          lease("l2", "r1", "src/b.ts"),
          lease("l3", "r1", "src/c.ts"),
        ],
      }),
    );
    expect(layout.scopeNodes).toHaveLength(3);
    const angles = layout.scopeNodes
      .map((node) => node.angle)
      .sort((a, b) => a - b);
    for (let i = 1; i < angles.length; i += 1)
      expect(angles[i]! - angles[i - 1]!).toBeGreaterThan(0.1);
  });

  it("draws a conflict arc only when both runs have positions", () => {
    const conflict = {
      scope_a: "src/a.ts",
      scope_b: "src/a.ts",
      run_id_a: "r1",
      run_id_b: "r2",
      level: "high" as const,
      lease_id_a: "l1",
      lease_id_b: "l2",
    };
    const drawn = buildVaultGraphLayout(
      graph({
        tasks: [task],
        runs: [run("r1"), run("r2")],
        conflicts: [conflict],
      }),
    );
    expect(drawn.conflictEdges).toHaveLength(1);
    expect(drawn.totals.conflicts).toBe(1);
    // The arc bows away from the hub so it cannot hide under a lock edge.
    const hub = drawn.clusters[0]!;
    const edge = drawn.conflictEdges[0]!;
    const midX = (edge.x1 + edge.x2) / 2;
    const midY = (edge.y1 + edge.y2) / 2;
    expect(radius({ x: edge.cx, y: edge.cy }, hub)).toBeGreaterThan(
      radius({ x: midX, y: midY }, hub),
    );

    // r2 is absent, so the arc has no endpoint and must be dropped rather
    // than drawn at a bogus coordinate.
    const skipped = buildVaultGraphLayout(
      graph({ tasks: [task], runs: [run("r1")], conflicts: [conflict] }),
    );
    expect(skipped.conflictEdges).toEqual([]);
  });

  it("counts locks and results per agent and marks live sessions", () => {
    const layout = buildVaultGraphLayout(
      graph({
        tasks: [task],
        runs: [run("r1", { liveInThisHost: true }), run("r2")],
        leases: [lease("l1", "r1", "src/a.ts"), lease("l2", "r1", "src/b.ts")],
        commits: [
          {
            id: "c1",
            taskId: "t1",
            runId: "r1",
            agentId: "agent-r1",
            summary: "did work",
            status: "accepted",
            createdAt: "2026-01-01T00:05:00.000Z",
          },
        ],
      }),
    );
    const first = layout.runNodes.find((node) => node.id === "r1");
    expect(first?.locks).toBe(2);
    expect(first?.commits).toBe(1);
    expect(first?.live).toBe(true);
    expect(first?.active).toBe(true);
    expect(layout.totals.liveRuns).toBe(1);
    expect(layout.totals.readables).toBe(1);
    // The hub carries the same rollup so a collapsed cluster stays informative.
    expect(layout.clusters[0]?.runCount).toBe(2);
    expect(layout.clusters[0]?.liveRunCount).toBe(1);
    expect(layout.clusters[0]?.lockCount).toBe(2);
    expect(layout.clusters[0]?.commitCount).toBe(1);
  });

  it("lays clusters out in a deterministic grid with active agents first", () => {
    const layout = buildVaultGraphLayout(
      graph({
        tasks: [task, { ...task, id: "t2", title: "Second" }],
        runs: [
          run("ended", {
            endedAt: "2026-01-01T00:02:00.000Z",
            status: "finished",
          }),
          run("active"),
        ],
      }),
    );
    expect(layout.clusters.map((item) => item.taskId)).toEqual(["t1", "t2"]);
    // Two tasks share a row, so the second hub sits to the right at the same y.
    expect(layout.clusters[1]!.x).toBeGreaterThan(layout.clusters[0]!.x);
    expect(layout.clusters[1]!.y).toBe(layout.clusters[0]!.y);

    // The running agent takes the first slot on the ring (straight up).
    const ordered = layout.runNodes
      .filter((node) => node.taskId === "t1")
      .sort((a, b) => a.angle - b.angle);
    expect(ordered.map((node) => node.id)).toEqual(["active", "ended"]);
    expect(ordered[0]!.angle).toBeCloseTo(-Math.PI / 2, 5);
    expect(ordered[0]!.active).toBe(true);
    expect(ordered[1]!.active).toBe(false);
  });

  it("keeps the layout stable across repeated builds", () => {
    const input = graph({
      tasks: [task],
      runs: [run("r1"), run("r2")],
      leases: [lease("l1", "r1", "src/a.ts")],
    });
    // No simulation and no random seed: polling must not reshuffle the mesh.
    expect(buildVaultGraphLayout(input)).toEqual(buildVaultGraphLayout(input));
  });

  it("chooses column counts that keep few tasks wide and many compact", () => {
    expect(clusterColumns(0)).toBe(1);
    expect(clusterColumns(1)).toBe(1);
    expect(clusterColumns(4)).toBe(2);
    expect(clusterColumns(9)).toBe(3);
  });

  it("newest readable result comes first", () => {
    const base = {
      taskId: "t1",
      runId: "r1",
      agentId: "agent-r1",
      status: "accepted",
    };
    const layout = buildVaultGraphLayout(
      graph({
        tasks: [task],
        commits: [
          {
            ...base,
            id: "old",
            summary: "older",
            createdAt: "2026-01-01T00:01:00.000Z",
          },
          {
            ...base,
            id: "new",
            summary: "newer",
            createdAt: "2026-01-01T00:09:00.000Z",
          },
        ],
      }),
    );
    expect(layout.readables.map((entry) => entry.id)).toEqual(["new", "old"]);
  });

  it("propagates an unavailable vault with its reason", () => {
    const layout = buildVaultGraphLayout(
      graph({ available: false, reason: "bundle missing" }),
    );
    expect(layout.available).toBe(false);
    expect(layout.reason).toBe("bundle missing");
  });

  it("classifies run activity from vault status", () => {
    expect(isActiveRun(run("a") as never)).toBe(true);
    expect(isActiveRun(run("b", { status: "finished" }) as never)).toBe(false);
    expect(isActiveRun(run("c", { status: "lost" }) as never)).toBe(false);
    expect(
      isActiveRun(run("d", { endedAt: "2026-01-01T00:02:00.000Z" }) as never),
    ).toBe(false);
  });

  it("formats the remaining lease time", () => {
    const now = Date.parse("2026-01-01T00:00:00.000Z");
    expect(leaseCountdown("2026-01-01T00:00:30.000Z", now)).toBe("30s");
    expect(leaseCountdown("2026-01-01T00:05:00.000Z", now)).toBe("5m");
    expect(leaseCountdown("2026-01-01T01:30:00.000Z", now)).toBe("1h30m");
    // An already-passed lease must read as expired, not as negative time.
    expect(leaseCountdown("2025-12-31T23:59:00.000Z", now)).toBe("expired");
    expect(leaseCountdown("not-a-date", now)).toBe("");
  });
});
