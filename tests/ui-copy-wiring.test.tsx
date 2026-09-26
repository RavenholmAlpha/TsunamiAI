import { describe, expect, it } from "vitest";
import { localizedPanelCopy } from "../src/renderer/App";

describe("localized auxiliary panel copy", () => {
  it("provides distinct Chinese and English copy for every panel", () => {
    for (const panel of [
      "mcp",
      "goals",
      "memory",
      "browser",
      "schedule",
    ] as const) {
      expect(localizedPanelCopy["zh-CN"][panel].title).not.toBe(
        localizedPanelCopy["en-US"][panel].title,
      );
      expect(localizedPanelCopy["zh-CN"][panel].ariaLabel).toBeTruthy();
      expect(localizedPanelCopy["en-US"][panel].ariaLabel).toBeTruthy();
    }
    expect(
      localizedPanelCopy["zh-CN"].schedule.deleteConfirm("任务"),
    ).toContain("任务");
    expect(localizedPanelCopy["en-US"].schedule.deleteConfirm("job")).toContain(
      "job",
    );
  });
});
