import type { Workstation } from "../runtime/workstations.js";

/**
 * Pure helpers behind the memory dashboard: KPI totals, the active-agent
 * ranking, the thumbnail relationship tree and the persisted drill-down key.
 * Kept free of React so they can be unit tested.
 */

export type DashCardKey =
  | "agents"
  | "relations"
  | "locks"
  | "memory"
  | "graph"
  | "worktrees";

export const DASH_CARDS: readonly DashCardKey[] = [
  "agents",
  "relations",
  "locks",
  "memory",
  "graph",
  "worktrees",
];

export function parseDashCard(value: unknown): DashCardKey | undefined {
  return typeof value === "string" &&
    (DASH_CARDS as readonly string[]).includes(value)
    ? (value as DashCardKey)
    : undefined;
}

export type DeskTone = "running" | "waiting" | "failed" | "idle";

export function deskTone(desk: Pick<Workstation, "live" | "status">): DeskTone {
  if (desk.live || desk.status === "running") return "running";
  if (desk.status === "waiting") return "waiting";
  if (desk.status === "failed" || desk.status === "error") return "failed";
  return "idle";
}

export interface BoardSummary {
  desks: number;
  running: number;
  locks: number;
  contested: number;
}

export function summarizeBoard(
  desks: readonly Pick<Workstation, "live" | "status" | "locks">[],
): BoardSummary {
  let running = 0;
  let locks = 0;
  let contested = 0;
  for (const desk of desks) {
    if (deskTone(desk) === "running") running += 1;
    locks += desk.locks.length;
    contested += desk.locks.filter((lock) => lock.contested).length;
  }
  return { desks: desks.length, running, locks, contested };
}

const TONE_RANK: Record<DeskTone, number> = {
  running: 0,
  waiting: 1,
  failed: 2,
  idle: 3,
};

/** Running first, then waiting, failed, idle; newest activity first within a tone. */
export function rankDesks<T extends Workstation>(desks: readonly T[]): T[] {
  const stamp = (desk: Workstation) =>
    Date.parse(desk.activity?.createdAt ?? desk.updatedAt) || 0;
  return [...desks].sort(
    (a, b) =>
      TONE_RANK[deskTone(a)] - TONE_RANK[deskTone(b)] || stamp(b) - stamp(a),
  );
}

export interface LockRow {
  sessionId: string;
  deskTitle: string;
  scope: string;
  expiresAt: string;
  contested: boolean;
}

/** Contested scopes first, then the lease that expires soonest. */
export function flattenLocks(desks: readonly Workstation[]): LockRow[] {
  const rows: LockRow[] = [];
  for (const desk of desks)
    for (const lock of desk.locks)
      rows.push({
        sessionId: desk.sessionId,
        deskTitle: desk.title,
        scope: lock.scope,
        expiresAt: lock.expiresAt,
        contested: lock.contested,
      });
  return rows.sort(
    (a, b) =>
      Number(b.contested) - Number(a.contested) ||
      (Date.parse(a.expiresAt) || 0) - (Date.parse(b.expiresAt) || 0),
  );
}

export interface MiniTreeNode {
  sessionId: string;
  title: string;
  tone: DeskTone;
  children: MiniTreeNode[];
  /** Descendants cut off by the depth or width limit. */
  hidden: number;
}

export interface MiniTree {
  roots: MiniTreeNode[];
  /** Root sessions not shown because of the width limit. */
  hiddenRoots: number;
}

/**
 * The relationship tree cut down to fit a card: at most `depth` levels and
 * `width` nodes per level; everything cut off is counted, never dropped silently.
 * A desk whose parent is not on the board is treated as a root.
 */
export function buildMiniTree(
  desks: readonly Workstation[],
  depth = 2,
  width = 4,
): MiniTree {
  const ids = new Set(desks.map((desk) => desk.sessionId));
  const children = new Map<string, Workstation[]>();
  const roots: Workstation[] = [];
  for (const desk of desks) {
    const parent = desk.parentSessionId;
    if (parent && parent !== desk.sessionId && ids.has(parent)) {
      const list = children.get(parent) ?? [];
      list.push(desk);
      children.set(parent, list);
    } else roots.push(desk);
  }
  const seen = new Set<string>();
  const count = (id: string): number => {
    if (seen.has(id)) return 0;
    seen.add(id);
    let total = 0;
    for (const child of children.get(id) ?? [])
      total += 1 + count(child.sessionId);
    return total;
  };
  const build = (desk: Workstation, level: number): MiniTreeNode => {
    seen.add(desk.sessionId);
    const kids = rankDesks(
      (children.get(desk.sessionId) ?? []).filter(
        (kid) => !seen.has(kid.sessionId),
      ),
    );
    const node: MiniTreeNode = {
      sessionId: desk.sessionId,
      title: desk.title,
      tone: deskTone(desk),
      children: [],
      hidden: 0,
    };
    if (level + 1 >= depth) {
      for (const kid of kids) node.hidden += 1 + count(kid.sessionId);
      return node;
    }
    kids.forEach((kid, index) => {
      if (index < width) node.children.push(build(kid, level + 1));
      else node.hidden += 1 + count(kid.sessionId);
    });
    return node;
  };
  const ranked = rankDesks(roots);
  return {
    roots: ranked.slice(0, width).map((desk) => build(desk, 0)),
    hiddenRoots: Math.max(0, ranked.length - width),
  };
}

/** "50+" once a capped query came back full. */
export function cappedCount(count: number, cap: number): string {
  return count >= cap ? cap + "+" : String(count);
}
