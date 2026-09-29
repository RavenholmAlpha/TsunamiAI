import type { Workstation } from "../runtime/workstations.js";

/**
 * Geometry for the workstation canvas: one desk card per session, laid out as
 * a top-down tree so every sub-agent hangs under the session that dispatched
 * it, at any depth.
 *
 * Kept free of React and DOM so the layout can be tested in the node
 * environment. Positions derive only from the desk order the board already
 * sorted, so a poll never reshuffles cards.
 */

export const DESK_WIDTH = 248;
/** Card height when it lists at most LOCKS_IN_BASE locks. */
export const DESK_HEIGHT = 168;
/** Locks listed on a card before the rest collapse into "+N". */
export const MAX_VISIBLE_LOCKS = 8;
const LOCKS_IN_BASE = 4;
const LOCK_ROW = 18;
const GAP_X = 32;
const GAP_Y = 64;
const PAD = 32;

export const MIN_SCALE = 0.3;
export const MAX_SCALE = 2.5;

export interface DeskCard {
  desk: Workstation;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Tree depth: 0 for a top-level session, 1 for its sub-agents, ... */
  depth: number;
  /** Same as depth; kept so row-based callers stay meaningful. */
  row: number;
  /** Direct sub-agents rendered under this card. */
  children: number;
}

/** A connector from a parent desk down to one of its sub-agents. */
export interface DeskLink {
  parentSessionId: string;
  childSessionId: string;
  /** SVG path: leaves the parent bottom centre, enters the child top centre. */
  path: string;
}

export interface WorkstationCanvas {
  cards: DeskCard[];
  links: DeskLink[];
  width: number;
  height: number;
}

/** Pan/zoom state of the viewport; the stage is drawn at translate+scale. */
export interface CanvasView {
  x: number;
  y: number;
  scale: number;
}

