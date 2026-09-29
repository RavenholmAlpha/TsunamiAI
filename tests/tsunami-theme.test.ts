import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  DARK_THEME_PRESETS,
  DEFAULT_APPEARANCE_CONFIG,
  LIGHT_THEME_PRESETS,
  type ThemePreset,
} from "../src/renderer/AppearanceSettings.js";

function preset(table: Record<string, ThemePreset>, id: string): ThemePreset {
  const p = table[id];
  if (!p) throw new Error(`missing preset ${id}`);
  return p;
}

describe("TSUNAMI 默认 theme", () => {
  const light = preset(LIGHT_THEME_PRESETS, "tsunami-light");
  const dark = preset(DARK_THEME_PRESETS, "tsunami-dark");

  it("is the default light and dark preset", () => {
    expect(DEFAULT_APPEARANCE_CONFIG.presetLight).toBe("tsunami-light");
    expect(DEFAULT_APPEARANCE_CONFIG.presetDark).toBe("tsunami-dark");
    expect(light.name).toBe("TSUNAMI 默认（浅）");
    expect(dark.name).toBe("TSUNAMI 默认（深）");
  });

  it("keeps text and accent readable (WCAG AA)", () => {
    for (const p of [light, dark]) {
      expect(contrastRatio(p.fg, p.bg)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(p.accent, p.surface)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
