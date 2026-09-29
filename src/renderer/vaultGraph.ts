import type {
  VaultConflictRow,
  VaultGraphCommit,
  VaultGraphLease,
  VaultGraphRun,
  VaultGraphTask,
} from "../runtime/vault-adapter.js";

/**
 * Geometry for the VAULT collaboration mesh.
 *
 * Kept free of React and DOM so the layout can be unit tested: vitest runs in
 * a node environment, so anything renderable stays out of this module.
 *
 * Each task becomes a cluster. Inside a cluster the task hub sits at the
 * centre, the agent runs orbit it on an inner ring, and the scopes they lock
 * sit on an outer ring positioned next to their holders. Locks are edges that
 * bow toward the hub, which is what gives the web its shape, and a scope held
 * by two runs is a single node with two incoming edges, so contention reads as
 * a visible pinch point rather than a duplicated row.
 *
 * Angles come from sorted order, never from a random seed or a simulation, so
 * the mesh does not reshuffle on every poll.
 */
export interface VaultGraphInput {
  available: boolean;
  reason?: string;
  projectRoot: string;
  tasks: VaultGraphTask[];
  runs: VaultGraphRun[];
  leases: VaultGraphLease[];
  conflicts: VaultConflictRow[];
  commits: VaultGraphCommit[];
}

/** One task, drawn as a hub with its own orbit of agents and scopes. */
export interface VaultCluster {
  taskId: string;
  title: string;
  status: string;
  goal?: string;
  workspaceName: string;
  branch?: string;
  updatedAt: string;
  /** Hub centre. */
  x: number;
  y: number;
  /** Radius of the hub node itself. */
  r: number;
  /** Radius that encloses the whole cluster, used for the halo. */
  extent: number;
  runCount: number;
  liveRunCount: number;
  lockCount: number;
  commitCount: number;
}

export interface VaultRunNode {
  id: string;
  taskId: string;
  agentId: string;
  sessionId?: string;
  status: string;
  /** This host still holds a live session context for the run. */
  live: boolean;
  /** Vault has not ended the run. */
  active: boolean;
  /** Locks currently held by this run. */
  locks: number;
  /** Results this run has published for others to read. */
  commits: number;
  startedAt: string;
  heartbeatAt?: string;
  x: number;
  y: number;
  r: number;
  /** Angle on the inner ring, in radians. */
  angle: number;
}

export interface VaultScopeNode {
  key: string;
  taskId: string;
  scope: string;
  /** Runs holding an active lease on this scope. */
  holders: number;
  /** Earliest expiry among holders, so the soonest release is visible. */
  expiresAt: string;
  contested: boolean;
  x: number;
  y: number;
  r: number;
  angle: number;
}

export interface VaultLockEdge {
  leaseId: string;
  runId: string;
  taskId: string;
  scopeKey: string;
  scope: string;
  expiresAt: string;
  contested: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Quadratic control point, pulled toward the hub. */
  cx: number;
  cy: number;
}

export interface VaultConflictEdge {
  runA: string;
  runB: string;
  taskId: string;
  level: "high" | "medium";
  scopeA: string;
  scopeB: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Control point bowed away from the hub. */
  cx: number;
  cy: number;
}

export interface VaultReadable {
  id: string;
  taskId: string;
  runId: string;
  agentId: string;
  summary: string;
  status: string;
  createdAt: string;
}

export interface VaultGraphLayout {
  available: boolean;
  reason?: string;
  projectRoot: string;
  width: number;
  height: number;
  clusters: VaultCluster[];
  runNodes: VaultRunNode[];
  scopeNodes: VaultScopeNode[];
  lockEdges: VaultLockEdge[];
  conflictEdges: VaultConflictEdge[];
  readables: VaultReadable[];
  totals: {
    tasks: number;
    runs: number;
    liveRuns: number;
    locks: number;
    contestedScopes: number;
    conflicts: number;
    readables: number;
  };
}

const CELL = 360;
const HUB_R = 26;
const RUN_RING = 96;
const SCOPE_RING = 152;
const RUN_R = 19;
const SCOPE_R = 13;
/** Keeps neighbours on a ring from overlapping. */
const MIN_GAP = 0.42;

/** Columns chosen so a few tasks stay wide and many tasks stay compact. */
export function clusterColumns(taskCount: number): number {
  if (taskCount <= 1) return 1;
  if (taskCount <= 4) return 2;
  return 3;
}

/** A run is active when Vault has not ended it. */
export function isActiveRun(run: VaultGraphRun): boolean {
  return !run.endedAt && run.status !== "finished" && run.status !== "lost";
}

/**
 * Spread angles so no two neighbours sit closer than MIN_GAP.
 *
 * Scope angles are derived from their holders, so several scopes locked by the
 * same agent would otherwise land on identical coordinates. Relaxing in sorted
 * order keeps the result deterministic.
 */
