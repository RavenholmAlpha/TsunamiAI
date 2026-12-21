import fs from "node:fs";
import path from "node:path";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState {
  bounds: Rect;
  maximized: boolean;
}

const FILE = "window-state.json";

function isRect(value: unknown): value is Rect {
  if (!value || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  return ["x", "y", "width", "height"].every(
    (key) => typeof r[key] === "number" && Number.isFinite(r[key]),
  );
}

/**
 * Saved state, or undefined when missing, corrupt, or no longer visible on
 * any display (a monitor was unplugged). Size is clamped to the minimum and
 * to the display the window opens on.
 */
export function loadWindowState(
  dataDir: string,
  workAreas: readonly Rect[],
  min: { width: number; height: number },
): WindowState | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dataDir, FILE), "utf8"));
  } catch {
    return undefined;
  }
  const value = raw as Partial<WindowState> | null;
  if (!value || !isRect(value.bounds)) return undefined;
  const bounds = {
    ...value.bounds,
    width: Math.max(min.width, Math.round(value.bounds.width)),
    height: Math.max(min.height, Math.round(value.bounds.height)),
  };
  // Require a usable strip of the title bar to land on some display.
  const display = workAreas.find(
    (area) =>
      bounds.x + bounds.width - 100 > area.x &&
      bounds.x + 100 < area.x + area.width &&
      bounds.y >= area.y - 10 &&
      bounds.y + 40 < area.y + area.height,
  );
  if (!display) return undefined;
  if (bounds.width > display.width) {
    bounds.x = display.x;
    bounds.width = display.width;
  }
  if (bounds.height > display.height) {
    bounds.y = display.y;
    bounds.height = display.height;
  }
  return { bounds, maximized: value.maximized === true };
}

/**
 * Widen (delta > 0) or narrow (delta < 0) a window on its right side so a
 * side panel can open without squeezing the content. When the screen edge
 * is in the way the window slides left; when the whole work area is used,
 * growth is capped. `applied` is the width change actually made.
 */
export function resizeRight(
  bounds: Rect,
  workArea: Rect,
  delta: number,
  minWidth: number,
): { bounds: Rect; applied: number } {
  const target = Math.round(bounds.width + delta);
  const width =
    delta >= 0
      ? Math.max(bounds.width, Math.min(target, workArea.width))
      : Math.max(minWidth, Math.min(bounds.width, target));
  const areaRight = workArea.x + workArea.width;
  let x = bounds.x;
  if (delta > 0 && x + width > areaRight)
    x = Math.max(workArea.x, areaRight - width);
  return { bounds: { ...bounds, x, width }, applied: width - bounds.width };
}

export function saveWindowState(dataDir: string, state: WindowState): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, FILE),
      `${JSON.stringify(state, null, 2)}\n`,
      "utf8",
    );
  } catch (error) {
    console.warn(
      "Saving window state failed:",
      error instanceof Error ? error.message : error,
    );
  }
}
