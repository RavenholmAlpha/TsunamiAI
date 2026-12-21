import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  loadWindowState,
  resizeRight,
  saveWindowState,
} from "../src/desktop/window-state.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

async function dir(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-win-"));
  roots.push(root);
  return root;
}

const area = { x: 0, y: 0, width: 1920, height: 1080 };
const screen = [area];
const min = { width: 1024, height: 680 };

describe("window state", () => {
  it("round-trips bounds and maximized state", async () => {
    const d = await dir();
    saveWindowState(d, {
      bounds: { x: 50, y: 40, width: 1200, height: 800 },
      maximized: true,
    });
    expect(loadWindowState(d, screen, min)).toEqual({
      bounds: { x: 50, y: 40, width: 1200, height: 800 },
      maximized: true,
    });
  });

  it("ignores missing, corrupt, and off-screen state", async () => {
    const d = await dir();
    expect(loadWindowState(d, screen, min)).toBeUndefined();
    await fs.writeFile(path.join(d, "window-state.json"), "{nope");
    expect(loadWindowState(d, screen, min)).toBeUndefined();
    saveWindowState(d, {
      bounds: { x: 4000, y: 100, width: 1200, height: 800 },
      maximized: false,
    });
    expect(loadWindowState(d, screen, min)).toBeUndefined();
  });

  it("fits a window from a larger display onto the one that is left", async () => {
    const d = await dir();
    const laptop = { x: 0, y: 25, width: 1680, height: 945 };
    const restored = (bounds: typeof area) => {
      saveWindowState(d, { bounds, maximized: false });
      return loadWindowState(d, [laptop], min)?.bounds;
    };
    expect(restored({ x: 300, y: 60, width: 2400, height: 1300 })).toEqual(
      laptop,
    );
    expect(restored({ x: 300, y: 60, width: 1200, height: 1300 })).toEqual({
      x: 300,
      y: 25,
      width: 1200,
      height: 945,
    });
    // Partly beyond the edge by the user's own choice.
    const moved = { x: 900, y: 60, width: 1200, height: 800 };
    expect(restored(moved)).toEqual(moved);
  });

  it("grows to the right when there is room", () => {
    const bounds = { x: 100, y: 50, width: 1200, height: 800 };
    expect(resizeRight(bounds, area, 400, 1024)).toEqual({
      bounds: { x: 100, y: 50, width: 1600, height: 800 },
      applied: 400,
    });
  });

  it("slides left at the screen edge and caps at the work area", () => {
    const bounds = { x: 600, y: 50, width: 1200, height: 800 };
    expect(resizeRight(bounds, area, 400, 1024).bounds).toMatchObject({
      x: 320,
      width: 1600,
    });
    expect(resizeRight(bounds, area, 1000, 1024)).toMatchObject({
      bounds: { x: 0, width: 1920 },
      applied: 720,
    });
    const full = { x: 0, y: 0, width: 1920, height: 1080 };
    expect(resizeRight(full, area, 400, 1024).applied).toBe(0);
  });

  it("shrinks back without going under the minimum width", () => {
    const bounds = { x: 100, y: 50, width: 1600, height: 800 };
    expect(resizeRight(bounds, area, -400, 1024)).toMatchObject({
      bounds: { x: 100, width: 1200 },
      applied: -400,
    });
    expect(resizeRight(bounds, area, -900, 1024).applied).toBe(-576);
  });

  it("clamps size to the minimum", async () => {
    const d = await dir();
    saveWindowState(d, {
      bounds: { x: 10, y: 10, width: 300, height: 200 },
      maximized: false,
    });
    expect(loadWindowState(d, screen, min)?.bounds).toMatchObject({
      width: 1024,
      height: 680,
    });
  });
});
