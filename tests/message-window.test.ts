import { describe, expect, it } from "vitest";
import { windowMessages } from "../src/renderer/messageWindow.js";

describe("transcript windowing", () => {
  it("keeps the newest items and counts the hidden ones", () => {
    const items = Array.from({ length: 10 }, (_, i) => i);
    expect(windowMessages(items, 3)).toEqual({ visible: [7, 8, 9], hidden: 7 });
    const all = windowMessages(items, 50);
    expect(all.visible).toBe(items);
    expect(all.hidden).toBe(0);
    expect(windowMessages(items, -1)).toEqual({ visible: [], hidden: 10 });
  });
});
