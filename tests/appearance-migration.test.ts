import { describe, expect, it } from "vitest";
import {
  type AppearanceConfig,
  DEFAULT_APPEARANCE_CONFIG,
  migrateAppearanceConfig,
} from "../src/renderer/AppearanceSettings.js";

describe("migrateAppearanceConfig", () => {
  it("replaces values left at the old built-in defaults", () => {
    const legacy: AppearanceConfig = {
      ...DEFAULT_APPEARANCE_CONFIG,
      accent: "#2563EB",
      bgDark: "#161617",
      uiFontSize: 16,
      codeFontSize: 16,
    };
    const next = migrateAppearanceConfig(legacy);
    expect(next.accent).toBe(DEFAULT_APPEARANCE_CONFIG.accent);
    expect(next.bgDark).toBe(DEFAULT_APPEARANCE_CONFIG.bgDark);
    expect(next.uiFontSize).toBe(13);
    expect(next.codeFontSize).toBe(13);
  });

  it("moves the cyan-refresh defaults and old preset ids to TSUNAMI 默认", () => {
    const previous: AppearanceConfig = {
      ...DEFAULT_APPEARANCE_CONFIG,
      preset: "codex-dark",
      presetLight: "codex-light",
      presetDark: "codex-dark",
      accent: "#3ec5d6",
      bgDark: "#0F1013",
    };
    const next = migrateAppearanceConfig(previous);
    expect(next.preset).toBe("tsunami-dark");
    expect(next.presetLight).toBe("tsunami-light");
    expect(next.presetDark).toBe("tsunami-dark");
    expect(next.accent).toBe("#34D1BF");
    expect(next.bgDark).toBe("#0B1214");
  });

  it("keeps user-customised values", () => {
    const custom: AppearanceConfig = {
      ...DEFAULT_APPEARANCE_CONFIG,
      accent: "#ff00aa",
      uiFontSize: 15,
    };
    const next = migrateAppearanceConfig(custom);
    expect(next.accent).toBe("#ff00aa");
    expect(next.uiFontSize).toBe(15);
  });
});