export interface CardOffset {
  dx: number;
  dy: number;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Locks shown on a card: every lock up to the cap. */
export function visibleLockCount(lockCount: number): number {
  return Math.min(Math.max(0, lockCount), MAX_VISIBLE_LOCKS);
}

/** Cards grow with the lock list so each holder's files stay readable. */
export function deskHeight(lockCount: number): number {
  const shown = visibleLockCount(lockCount);
  const overflow = lockCount > MAX_VISIBLE_LOCKS ? 1 : 0;
  return DESK_HEIGHT + Math.max(0, shown + overflow - LOCKS_IN_BASE) * LOCK_ROW;
}

/** S-curve from the parent's bottom centre to the child's top centre. */
export function linkPath(parent: Box, child: Box): string {
  const sx = parent.x + parent.width / 2;
  const sy = parent.y + parent.height;
  const ex = child.x + child.width / 2;
  const ey = child.y;
  const my = (sy + ey) / 2;
  return `M ${sx} ${sy} C ${sx} ${my} ${ex} ${my} ${ex} ${ey}`;
}

/**
 * Resolve parentage. A desk whose parent is missing, is itself, or would
 * close a cycle becomes a root, so nothing is dropped and nothing loops.
 */
function resolveTree(desks: readonly Workstation[]): {
  roots: Workstation[];
  childrenOf: Map<string, Workstation[]>;
} {
  const byId = new Map(desks.map((desk) => [desk.sessionId, desk]));
  const childrenOf = new Map<string, Workstation[]>();
  const roots: Workstation[] = [];
  const cycles = (desk: Workstation): boolean => {
    let cursor = desk.parentSessionId;
    for (let steps = 0; cursor && steps <= desks.length; steps += 1) {
      if (cursor === desk.sessionId) return true;
      cursor = byId.get(cursor)?.parentSessionId;
    }
    return false;
  };
  for (const desk of desks) {
    const parent = desk.parentSessionId;
    if (!parent || !byId.has(parent) || cycles(desk)) {
      roots.push(desk);
      continue;
    }
    const bucket = childrenOf.get(parent);
    if (bucket) bucket.push(desk);
    else childrenOf.set(parent, [desk]);
  }
  return { roots, childrenOf };
}

/**
 * Lay desks out as a tidy tree. Each subtree reserves the width of its
 * widest level, a parent is centred over its children, and every depth gets
 * one row tall enough for its tallest card.
 */
export function buildWorkstationCanvas(
  desks: readonly Workstation[],
): WorkstationCanvas {
  const { roots, childrenOf } = resolveTree(desks);
  const kids = (desk: Workstation) => childrenOf.get(desk.sessionId) ?? [];

  const widths = new Map<string, number>();
  const subtreeWidth = (desk: Workstation): number => {
    const cached = widths.get(desk.sessionId);
    if (cached !== undefined) return cached;
    const children = kids(desk);
    const span =
      children.reduce((total, child) => total + subtreeWidth(child), 0) +
      GAP_X * Math.max(0, children.length - 1);
    const width = Math.max(DESK_WIDTH, span);
    widths.set(desk.sessionId, width);
    return width;
  };

  const rowHeights: number[] = [];
  const measure = (desk: Workstation, depth: number): void => {
    rowHeights[depth] = Math.max(
      rowHeights[depth] ?? 0,
      deskHeight(desk.locks.length),
    );
    for (const child of kids(desk)) measure(child, depth + 1);
  };
  for (const root of roots) measure(root, 0);
  const rowY: number[] = [];
  let cursorY = PAD;
  for (let depth = 0; depth < rowHeights.length; depth += 1) {
    rowY[depth] = cursorY;
    cursorY += (rowHeights[depth] ?? DESK_HEIGHT) + GAP_Y;
  }

  const cards: DeskCard[] = [];
  const links: DeskLink[] = [];
  const place = (desk: Workstation, left: number, depth: number): DeskCard => {
    const width = subtreeWidth(desk);
    const children = kids(desk);
    const card: DeskCard = {
      desk,
      x: left + (width - DESK_WIDTH) / 2,
      y: rowY[depth] ?? PAD,
      width: DESK_WIDTH,
      height: deskHeight(desk.locks.length),
      depth,
      row: depth,
      children: children.length,
    };
    cards.push(card);
    const span =
      children.reduce((total, child) => total + subtreeWidth(child), 0) +
      GAP_X * Math.max(0, children.length - 1);
    let childLeft = left + (width - span) / 2;
    for (const child of children) {
      const childCard = place(child, childLeft, depth + 1);
      links.push({
        parentSessionId: desk.sessionId,
        childSessionId: child.sessionId,
        path: linkPath(card, childCard),
      });
      childLeft += subtreeWidth(child) + GAP_X;
    }
    return card;
  };
  let left = PAD;
  for (const root of roots) {
    place(root, left, 0);
    left += subtreeWidth(root) + GAP_X * 2;
  }
  return withBounds(cards, links);
}

function withBounds(cards: DeskCard[], links: DeskLink[]): WorkstationCanvas {
  const width = cards.reduce(
    (max, card) => Math.max(max, card.x + card.width + PAD),
    PAD * 2 + DESK_WIDTH,
  );
  const height = cards.reduce(
    (max, card) => Math.max(max, card.y + card.height + PAD),
    PAD * 2,
  );
  return { cards, links, width, height };
}

/** Move user-dragged cards and re-route every connector touching them. */
export function applyCardOffsets(
  canvas: WorkstationCanvas,
  offsets: Readonly<Record<string, CardOffset>>,
): WorkstationCanvas {
  const cards = canvas.cards.map((card) => {
    const offset = offsets[card.desk.sessionId];
    return offset
      ? { ...card, x: card.x + offset.dx, y: card.y + offset.dy }
      : card;
  });
  const byId = new Map(cards.map((card) => [card.desk.sessionId, card]));
  const links = canvas.links.map((link) => {
    const parent = byId.get(link.parentSessionId);
    const child = byId.get(link.childSessionId);
    return parent && child ? { ...link, path: linkPath(parent, child) } : link;
  });
  return withBounds(cards, links);
}

export function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/** Zoom by a factor while keeping the viewport point (px, py) fixed. */
export function zoomAt(
  view: CanvasView,
  factor: number,
  px: number,
  py: number,
): CanvasView {
  const scale = clampScale(view.scale * factor);
  const k = scale / view.scale;
  return { scale, x: px - (px - view.x) * k, y: py - (py - view.y) * k };
}

/** Scale down (never up past 1) and centre so the whole canvas is visible. */
export function fitView(
  canvas: Pick<WorkstationCanvas, "width" | "height">,
  viewportWidth: number,
  viewportHeight: number,
): CanvasView {
  if (viewportWidth <= 0 || viewportHeight <= 0)
    return { x: 0, y: 0, scale: 1 };
  const scale = clampScale(
    Math.min(1, viewportWidth / canvas.width, viewportHeight / canvas.height),
  );
  return {
    scale,
    x: (viewportWidth - canvas.width * scale) / 2,
    y: Math.max(0, (viewportHeight - canvas.height * scale) / 2),
  };
}

/** Focus a desk without leaving it reduced to the overview's fit scale. */
export function focusCardView(
  card: Pick<DeskCard, "x" | "y" | "width" | "height">,
  view: CanvasView,
  viewportWidth: number,
  viewportHeight: number,
): CanvasView {
  const scale = Math.max(1, view.scale);
  return {
    scale,
    x: viewportWidth / 2 - (card.x + card.width / 2) * scale,
    y: viewportHeight / 2 - (card.y + card.height / 2) * scale,
  };
}

/** Short relative age, e.g. "12s" or "3m", for the heartbeat readout. */
export function relativeAge(iso: string | undefined, now: number): string {
  if (!iso) return "";
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return seconds + "s";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + "m";
  const hours = Math.floor(minutes / 60);
  return hours + "h" + (minutes % 60) + "m";
}

/** Remaining lease time, or "expired" once the deadline passed. */
export function lockCountdown(iso: string, now: number): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const seconds = Math.floor((at - now) / 1000);
  if (seconds <= 0) return "expired";
  if (seconds < 60) return seconds + "s";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + "m";
  return Math.floor(minutes / 60) + "h" + (minutes % 60) + "m";
}
