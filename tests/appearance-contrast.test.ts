import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  DEFAULT_APPEARANCE_CONFIG,
  ensureTextContrast,
  getAppearanceColor,
  getAppearanceSemanticColor,
  getAppearanceSyntaxColor,
} from "../src/renderer/AppearanceSettings.js";

describe("appearance secondary text contrast", () => {
  it("computes WCAG contrast ratios", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 0);
    expect(contrastRatio("#FFFFFF", "#FFFFFF")).toBeCloseTo(1, 5);
  });

  it("keeps a passing color and repairs a failing one", () => {
    expect(ensureTextContrast("#555555", "#000000", ["#FFFFFF"])).toBe(
      "#555555",
    );
    const repaired = ensureTextContrast("#B3B3B3", "#0D0D0D", ["#FFFFFF"]);
    expect(contrastRatio(repaired, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
  });

  for (const mode of ["light", "dark"] as const) {
    it(`derives readable muted and soft text in ${mode} mode`, () => {
      const surfaces = (
        ["background", "sidebar", "surface", "surface2", "surface3"] as const
      ).map((role) =>
        getAppearanceColor(DEFAULT_APPEARANCE_CONFIG, mode, role),
      );
      for (const role of ["muted", "soft"] as const) {
        const color = getAppearanceColor(DEFAULT_APPEARANCE_CONFIG, mode, role);
        for (const surface of surfaces)
          expect(contrastRatio(color, surface)).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  it("respects an explicit user-chosen muted color", () => {
    expect(
      getAppearanceColor(
        { ...DEFAULT_APPEARANCE_CONFIG, mutedLight: "#CCCCCC" },
        "light",
        "muted",
      ),
    ).toBe("#CCCCCC");
  });

  // Light surfaces: card surface plus the derived sidebar used by code blocks
  // (#EDF0F0). Dark surfaces: page background, surface and surface2 (the
  // brightest surface a syntax/status colour is drawn on).
  const textSurfaces = {
    light: ["#FFFFFF", "#EDF0F0"],
    dark: ["#0B1214", "#111A1C", "#232C2E"],
  } as const;

  it("keeps default syntax, diff and status colours at WCAG AA on code surfaces", () => {
    for (const mode of ["light", "dark"] as const) {
      const colours = [
        ...(["keyword", "type", "property", "string", "number"] as const).map(
          (role) =>
            getAppearanceSyntaxColor(DEFAULT_APPEARANCE_CONFIG, mode, role),
        ),
        ...(
          [
            "success",
            "warning",
            "danger",
            "info",
            "diffAdded",
            "diffDeleted",
            "diffHunk",
          ] as const
        ).map((role) =>
          getAppearanceSemanticColor(DEFAULT_APPEARANCE_CONFIG, mode, role),
        ),
      ];
      for (const surface of textSurfaces[mode])
        for (const colour of colours)
          expect(
            contrastRatio(colour, surface),
            `${mode}: ${colour} on ${surface}`,
          ).toBeGreaterThanOrEqual(4.5);
    }
  });
});