function spreadAngles(desired: number[]): number[] {
  if (desired.length <= 1) return [...desired];
  const order = desired
    .map((angle, index) => ({ angle, index }))
    .sort((a, b) => a.angle - b.angle);
  const spread = [...desired];
  for (let pass = 0; pass < 4; pass += 1) {
    for (let i = 1; i < order.length; i += 1) {
      const prev = order[i - 1]!;
      const current = order[i]!;
      const gap = spread[current.index]! - spread[prev.index]!;
      if (gap < MIN_GAP) spread[current.index] = spread[prev.index]! + MIN_GAP;
    }
  }
  return spread;
}

export function buildVaultGraphLayout(
  input: VaultGraphInput,
): VaultGraphLayout {
  const clusters: VaultCluster[] = [];
  const runNodes: VaultRunNode[] = [];
  const scopeNodes: VaultScopeNode[] = [];
  const lockEdges: VaultLockEdge[] = [];
  const conflictEdges: VaultConflictEdge[] = [];
  const readables: VaultReadable[] = [...input.commits]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((commit) => ({
      id: commit.id,
      taskId: commit.taskId,
      runId: commit.runId,
      agentId: commit.agentId,
      summary: commit.summary,
      status: commit.status,
      createdAt: commit.createdAt,
    }));

  const columns = clusterColumns(input.tasks.length);
  const hubs = new Map<string, { x: number; y: number }>();
  const runPoints = new Map<string, { x: number; y: number; angle: number }>();

  input.tasks.forEach((task, taskIndex) => {
    const column = taskIndex % columns;
    const row = Math.floor(taskIndex / columns);
    const cx = column * CELL + CELL / 2;
    const cy = row * CELL + CELL / 2;
    hubs.set(task.id, { x: cx, y: cy });

    const taskRuns = input.runs
      .filter((run) => run.taskId === task.id)
      .sort((a, b) => {
        const activeDelta = Number(isActiveRun(b)) - Number(isActiveRun(a));
        return activeDelta !== 0
          ? activeDelta
          : a.startedAt.localeCompare(b.startedAt);
      });
    const taskLeases = input.leases.filter((lease) => lease.taskId === task.id);
    const taskCommits = input.commits.filter(
      (commit) => commit.taskId === task.id,
    );

    // Runs occupy the inner ring at evenly spaced angles from straight up.
    const step = (Math.PI * 2) / Math.max(taskRuns.length, 1);
    taskRuns.forEach((run, index) => {
      const angle = -Math.PI / 2 + index * step;
      const x = cx + Math.cos(angle) * RUN_RING;
      const y = cy + Math.sin(angle) * RUN_RING;
      const locks = taskLeases.filter((lease) => lease.runId === run.id).length;
      const commits = taskCommits.filter(
        (commit) => commit.runId === run.id,
      ).length;
      runNodes.push({
        id: run.id,
        taskId: task.id,
        agentId: run.agentId,
        ...(run.sessionId ? { sessionId: run.sessionId } : {}),
        status: run.status,
        live: run.liveInThisHost,
        active: isActiveRun(run),
        locks,
        commits,
        startedAt: run.startedAt,
        ...(run.heartbeatAt ? { heartbeatAt: run.heartbeatAt } : {}),
        x,
        y,
        r: RUN_R,
        angle,
      });
      runPoints.set(run.id, { x, y, angle });
    });

    // Group leases by scope so a contested scope is one node with many edges.
    const byScope = new Map<string, VaultGraphLease[]>();
    for (const lease of taskLeases) {
      const held = byScope.get(lease.scope);
      if (held) held.push(lease);
      else byScope.set(lease.scope, [lease]);
    }
    const scopeKeys = [...byScope.keys()].sort((a, b) => a.localeCompare(b));

    // A scope wants to sit beside whoever holds it; unheld scopes fall back to
    // an even spread so the outer ring stays legible.
    const fallbackStep = (Math.PI * 2) / Math.max(scopeKeys.length, 1);
    const desired = scopeKeys.map((scope, index) => {
      const held = byScope.get(scope) ?? [];
      const angles = held
        .map((lease) => runPoints.get(lease.runId)?.angle)
        .filter((angle): angle is number => typeof angle === "number");
      if (angles.length === 0) return -Math.PI / 2 + index * fallbackStep;
      const sum = angles.reduce((total, angle) => total + angle, 0);
      return sum / angles.length;
    });
    const resolved = spreadAngles(desired);

    scopeKeys.forEach((scope, index) => {
      const held = byScope.get(scope) ?? [];
      const angle = resolved[index]!;
      const x = cx + Math.cos(angle) * SCOPE_RING;
      const y = cy + Math.sin(angle) * SCOPE_RING;
      const holderRuns = new Set(held.map((lease) => lease.runId));
      const contested = holderRuns.size > 1;
      const expiresAt = held
        .map((lease) => lease.expiresAt)
        .sort((a, b) => a.localeCompare(b))[0];
      const key = task.id + "::" + scope;
      scopeNodes.push({
        key,
        taskId: task.id,
        scope,
        holders: holderRuns.size,
        expiresAt: expiresAt ?? "",
        contested,
        x,
        y,
        r: SCOPE_R,
        angle,
      });
      for (const lease of held) {
        const from = runPoints.get(lease.runId);
        if (!from) continue;
        lockEdges.push({
          leaseId: lease.id,
          runId: lease.runId,
          taskId: task.id,
          scopeKey: key,
          scope,
          expiresAt: lease.expiresAt,
          contested,
          x1: from.x,
          y1: from.y,
          x2: x,
          y2: y,
          // Bow toward the hub so overlapping locks stay distinguishable.
          cx: (from.x + x) / 2 + (cx - (from.x + x) / 2) * 0.35,
          cy: (from.y + y) / 2 + (cy - (from.y + y) / 2) * 0.35,
        });
      }
    });

    clusters.push({
      taskId: task.id,
      title: task.title,
      status: task.status,
      ...(task.goal ? { goal: task.goal } : {}),
      workspaceName: task.workspaceName,
      ...(task.branch ? { branch: task.branch } : {}),
      updatedAt: task.updatedAt,
      x: cx,
      y: cy,
      r: HUB_R,
      extent: SCOPE_RING + SCOPE_R + 10,
      runCount: taskRuns.length,
      liveRunCount: taskRuns.filter((run) => run.liveInThisHost).length,
      lockCount: taskLeases.length,
      commitCount: taskCommits.length,
    });
  });

  // Conflicts join the two competing runs. Vault reports them per task, so a
  // pair is only drawable once both endpoints have a position.
  for (const conflict of input.conflicts) {
    const a = runPoints.get(conflict.run_id_a);
    const b = runPoints.get(conflict.run_id_b);
    if (!a || !b) continue;
    const owner = runNodes.find((node) => node.id === conflict.run_id_a);
    const hub = owner ? hubs.get(owner.taskId) : undefined;
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    // Bow away from the hub so a conflict never hides under a lock edge.
    //
    // Two runs sitting opposite each other on the ring put the midpoint exactly
    // on the hub, and then "away from the hub" has no direction: the arc would
    // collapse into a straight line through the hub node. Fall back to the
    // chord perpendicular, which is well defined for any distinct pair.
    const outX = hub ? midX - hub.x : 0;
    const outY = hub ? midY - hub.y : 0;
    const outLength = Math.hypot(outX, outY);
    let awayX = midX;
    let awayY = midY;
    if (!hub) {
      /* No hub position: leave the arc straight rather than guess. */
    } else if (outLength > 1) {
      awayX = midX + outX * 0.45;
      awayY = midY + outY * 0.45;
    } else {
      const chord = Math.hypot(b.x - a.x, b.y - a.y);
      if (chord > 0) {
        awayX = midX + (-(b.y - a.y) / chord) * (chord * 0.28);
        awayY = midY + ((b.x - a.x) / chord) * (chord * 0.28);
      }
    }
    conflictEdges.push({
      runA: conflict.run_id_a,
      runB: conflict.run_id_b,
      taskId: owner?.taskId ?? "",
      level: conflict.level,
      scopeA: conflict.scope_a,
      scopeB: conflict.scope_b,
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
      cx: awayX,
      cy: awayY,
    });
  }

  const rows = Math.ceil(input.tasks.length / columns);
  const contestedScopes = scopeNodes.filter((node) => node.contested).length;
  return {
    available: input.available,
    ...(input.reason ? { reason: input.reason } : {}),
    projectRoot: input.projectRoot,
    width:
      input.tasks.length === 0
        ? CELL
        : Math.min(input.tasks.length, columns) * CELL,
    height: rows * CELL,
    clusters,
    runNodes,
    scopeNodes,
    lockEdges,
    conflictEdges,
    readables,
    totals: {
      tasks: clusters.length,
      runs: runNodes.length,
      liveRuns: runNodes.filter((node) => node.live).length,
      locks: input.leases.length,
      contestedScopes,
      conflicts: conflictEdges.length,
      readables: readables.length,
    },
  };
}

/** Remaining lease time as a short label, or "expired" when already past. */
export function leaseCountdown(expiresAt: string, now = Date.now()): string {
  const target = Date.parse(expiresAt);
  if (Number.isNaN(target)) return "";
  const seconds = Math.round((target - now) / 1000);
  if (seconds <= 0) return "expired";
  if (seconds < 60) return seconds + "s";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + "m";
  return Math.floor(minutes / 60) + "h" + (minutes % 60) + "m";
}
