import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AppearanceConfig,
  applyAppearanceToDom,
  DEFAULT_APPEARANCE_CONFIG,
  normalizeAppearanceConfig,
  parseAppearanceThemeImport,
} from "../src/renderer/AppearanceSettings.js";

afterEach(() => vi.unstubAllGlobals());

function domRoot() {
  const properties = new Map<string, string>();
  const root = {
    style: {
      colorScheme: "",
      setProperty: (key: string, value: string) => properties.set(key, value),
      removeProperty: (key: string) => properties.delete(key),
    },
    dataset: {} as Record<string, string>,
  };
  vi.stubGlobal("document", { documentElement: root });
  vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
  return { root, properties };
}

describe("appearance runtime safety", () => {
  it.each(["density", "cornerRadius"] as const)(
    "applies safe defaults for an invalid %s instead of crashing",
    (field) => {
      const { root, properties } = domRoot();
      const config = {
        ...DEFAULT_APPEARANCE_CONFIG,
        [field]: "not-a-choice",
      } as AppearanceConfig;
      expect(() => applyAppearanceToDom("dark", config)).not.toThrow();
      expect(root.dataset.density).toBe("comfortable");
      expect(properties.get("--space-3")).toBe("12px");
      expect(properties.get("--radius-md")).toBe("6px");
    },
  );

  it("injects the base success/info tokens the stylesheet reads directly", () => {
    const { properties } = domRoot();
    applyAppearanceToDom("dark", DEFAULT_APPEARANCE_CONFIG);
    expect(properties.get("--success")).toBe("#69B99C");
    expect(properties.get("--info")).toBe("#38BDF8");
    expect(properties.get("--status-success")).toBe("#69B99C");
    expect(properties.get("--status-info")).toBe("#38BDF8");
  });

  it("maps the corner style onto the unscoped --radius token", () => {
    const { properties } = domRoot();
    applyAppearanceToDom("light", {
      ...DEFAULT_APPEARANCE_CONFIG,
      cornerRadius: "large",
    });
    expect(properties.get("--radius")).toBe("12px");
    expect(properties.get("--radius-lg")).toBe("14px");
  });

  it("keeps non-finite numbers and malformed colors out of CSS", () => {
    const { properties, root } = domRoot();
    applyAppearanceToDom("system", {
      ...DEFAULT_APPEARANCE_CONFIG,
      bgDark: { hex: "#000000" },
      accentDark: "#nothex",
      uiFontSize: "huge",
      codeFontSize: Number.POSITIVE_INFINITY,
      uiLineHeight: [],
      contentLineHeight: Number.NaN,
      codeLetterSpacing: {},
      shadowStrength: Number.NaN,
      motion: "invalid",
      diffMarker: "invalid",
    } as unknown as AppearanceConfig);
    expect(properties.get("--bg")).toBe("#0B1214");
    expect(properties.get("--accent")).toBe("#34D1BF");
    expect(properties.get("--font-size-ui")).toBe("13px");
    expect(properties.get("--font-size-code")).toBe("13px");
    expect(properties.get("--line-height-ui")).toBe("1.45");
    expect(properties.get("--line-height-content")).toBe("1.6");
    expect(properties.get("--letter-spacing-code")).toBe("0px");
    expect(properties.get("--shadow")).toBe("0 14px 48px rgba(0, 0, 0, 0.190)");
    expect(root.dataset.motion).toBe("full");
    expect(root.dataset.diffMarker).toBe("color");
    expect(
      [...properties.values()].some((value) =>
        /NaN|Infinity|\[object/.test(value),
      ),
    ).toBe(false);
  });

  it("does not migrate deliberate live edits or restore an automatic color override", () => {
    const { properties } = domRoot();
    const config = {
      ...DEFAULT_APPEARANCE_CONFIG,
      accentDark: "#2563EB",
      uiFontSize: 16,
      shadowStrength: 0,
    };
    delete config.surfaceDark;
    applyAppearanceToDom("dark", config);
    expect(properties.get("--accent")).toBe("#2563EB");
    expect(properties.get("--font-size-ui")).toBe("16px");
    expect(properties.get("--surface")).toBe("#1d2426");
    expect(properties.get("--shadow")).toBe("none");
  });
});

describe("normalizeAppearanceConfig", () => {
  it.each([undefined, null, [], 7, "theme", true])(
    "recovers a non-object stored config (%j)",
    (value) => {
      expect(normalizeAppearanceConfig(value)).toEqual(
        DEFAULT_APPEARANCE_CONFIG,
      );
    },
  );

  it("recovers invalid fields individually without losing custom values", () => {
    expect(
      normalizeAppearanceConfig({
        density: "__proto__",
        cornerRadius: "toString",
        accent: 123,
        bgLight: "#12345z",
        fgDark: null,
        lineDark: { color: "#111111" },
        uiFontSize: -1,
        codeFontSize: Number.POSITIVE_INFINITY,
        uiLineHeight: "1.5",
        contentLineHeight: Number.NaN,
        contrast: 900,
        uiLetterSpacing: -10,
        shadowStrength: "100",
        codeLigatures: "false",
        uiFontWeight: "heavy",
        contentFont: [],
        motion: "fast",
        diffMarker: "text",
        uiFont: "Custom UI",
        themeName: "My custom theme",
        bgDark: "#123456",
        codeLetterSpacing: 0.3,
        warningLight: "#aabbcc",
      }),
    ).toMatchObject({
      density: "comfortable",
      cornerRadius: "medium",
      accent: "#34D1BF",
      bgLight: "#F5F8F8",
      fgDark: "#E2EEEE",
      uiFontSize: 13,
      codeFontSize: 13,
      uiLineHeight: 1.45,
      contentLineHeight: 1.6,
      contrast: 45,
      uiLetterSpacing: 0,
      shadowStrength: 50,
      codeLigatures: true,
      uiFontWeight: "400",
      contentFont: "same",
      motion: "full",
      diffMarker: "color",
      uiFont: "Custom UI",
      themeName: "My custom theme",
      bgDark: "#123456",
      codeLetterSpacing: 0.3,
      warningLight: "#aabbcc",
    });
    expect(
      normalizeAppearanceConfig({ lineDark: {} }).lineDark,
    ).toBeUndefined();
  });

  it("preserves valid values and does not mutate the original config", () => {
    const config = {
      ...DEFAULT_APPEARANCE_CONFIG,
      accent: "#aa11bb",
      accentLight: "#aabbcc",
      density: "compact" as const,
      cornerRadius: "sharp" as const,
      uiFontSize: 15,
      codeFontSize: 9,
      uiFontWeight: "550",
      contrast: 10,
      uiLetterSpacing: -0.5,
      contentLineHeight: 2.2,
      codeLigatures: false,
      shadowStrength: 0,
      motion: "off" as const,
      diffMarker: "symbols" as const,
    };
    const original = structuredClone(config);
    expect(normalizeAppearanceConfig(config)).toEqual(original);
    expect(config).toEqual(original);
    expect(normalizeAppearanceConfig(config)).not.toBe(config);
  });

  it("keeps the old preset and built-in color migration semantics on reads", () => {
    expect(
      normalizeAppearanceConfig({
        preset: "codex-dark",
        presetLight: "codex-light",
        presetDark: "codex-dark",
        accent: "#2563EB",
        bgLight: "#FFFFFF",
        bgDark: "#0F1013",
        uiFontSize: 16,
        contentLineHeight: 1.68,
        fgLight: "#112233",
      }),
    ).toMatchObject({
      preset: "tsunami-dark",
      presetLight: "tsunami-light",
      presetDark: "tsunami-dark",
      accent: "#34D1BF",
      bgLight: "#F5F8F8",
      bgDark: "#0B1214",
      uiFontSize: 13,
      contentLineHeight: 1.6,
      fgLight: "#112233",
    });
  });

  it("ignores unknown and inherited fields in stored objects", () => {
    const value = Object.assign(Object.create({ density: "spacious" }), {
      bgDark: "#123456",
      unknown: "value",
    });
    const config = normalizeAppearanceConfig(value);
    expect(config.density).toBe("comfortable");
    expect(config.bgDark).toBe("#123456");
    expect(config).not.toHaveProperty("unknown");
  });
});

describe("strict appearance theme import", () => {
  it("supports wrapped exports and bare partial configs without read-time migration", () => {
    const wrapped = parseAppearanceThemeImport(
      JSON.stringify({
        theme: "system",
        config: { accent: "#2563EB", uiFontSize: 16, density: "compact" },
      }),
    );
    expect(wrapped.theme).toBe("system");
    expect(wrapped.config.accent).toBe("#2563EB");
    expect(wrapped.config.uiFontSize).toBe(16);
    expect(wrapped.config.density).toBe("compact");
    expect(wrapped.config.bgDark).toBe("#0B1214");
    const bare = parseAppearanceThemeImport('{"bgDark":"#123456"}');
    expect(bare.theme).toBeUndefined();
    expect(bare.config.bgDark).toBe("#123456");
  });

  it.each([
    ["density", "invalid"],
    ["cornerRadius", "round"],
    ["motion", "fast"],
    ["diffMarker", "text"],
    ["accent", "#12345z"],
    ["syntaxKeywordLight", 42],
    ["uiFontSize", -1],
    ["codeFontSize", "14"],
    ["contrast", 1000],
    ["shadowStrength", null],
    ["uiFontWeight", "heavy"],
    ["codeLigatures", "false"],
  ])(
    "rejects an invalid %s rather than silently applying a default",
    (field, value) => {
      expect(() =>
        parseAppearanceThemeImport(
          JSON.stringify({
            theme: "dark",
            config: { [field]: value },
          }),
          "en-US",
        ),
      ).toThrow(field);
    },
  );

  it.each(["auto", "", null, 7, {}, []])(
    "rejects invalid theme mode %j",
    (theme) => {
      expect(() =>
        parseAppearanceThemeImport(
          JSON.stringify({
            theme,
            config: { bgDark: "#123456" },
          }),
          "en-US",
        ),
      ).toThrow("theme");
    },
  );

  it.each([
    "null",
    "[]",
    "1",
    '"theme"',
    "{}",
    '{"config":null}',
    '{"config":[]}',
    '{"typo":1}',
  ])("rejects invalid or empty theme documents (%s)", (json) => {
    expect(() => parseAppearanceThemeImport(json)).toThrow(
      /JSON|config|object|字段|对象/,
    );
  });

  it("returns actionable localized JSON errors", () => {
    expect(() => parseAppearanceThemeImport("{", "en-US")).toThrow(/JSON/);
    expect(() =>
      parseAppearanceThemeImport('{"density":"wrong"}', "zh-CN"),
    ).toThrow(/density.*compact/);
  });
});
