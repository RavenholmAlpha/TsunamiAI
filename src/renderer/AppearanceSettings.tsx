import {
  type CSSProperties,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ThemeMode } from "../shared/contracts.js";
import { AppearanceThemeImportDialog } from "./appearanceImport.js";
import { formatDuration } from "./format.js";
import { Select, Slider, Switch } from "./ui/index.js";

export interface AppearanceConfig {
  preset: string;
  presetLight?: string;
  presetDark?: string;
  accent: string;
  bgLight: string;
  fgLight: string;
  surfaceLight?: string;
  bgDark: string;
  fgDark: string;
  surfaceDark?: string;
  uiFont: string;
  uiFontWeight: string;
  contentFont: string;
  contentFontWeight: string;
  codeFont: string;
  codeFontWeight: string;
  contrast: number;
  uiFontSize?: number;
  codeFontSize?: number;
  diffMarker?: "color" | "symbols";
  themeName?: string;
  accentLight?: string;
  accentDark?: string;
  sidebarLight?: string;
  sidebarDark?: string;
  surface2Light?: string;
  surface2Dark?: string;
  surface3Light?: string;
  surface3Dark?: string;
  lineLight?: string;
  lineDark?: string;
  lineStrongLight?: string;
  lineStrongDark?: string;
  mutedLight?: string;
  mutedDark?: string;
  softLight?: string;
  softDark?: string;
  selectionLight?: string;
  selectionDark?: string;
  hoverLight?: string;
  hoverDark?: string;
  focusLight?: string;
  focusDark?: string;
  successLight?: string;
  successDark?: string;
  warningLight?: string;
  warningDark?: string;
  dangerLight?: string;
  dangerDark?: string;
  infoLight?: string;
  infoDark?: string;
  ctxSystemLight?: string;
  ctxSystemDark?: string;
  ctxUserLight?: string;
  ctxUserDark?: string;
  ctxToolLight?: string;
  ctxToolDark?: string;
  ctxAssistantLight?: string;
  ctxAssistantDark?: string;
  ctxSummaryLight?: string;
  ctxSummaryDark?: string;
  ctxSlidingLight?: string;
  ctxSlidingDark?: string;
  diffAddedLight?: string;
  diffAddedDark?: string;
  diffDeletedLight?: string;
  diffDeletedDark?: string;
  diffHunkLight?: string;
  diffHunkDark?: string;
  syntaxKeywordLight?: string;
  syntaxKeywordDark?: string;
  syntaxTypeLight?: string;
  syntaxTypeDark?: string;
  syntaxPropertyLight?: string;
  syntaxPropertyDark?: string;
  syntaxStringLight?: string;
  syntaxStringDark?: string;
  syntaxNumberLight?: string;
  syntaxNumberDark?: string;
  uiLineHeight?: number;
  contentLineHeight?: number;
  codeLineHeight?: number;
  uiLetterSpacing?: number;
  contentLetterSpacing?: number;
  codeLetterSpacing?: number;
  codeLigatures?: boolean;
  density?: "compact" | "comfortable" | "spacious";
  cornerRadius?: "sharp" | "small" | "medium" | "large";
  shadowStrength?: number;
  motion?: "full" | "reduced" | "off";
}

/**
 * Upgrades configs saved before the visual refresh: values still equal to the
 * old built-in defaults are replaced with the new ones, while anything the user
 * customised is kept.
 */
export function migrateAppearanceConfig(
  config: AppearanceConfig,
): AppearanceConfig {
  const next = { ...config };
  const legacy: Partial<Record<keyof AppearanceConfig, unknown>> = {
    accent: "#2563eb",
    bgLight: "#FFFFFF",
    fgLight: "#0D0D0D",
    bgDark: "#161617",
    fgDark: "#EAEAE8",
    surfaceDark: "#1D1D1F",
    uiFontSize: 16,
    codeFontSize: 16,
    contentLineHeight: 1.68,
    // Old low-contrast syntax/diff/status defaults; repaired to WCAG AA levels.
    syntaxKeywordLight: "#6366F1",
    syntaxPropertyLight: "#EA580C",
    syntaxStringLight: "#16A34A",
    syntaxNumberLight: "#2563EB",
    diffAddedLight: "#16A34A",
    diffDeletedLight: "#E11D48",
    diffHunkLight: "#0284C7",
    successLight: "#328568",
    warningLight: "#B17B2C",
    dangerLight: "#B5524D",
    infoLight: "#2563EB",
  };
  // Values from the short-lived cyan refresh; same rule applies.
  const previous: Partial<Record<keyof AppearanceConfig, unknown>> = {
    accent: "#3ec5d6",
    bgLight: "#F7F8FA",
    fgLight: "#16181D",
    bgDark: "#0F1013",
    fgDark: "#E6E8EC",
    surfaceDark: "#16181C",
    ctxUserLight: "#2D5E57",
    ctxUserDark: "#7EB6A8",
  };
  const presetIds: Record<string, string> = {
    "codex-light": "tsunami-light",
    "codex-dark": "tsunami-dark",
  };
  for (const key of ["preset", "presetLight", "presetDark"] as const) {
    const id = next[key];
    if (typeof id === "string" && Object.hasOwn(presetIds, id))
      next[key] = presetIds[id]!;
  }
  for (const [key, oldValue] of [
    ...Object.entries(legacy),
    ...Object.entries(previous),
  ]) {
    const k = key as keyof AppearanceConfig;
    const current = next[k];
    const matches =
      typeof current === "string" && typeof oldValue === "string"
        ? current.toLowerCase() === oldValue.toLowerCase()
        : current === oldValue;
    if (matches) {
      (next as Record<string, unknown>)[k] = DEFAULT_APPEARANCE_CONFIG[k];
    }
  }
  return next;
}

export const DEFAULT_APPEARANCE_CONFIG: AppearanceConfig = {
  preset: "tsunami-dark",
  presetLight: "tsunami-light",
  presetDark: "tsunami-dark",
  accent: "#34D1BF",
  accentLight: "#0B8278",
  accentDark: "#34D1BF",
  bgLight: "#F5F8F8",
  fgLight: "#102023",
  surfaceLight: "#FFFFFF",
  bgDark: "#0B1214",
  fgDark: "#E2EEEE",
  surfaceDark: "#111A1C",
  uiFont: "system",
  uiFontWeight: "400",
  contentFont: "same",
  contentFontWeight: "400",
  codeFont: "system",
  codeFontWeight: "400",
  contrast: 45,
  uiFontSize: 13,
  codeFontSize: 13,
  diffMarker: "color",
  themeName: "TSUNAMI 默认主题",
  uiLineHeight: 1.45,
  contentLineHeight: 1.6,
  codeLineHeight: 1.55,
  uiLetterSpacing: 0,
  contentLetterSpacing: 0,
  codeLetterSpacing: 0,
  codeLigatures: true,
  density: "comfortable",
  cornerRadius: "medium",
  shadowStrength: 50,
  motion: "full",
  successLight: "#2A7157",
  successDark: "#69B99C",
  warningLight: "#8A5A12",
  warningDark: "#E0AA54",
  dangerLight: "#A8453F",
  dangerDark: "#E8867E",
  infoLight: "#1D4ED8",
  infoDark: "#38BDF8",
  ctxSystemLight: "#64748B",
  ctxSystemDark: "#93A6BD",
  ctxUserLight: "#0B8278",
  ctxUserDark: "#34D1BF",
  ctxToolLight: "#B17B2C",
  ctxToolDark: "#E0AA54",
  ctxAssistantLight: "#5B53A6",
  ctxAssistantDark: "#9A92E8",
  ctxSummaryLight: "#8A5BA6",
  ctxSummaryDark: "#C79BDD",
  ctxSlidingLight: "#C2410C",
  ctxSlidingDark: "#E8867E",
  diffAddedLight: "#166534",
  diffAddedDark: "#4ADE80",
  diffDeletedLight: "#BE123C",
  diffDeletedDark: "#F87171",
  diffHunkLight: "#0369A1",
  diffHunkDark: "#38BDF8",
  syntaxKeywordLight: "#4338CA",
  syntaxKeywordDark: "#818CF8",
  syntaxTypeLight: "#4F46E5",
  syntaxTypeDark: "#60A5FA",
  syntaxPropertyLight: "#C2410C",
  syntaxPropertyDark: "#FB923C",
  syntaxStringLight: "#166534",
  syntaxStringDark: "#4ADE80",
  syntaxNumberLight: "#1D4ED8",
  syntaxNumberDark: "#38BDF8",
};

export interface ThemePreset {
  id: string;
  name: string;
  mode: "light" | "dark";
  description: string;
  accent: string;
  bg: string;
  fg: string;
  surface: string;
  contrast: number;
}

/* ─── 10 Curated Light Theme Presets ─── */
export const LIGHT_THEME_PRESETS: Record<string, ThemePreset> = {
  "tsunami-light": {
    id: "tsunami-light",
    name: "TSUNAMI 默认（浅）",
    mode: "light",
    description: "带一丝海水感的浅灰白，绿松石强调色",
    accent: "#0B8278",
    bg: "#F5F8F8",
    fg: "#102023",
    surface: "#FFFFFF",
    contrast: 45,
  },
  "github-light": {
    id: "github-light",
    name: "GitHub 浅色",
    mode: "light",
    description: "GitHub 官方浅色，简约素雅现代冷白",
    accent: "#0969da",
    bg: "#F6F8FA",
    fg: "#24292F",
    surface: "#FFFFFF",
    contrast: 50,
  },
  "vscode-light": {
    id: "vscode-light",
    name: "VS Code 浅色",
    mode: "light",
    description: "Visual Studio 经典浅色，沉稳现代编码风格",
    accent: "#0078d4",
    bg: "#FFFFFF",
    fg: "#1F1F1F",
    surface: "#F8F8F8",
    contrast: 48,
  },
  "solarized-light": {
    id: "solarized-light",
    name: "Solarized 暖阳",
    mode: "light",
    description: "Ethan Schoonover 经典护眼象牙暖黄与青蓝",
    accent: "#268bd2",
    bg: "#FDF6E3",
    fg: "#657B83",
    surface: "#EEE8D5",
    contrast: 52,
  },
  "one-light": {
    id: "one-light",
    name: "One Light 雅致",
    mode: "light",
    description: "Atom 传世 One Light，通透温润浅灰与鲜亮天蓝",
    accent: "#4078f2",
    bg: "#FAFAFA",
    fg: "#383A42",
    surface: "#FFFFFF",
    contrast: 46,
  },
  "paper-sepia": {
    id: "paper-sepia",
    name: "羊皮纸 纸墨",
    mode: "light",
    description: "复古古籍羊皮纸质感，柔和赭褐搭配浓墨黑",
    accent: "#8d5b4c",
    bg: "#F7F1E5",
    fg: "#2C2825",
    surface: "#EFE7D5",
    contrast: 55,
  },
  "mint-breeze": {
    id: "mint-breeze",
    name: "薄荷微风 浅色",
    mode: "light",
    description: "清凉薄荷浅青底色，搭配活力翡翠绿与深松青",
    accent: "#10b981",
    bg: "#F0FAF6",
    fg: "#134E4A",
    surface: "#FFFFFF",
    contrast: 48,
  },
  "rose-pine-dawn": {
    id: "rose-pine-dawn",
    name: "暮光晨曦 浅色",
    mode: "light",
    description: "Rosé Pine Dawn，暖沙泡沫底搭配珊瑚玫瑰与暮紫",
    accent: "#d7827e",
    bg: "#FAF4ED",
    fg: "#575279",
    surface: "#FFFBF5",
    contrast: 50,
  },
  "cyber-horizon": {
    id: "cyber-horizon",
    name: "赛博地平线 浅色",
    mode: "light",
    description: "日间数码赛博，冰晶底色搭配高饱和度品红与深靛蓝",
    accent: "#e11d48",
    bg: "#F4F6FB",
    fg: "#1E1B4B",
    surface: "#FFFFFF",
    contrast: 54,
  },
  "cupertino-slate": {
    id: "cupertino-slate",
    name: "极简灰白 浅色",
    mode: "light",
    description: "苹果生态质感冷灰白，搭配精炼科技蓝与深空灰",
    accent: "#0071e3",
    bg: "#F5F5F7",
    fg: "#1D1D1F",
    surface: "#FFFFFF",
    contrast: 47,
  },
};

/* ─── 10 Curated Dark Theme Presets ─── */
export const DARK_THEME_PRESETS: Record<string, ThemePreset> = {
  "tsunami-dark": {
    id: "tsunami-dark",
    name: "TSUNAMI 默认（深）",
    mode: "dark",
    description: "深海墨绿黑底，明亮绿松石强调色",
    accent: "#34D1BF",
    bg: "#0B1214",
    fg: "#E2EEEE",
    surface: "#111A1C",
    contrast: 45,
  },
  "github-dark": {
    id: "github-dark",
    name: "GitHub 深色",
    mode: "dark",
    description: "GitHub 官方星际暗夜灰，搭配电光天蓝",
    accent: "#58a6ff",
    bg: "#0D1117",
    fg: "#C9D1D9",
    surface: "#161B22",
    contrast: 50,
  },
  "vscode-dark": {
    id: "vscode-dark",
    name: "VS Code 深色",
    mode: "dark",
    description: "VS Code 经典炭灰暗黑，沉稳护眼",
    accent: "#0078d4",
    bg: "#1E1E1E",
    fg: "#D4D4D4",
    surface: "#252526",
    contrast: 48,
  },
  dracula: {
    id: "dracula",
    name: "德古拉 经典",
    mode: "dark",
    description: "经典 Dracula 哥特暗青黑底，搭配吸血鬼魅紫",
    accent: "#bd93f9",
    bg: "#282A36",
    fg: "#F8F8F2",
    surface: "#343746",
    contrast: 60,
  },
  "onedark-pro": {
    id: "onedark-pro",
    name: "One Dark 暗色",
    mode: "dark",
    description: "Atom One Dark 纯正哑光深灰，搭配晴空蓝",
    accent: "#61afef",
    bg: "#282C34",
    fg: "#ABB2BF",
    surface: "#2F343F",
    contrast: 52,
  },
  "nord-frost": {
    id: "nord-frost",
    name: "极光北欧 冰霜",
    mode: "dark",
    description: "北极极夜冷灰与纯净冰川青水蓝",
    accent: "#88c0d0",
    bg: "#2E3440",
    fg: "#ECEFF4",
    surface: "#3B4252",
    contrast: 46,
  },
  "tokyo-night": {
    id: "tokyo-night",
    name: "东京夜色 霓虹",
    mode: "dark",
    description: "深夜东京暗蓝底，搭配绚烂霓虹蓝与幽紫白",
    accent: "#7aa2f7",
    bg: "#1A1B26",
    fg: "#C0CAF5",
    surface: "#24283B",
    contrast: 55,
  },
  "catppuccin-mocha": {
    id: "catppuccin-mocha",
    name: "猫普契诺 摩卡",
    mode: "dark",
    description: "Catppuccin 顶级浓缩摩卡，丝滑天鹅绒黑与粉紫",
    accent: "#cba6f7",
    bg: "#1E1E2E",
    fg: "#CDD6F4",
    surface: "#2A2B3D",
    contrast: 50,
  },
  "monokai-pro": {
    id: "monokai-pro",
    name: "Monokai 高对比",
    mode: "dark",
    description: "黑客高对比深黑底，搭配明亮硫磺金与瓷白",
    accent: "#ffd866",
    bg: "#221F22",
    fg: "#FCFCFA",
    surface: "#2D2A2E",
    contrast: 58,
  },
  "gruvbox-dark": {
    id: "gruvbox-dark",
    name: "复古大地 暗调",
    mode: "dark",
    description: "温润复古深黏土黑，搭配温暖暖橙与砂纸浅黄",
    accent: "#fe8019",
    bg: "#1D2021",
    fg: "#EBDBB2",
    surface: "#282828",
    contrast: 52,
  },
};

export const THEME_PRESETS: Record<
  string,
  {
    name: string;
    accent: string;
    bgLight: string;
    fgLight: string;
    bgDark: string;
    fgDark: string;
    surfaceLight?: string;
    surfaceDark?: string;
    contrast: number;
    mode?: "light" | "dark";
  }
> = {
  // Legacy compatibility mapping
  codex: {
    name: "Codex",
    accent: "#2563eb",
    bgLight: "#FFFFFF",
    fgLight: "#0D0D0D",
    bgDark: "#161617",
    fgDark: "#EAEAE8",
    surfaceLight: "#FFFFFF",
    surfaceDark: "#1D1D1F",
    contrast: 45,
  },
  github: {
    name: "GitHub",
    accent: "#0969da",
    bgLight: "#F6F8FA",
    fgLight: "#24292F",
    bgDark: "#0D1117",
    fgDark: "#C9D1D9",
    surfaceLight: "#FFFFFF",
    surfaceDark: "#161B22",
    contrast: 50,
  },
  vscode: {
    name: "VS Code",
    accent: "#0078d4",
    bgLight: "#FFFFFF",
    fgLight: "#1F1F1F",
    bgDark: "#1E1E1E",
    fgDark: "#D4D4D4",
    surfaceLight: "#F8F8F8",
    surfaceDark: "#252526",
    contrast: 48,
  },
  onedark: {
    name: "One Dark",
    accent: "#61afef",
    bgLight: "#FAFAFA",
    fgLight: "#383A42",
    bgDark: "#282C34",
    fgDark: "#ABB2BF",
    surfaceLight: "#FFFFFF",
    surfaceDark: "#2F343F",
    contrast: 52,
  },
  solarized: {
    name: "Solarized",
    accent: "#268bd2",
    bgLight: "#FDF6E3",
    fgLight: "#657B83",
    bgDark: "#002B36",
    fgDark: "#839496",
    surfaceLight: "#EEE8D5",
    surfaceDark: "#073642",
    contrast: 55,
  },
  dracula: {
    name: "Dracula",
    accent: "#bd93f9",
    bgLight: "#F8F8F2",
    fgLight: "#282A36",
    bgDark: "#282A36",
    fgDark: "#F8F8F2",
    surfaceLight: "#FFFFFF",
    surfaceDark: "#343746",
    contrast: 60,
  },
  nord: {
    name: "Nord",
    accent: "#88c0d0",
    bgLight: "#ECEFF4",
    fgLight: "#2E3440",
    bgDark: "#2E3440",
    fgDark: "#ECEFF4",
    surfaceLight: "#E5E9F0",
    surfaceDark: "#3B4252",
    contrast: 46,
  },
};

// Merge all light presets into THEME_PRESETS
for (const [key, p] of Object.entries(LIGHT_THEME_PRESETS)) {
  THEME_PRESETS[key] = {
    name: p.name,
    accent: p.accent,
    bgLight: p.bg,
    fgLight: p.fg,
    surfaceLight: p.surface,
    bgDark: "#161617",
    fgDark: "#EAEAE8",
    surfaceDark: "#1D1D1F",
    contrast: p.contrast,
    mode: "light",
  };
}

// Merge all dark presets into THEME_PRESETS
for (const [key, p] of Object.entries(DARK_THEME_PRESETS)) {
  THEME_PRESETS[key] = {
    name: p.name,
    accent: p.accent,
    bgLight: "#FFFFFF",
    fgLight: "#0D0D0D",
    surfaceLight: "#FFFFFF",
    bgDark: p.bg,
    fgDark: p.fg,
    surfaceDark: p.surface,
    contrast: p.contrast,
    mode: "dark",
  };
}

export const ACCENT_PRESETS = [
  { label: "默认", value: "#2563eb" },
  { label: "天蓝", value: "#0ea5e9" },
  { label: "翠绿", value: "#10b981" },
  { label: "紫罗兰", value: "#8b5cf6" },
  { label: "琥珀橙", value: "#f59e0b" },
  { label: "玫瑰红", value: "#f43f5e" },
  { label: "青竹绿", value: "#47756e" },
];

/* Helper to adjust hex color brightness */
function adjustBrightness(hex: string, percent: number): string {
  const num = Number.parseInt(hex.replace("#", ""), 16);
  if (Number.isNaN(num)) return hex;
  const amt = Math.round(2.55 * percent);
  const R = Math.min(255, Math.max(0, (num >> 16) + amt));
  const G = Math.min(255, Math.max(0, ((num >> 8) & 0x00ff) + amt));
  const B = Math.min(255, Math.max(0, (num & 0x0000ff) + amt));
  return `#${((1 << 24) + (R << 16) + (G << 8) + B).toString(16).slice(1)}`;
}

function hexChannels(hex: string): [number, number, number] | undefined {
  let clean = hex.replace("#", "");
  if (clean.length === 3)
    clean = clean
      .split("")
      .map((c) => c + c)
      .join("");
  const num = Number.parseInt(clean, 16);
  if (clean.length !== 6 || Number.isNaN(num)) return undefined;
  return [(num >> 16) & 0xff, (num >> 8) & 0xff, num & 0xff];
}

function channelsToHex([r, g, b]: [number, number, number]): string {
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

/** WCAG 2.x contrast ratio between two hex colors (1 when either is invalid). */
export function contrastRatio(a: string, b: string): number {
  const luminance = (hex: string): number | undefined => {
    const channels = hexChannels(hex);
    if (!channels) return undefined;
    const [r, g, b] = channels.map((value) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const la = luminance(a);
  const lb = luminance(b);
  if (la === undefined || lb === undefined) return 1;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Pull a secondary text color toward the foreground until it reaches the
 * target contrast on every surface it is drawn on. The starting tint is kept
 * when it already passes, so palettes that were legible do not change.
 */
export function ensureTextContrast(
  color: string,
  foreground: string,
  backgrounds: readonly string[],
  target = 4.5,
): string {
  const from = hexChannels(color);
  const to = hexChannels(foreground);
  if (!from || !to) return color;
  const passes = (hex: string) =>
    backgrounds.every((bg) => contrastRatio(hex, bg) >= target);
  if (passes(color)) return color;
  for (let step = 1; step <= 20; step += 1) {
    const t = step / 20;
    const mixed = channelsToHex(
      from.map((value, index) =>
        Math.round(value + (to[index]! - value) * t),
      ) as [number, number, number],
    );
    if (passes(mixed)) return mixed;
  }
  return foreground;
}

/* Helper to get high-contrast text color (black or white) for any background hex */
export function getContrastColor(hex: string): string {
  let clean = hex.replace("#", "");
  if (clean.length === 3) {
    clean = clean
      .split("")
      .map((c) => c + c)
      .join("");
  }
  const num = Number.parseInt(clean, 16);
  if (Number.isNaN(num)) return "#FFFFFF";
  const r = (num >> 16) & 0xff;
  const g = (num >> 8) & 0xff;
  const b = num & 0xff;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.55 ? "#000000" : "#FFFFFF";
}

export type AppearancePaletteMode = "light" | "dark";
export type AppearanceColorRole =
  | "accent"
  | "background"
  | "foreground"
  | "surface"
  | "sidebar"
  | "surface2"
  | "surface3"
  | "line"
  | "lineStrong"
  | "muted"
  | "soft"
  | "selection"
  | "hover"
  | "focus";

export type AppearanceSemanticRole =
  | "success"
  | "warning"
  | "danger"
  | "info"
  | "ctxSystem"
  | "ctxUser"
  | "ctxTool"
  | "ctxAssistant"
  | "ctxSummary"
  | "ctxSliding"
  | "diffAdded"
  | "diffDeleted"
  | "diffHunk";

export type AppearanceSyntaxRole =
  | "keyword"
  | "type"
  | "property"
  | "string"
  | "number";

const paletteFieldMap: Record<
  AppearancePaletteMode,
  Record<AppearanceColorRole, keyof AppearanceConfig>
> = {
  light: {
    accent: "accentLight",
    background: "bgLight",
    foreground: "fgLight",
    surface: "surfaceLight",
    sidebar: "sidebarLight",
    surface2: "surface2Light",
    surface3: "surface3Light",
    line: "lineLight",
    lineStrong: "lineStrongLight",
    muted: "mutedLight",
    soft: "softLight",
    selection: "selectionLight",
    hover: "hoverLight",
    focus: "focusLight",
  },
  dark: {
    accent: "accentDark",
    background: "bgDark",
    foreground: "fgDark",
    surface: "surfaceDark",
    sidebar: "sidebarDark",
    surface2: "surface2Dark",
    surface3: "surface3Dark",
    line: "lineDark",
    lineStrong: "lineStrongDark",
    muted: "mutedDark",
    soft: "softDark",
    selection: "selectionDark",
    hover: "hoverDark",
    focus: "focusDark",
  },
};

const semanticFieldMap: Record<
  AppearancePaletteMode,
  Record<AppearanceSemanticRole, keyof AppearanceConfig>
> = {
  light: {
    success: "successLight",
    warning: "warningLight",
    danger: "dangerLight",
    info: "infoLight",
    ctxSystem: "ctxSystemLight",
    ctxUser: "ctxUserLight",
    ctxTool: "ctxToolLight",
    ctxAssistant: "ctxAssistantLight",
    ctxSummary: "ctxSummaryLight",
    ctxSliding: "ctxSlidingLight",
    diffAdded: "diffAddedLight",
    diffDeleted: "diffDeletedLight",
    diffHunk: "diffHunkLight",
  },
  dark: {
    success: "successDark",
    warning: "warningDark",
    danger: "dangerDark",
    info: "infoDark",
    ctxSystem: "ctxSystemDark",
    ctxUser: "ctxUserDark",
    ctxTool: "ctxToolDark",
    ctxAssistant: "ctxAssistantDark",
    ctxSummary: "ctxSummaryDark",
    ctxSliding: "ctxSlidingDark",
    diffAdded: "diffAddedDark",
    diffDeleted: "diffDeletedDark",
    diffHunk: "diffHunkDark",
  },
};

const syntaxFieldMap: Record<
  AppearancePaletteMode,
  Record<AppearanceSyntaxRole, keyof AppearanceConfig>
> = {
  light: {
    keyword: "syntaxKeywordLight",
    type: "syntaxTypeLight",
    property: "syntaxPropertyLight",
    string: "syntaxStringLight",
    number: "syntaxNumberLight",
  },
  dark: {
    keyword: "syntaxKeywordDark",
    type: "syntaxTypeDark",
    property: "syntaxPropertyDark",
    string: "syntaxStringDark",
    number: "syntaxNumberDark",
  },
};

function isValidHex(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

export type AppearanceLanguage = "zh-CN" | "en-US";

type AppearanceFieldRule = {
  valid: (value: unknown) => boolean;
  expected: string;
};

const appearanceFieldRules = new Map<
  keyof AppearanceConfig,
  AppearanceFieldRule
>();
const colorFields = new Set<keyof AppearanceConfig>([
  "accent",
  "bgLight",
  "fgLight",
  "bgDark",
  "fgDark",
  ...Object.values(paletteFieldMap.light),
  ...Object.values(paletteFieldMap.dark),
  ...Object.values(semanticFieldMap.light),
  ...Object.values(semanticFieldMap.dark),
  ...Object.values(syntaxFieldMap.light),
  ...Object.values(syntaxFieldMap.dark),
]);
for (const key of colorFields) {
  appearanceFieldRules.set(key, { valid: isValidHex, expected: "#RRGGBB" });
}
for (const key of [
  "preset",
  "presetLight",
  "presetDark",
  "uiFont",
  "contentFont",
  "codeFont",
] as const) {
  appearanceFieldRules.set(key, {
    valid: (value) =>
      typeof value === "string" &&
      value.trim().length > 0 &&
      !/["\u0000-\u001f]/.test(value),
    expected: "non-empty string",
  });
}
appearanceFieldRules.set("themeName", {
  valid: (value) => typeof value === "string",
  expected: "string",
});
for (const key of [
  "uiFontWeight",
  "contentFontWeight",
  "codeFontWeight",
] as const) {
  appearanceFieldRules.set(key, {
    valid: (value) =>
      typeof value === "string" &&
      (["normal", "bold", "bolder", "lighter"].includes(value) ||
        (/^\d+(?:\.\d+)?$/.test(value) &&
          Number(value) >= 1 &&
          Number(value) <= 1000)),
    expected: "1-1000 (string), normal, bold, bolder, lighter",
  });
}
const numericRanges = {
  contrast: [10, 90],
  uiFontSize: [10, 24],
  codeFontSize: [9, 24],
  uiLineHeight: [1.1, 2],
  contentLineHeight: [1.2, 2.2],
  codeLineHeight: [1.1, 2],
  uiLetterSpacing: [-0.5, 1.5],
  contentLetterSpacing: [-0.5, 1.5],
  codeLetterSpacing: [-0.5, 1.5],
  shadowStrength: [0, 100],
} as const;
for (const key of Object.keys(numericRanges) as Array<
  keyof typeof numericRanges
>) {
  const [min, max] = numericRanges[key];
  appearanceFieldRules.set(key, {
    valid: (value) =>
      typeof value === "number" &&
      Number.isFinite(value) &&
      value >= min &&
      value <= max,
    expected: `${min}-${max}`,
  });
}
const enumChoices = {
  diffMarker: ["color", "symbols"],
  density: ["compact", "comfortable", "spacious"],
  cornerRadius: ["sharp", "small", "medium", "large"],
  motion: ["full", "reduced", "off"],
} as const;
for (const key of Object.keys(enumChoices) as Array<keyof typeof enumChoices>) {
  const choices: readonly string[] = enumChoices[key];
  appearanceFieldRules.set(key, {
    valid: (value) => typeof value === "string" && choices.includes(value),
    expected: choices.join(", "),
  });
}
appearanceFieldRules.set("codeLigatures", {
  valid: (value) => typeof value === "boolean",
  expected: "boolean",
});

function isAppearanceObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function appearanceFieldError(
  key: string,
  expected: string,
  language: AppearanceLanguage,
): Error {
  return new Error(
    language === "en-US"
      ? `Invalid field "${key}". Expected: ${expected}.`
      : `字段 "${key}" 无效，应为：${expected}。`,
  );
}

function sanitizeAppearanceConfig(
  value: unknown,
  strict = false,
  language: AppearanceLanguage = "zh-CN",
  preserveAutomaticColors = false,
): AppearanceConfig {
  const next = { ...DEFAULT_APPEARANCE_CONFIG };
  if (!isAppearanceObject(value)) return next;
  // Live edits can delete optional colors to request a derived palette.
  // Storage reads and partial imports retain the existing default-merge behavior.
  if (preserveAutomaticColors) {
    for (const key of colorFields) {
      if (
        !Object.hasOwn(value, key) &&
        !["accent", "bgLight", "fgLight", "bgDark", "fgDark"].includes(key)
      )
        delete next[key];
    }
  }
  for (const [key, fieldValue] of Object.entries(value)) {
    const rule = appearanceFieldRules.get(key as keyof AppearanceConfig);
    if (!rule) {
      if (strict)
        throw appearanceFieldError(
          key,
          "known AppearanceConfig field",
          language,
        );
      continue;
    }
    if (rule.valid(fieldValue)) {
      (next as unknown as Record<string, unknown>)[key] = fieldValue;
    } else if (strict) {
      throw appearanceFieldError(key, rule.expected, language);
    }
  }
  return next;
}

/** Tolerant storage recovery. Legacy defaults migrate only at the read boundary. */
export function normalizeAppearanceConfig(value: unknown): AppearanceConfig {
  return migrateAppearanceConfig(sanitizeAppearanceConfig(value));
}

export interface AppearanceThemeImport {
  config: AppearanceConfig;
  theme?: ThemeMode;
}

/** Strict user import: invalid supplied fields throw; missing fields get defaults. */
export function parseAppearanceThemeImport(
  json: string,
  language: AppearanceLanguage = "zh-CN",
): AppearanceThemeImport {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error(
      language === "en-US"
        ? "Invalid JSON. Correct the JSON and try again."
        : "JSON 格式无效，请修正后重试。",
    );
  }
  const objectError = () =>
    new Error(
      language === "en-US"
        ? "Expected a JSON config object or { theme, config }."
        : "请输入 JSON 配置对象或 { theme, config }。",
    );
  if (!isAppearanceObject(value)) throw objectError();
  const wrapped = Object.hasOwn(value, "config");
  const config = wrapped ? value.config : value;
  if (!isAppearanceObject(config) || Object.keys(config).length === 0)
    throw objectError();
  let theme: ThemeMode | undefined;
  if (wrapped) {
    for (const key of Object.keys(value)) {
      if (key !== "config" && key !== "theme")
        throw appearanceFieldError(key, "theme, config", language);
    }
    if (Object.hasOwn(value, "theme")) {
      if (
        value.theme !== "system" &&
        value.theme !== "light" &&
        value.theme !== "dark"
      )
        throw appearanceFieldError("theme", "system, light, dark", language);
      theme = value.theme;
    }
  }
  return { config: sanitizeAppearanceConfig(config, true, language), theme };
}

function getModeField(
  config: AppearanceConfig,
  mode: AppearancePaletteMode,
  role: AppearanceColorRole,
): string | undefined {
  const value = config[paletteFieldMap[mode][role]];
  return isValidHex(value) ? value : undefined;
}

function getSemanticField(
  config: AppearanceConfig,
  mode: AppearancePaletteMode,
  role: AppearanceSemanticRole,
): string | undefined {
  const value = config[semanticFieldMap[mode][role]];
  return isValidHex(value) ? value : undefined;
}

function getSyntaxField(
  config: AppearanceConfig,
  mode: AppearancePaletteMode,
  role: AppearanceSyntaxRole,
): string | undefined {
  const value = config[syntaxFieldMap[mode][role]];
  return isValidHex(value) ? value : undefined;
}

function defaultSemanticColor(
  mode: AppearancePaletteMode,
  role: AppearanceSemanticRole,
  accent: string,
): string {
  const defaults: Record<
    AppearancePaletteMode,
    Record<AppearanceSemanticRole, string>
  > = {
    light: {
      success: "#2A7157",
      warning: "#8A5A12",
      danger: "#A8453F",
      info: accent,
      ctxSystem: "#64748B",
      ctxUser: "#2D5E57",
      ctxTool: "#B17B2C",
      ctxAssistant: "#5B53A6",
      ctxSummary: "#8A5BA6",
      ctxSliding: "#C2410C",
      diffAdded: "#166534",
      diffDeleted: "#BE123C",
      diffHunk: "#0369A1",
    },
    dark: {
      success: "#69B99C",
      warning: "#E0AA54",
      danger: "#E8867E",
      info: accent,
      ctxSystem: "#93A6BD",
      ctxUser: "#7EB6A8",
      ctxTool: "#E0AA54",
      ctxAssistant: "#9A92E8",
      ctxSummary: "#C79BDD",
      ctxSliding: "#E8867E",
      diffAdded: "#4ADE80",
      diffDeleted: "#F87171",
      diffHunk: "#38BDF8",
    },
  };
  return defaults[mode][role];
}

export function getAppearanceColor(
  config: AppearanceConfig,
  mode: AppearancePaletteMode,
  role: AppearanceColorRole,
): string {
  const dark = mode === "dark";
  const bgValue = dark ? config.bgDark : config.bgLight;
  const fgValue = dark ? config.fgDark : config.fgLight;
  const bg = isValidHex(bgValue) ? bgValue : dark ? "#161617" : "#FFFFFF";
  const fg = isValidHex(fgValue) ? fgValue : dark ? "#EAEAE8" : "#0D0D0D";
  const accent =
    getModeField(config, mode, "accent") ??
    (isValidHex(config.accent) ? config.accent : "#2563EB");
  const contrastFactor = (config.contrast ?? 45) / 45;
  const surface =
    getModeField(config, mode, "surface") ??
    (dark ? adjustBrightness(bg, Math.round(7 * contrastFactor)) : "#FFFFFF");
  const surface2 =
    getModeField(config, mode, "surface2") ??
    adjustBrightness(surface, Math.round((dark ? 7 : -4) * contrastFactor));
  const line =
    getModeField(config, mode, "line") ??
    adjustBrightness(bg, Math.round((dark ? 20 : -11) * contrastFactor));
  const sidebar =
    getModeField(config, mode, "sidebar") ??
    adjustBrightness(bg, Math.round((dark ? -4 : -3) * contrastFactor));
  const surface3 =
    getModeField(config, mode, "surface3") ??
    adjustBrightness(surface2, Math.round((dark ? 6 : -3) * contrastFactor));
  // Secondary text sits on the background, sidebar and every surface tier
  // (including surface3, used by cards and attachments); derived tints must
  // stay readable (WCAG AA 4.5:1) on all of them.
  const textSurfaces = [bg, sidebar, surface, surface2, surface3];
  const muted =
    getModeField(config, mode, "muted") ??
    ensureTextContrast(
      adjustBrightness(fg, dark ? -35 : 45),
      fg,
      textSurfaces,
      5,
    );
  const soft =
    getModeField(config, mode, "soft") ??
    ensureTextContrast(
      adjustBrightness(fg, dark ? -55 : 65),
      fg,
      textSurfaces,
      4.5,
    );
  const derived: Record<AppearanceColorRole, string> = {
    accent,
    background: bg,
    foreground: fg,
    surface,
    sidebar,
    surface2,
    surface3,
    line,
    lineStrong:
      getModeField(config, mode, "lineStrong") ??
      adjustBrightness(line, dark ? 10 : -8),
    muted,
    soft,
    selection:
      getModeField(config, mode, "selection") ??
      adjustBrightness(accent, dark ? 8 : -8),
    hover:
      getModeField(config, mode, "hover") ??
      adjustBrightness(accent, dark ? 4 : -12),
    focus: getModeField(config, mode, "focus") ?? accent,
  };
  return derived[role];
}

export function getAppearanceSemanticColor(
  config: AppearanceConfig,
  mode: AppearancePaletteMode,
  role: AppearanceSemanticRole,
): string {
  const accent = getAppearanceColor(config, mode, "accent");
  return (
    getSemanticField(config, mode, role) ??
    defaultSemanticColor(mode, role, accent)
  );
}

export function getAppearanceSyntaxColor(
  config: AppearanceConfig,
  mode: AppearancePaletteMode,
  role: AppearanceSyntaxRole,
): string {
  const defaults: Record<
    AppearancePaletteMode,
    Record<AppearanceSyntaxRole, string>
  > = {
    light: {
      keyword: "#4338CA",
      type: "#4F46E5",
      property: "#C2410C",
      string: "#166534",
      number: "#1D4ED8",
    },
    dark: {
      keyword: "#818CF8",
      type: "#60A5FA",
      property: "#FB923C",
      string: "#4ADE80",
      number: "#38BDF8",
    },
  };
  return getSyntaxField(config, mode, role) ?? defaults[mode][role];
}

function withAlpha(hex: string, alpha: string): string {
  return isValidHex(hex) ? `${hex}${alpha}` : hex;
}

/**
 * [sm, md, lg, base] radii per corner style. `base` feeds the unscoped
 * `--radius` token still used by panels that predate the sm/md/lg scale.
 */
const RADIUS_SCALES: Record<
  NonNullable<AppearanceConfig["cornerRadius"]>,
  readonly [number, number, number, number]
> = {
  sharp: [2, 4, 6, 4],
  small: [3, 5, 8, 6],
  medium: [4, 6, 10, 8],
  large: [6, 9, 14, 12],
};

/* Apply appearance custom properties to document.documentElement */
export function applyAppearanceToDom(
  themeMode: ThemeMode,
  config: AppearanceConfig,
) {
  config = sanitizeAppearanceConfig(config, false, "zh-CN", true);
  const root = document.documentElement;
  const isDark =
    themeMode === "dark" ||
    (themeMode === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  const mode: AppearancePaletteMode = isDark ? "dark" : "light";
  const bg = getAppearanceColor(config, mode, "background");
  const fg = getAppearanceColor(config, mode, "foreground");
  const accent = getAppearanceColor(config, mode, "accent");
  const surface = getAppearanceColor(config, mode, "surface");
  const surface2 = getAppearanceColor(config, mode, "surface2");
  const surface3 = getAppearanceColor(config, mode, "surface3");
  const sidebar = getAppearanceColor(config, mode, "sidebar");
  const line = getAppearanceColor(config, mode, "line");
  const lineStrong = getAppearanceColor(config, mode, "lineStrong");
  const muted = getAppearanceColor(config, mode, "muted");
  const soft = getAppearanceColor(config, mode, "soft");
  const selection = getAppearanceColor(config, mode, "selection");
  const hover = getAppearanceColor(config, mode, "hover");
  const focus = getAppearanceColor(config, mode, "focus");

  root.style.setProperty("--bg", bg);
  root.style.setProperty("--text", fg);
  root.style.setProperty("--accent", accent);
  root.style.setProperty("--on-accent", getContrastColor(accent));
  root.style.setProperty(
    "--accent-glow",
    withAlpha(accent, isDark ? "4d" : "38"),
  );
  root.style.setProperty(
    "--accent-strong",
    isDark ? adjustBrightness(accent, 15) : adjustBrightness(accent, -15),
  );
  root.style.setProperty(
    "--accent-soft",
    withAlpha(accent, isDark ? "2c" : "18"),
  );
  root.style.setProperty("--sidebar", sidebar);
  root.style.setProperty("--surface", surface);
  root.style.setProperty("--surface-1", surface);
  root.style.setProperty("--surface-2", surface2);
  root.style.setProperty("--surface-3", surface3);
  root.style.setProperty("--surface-elevated", surface);
  root.style.setProperty("--surface-raised", surface2);
  root.style.setProperty("--line", line);
  root.style.setProperty("--line-strong", lineStrong);
  root.style.setProperty("--border", line);
  root.style.setProperty("--muted", muted);
  root.style.setProperty("--soft", soft);
  root.style.setProperty("--text-muted", muted);
  root.style.setProperty("--selection", withAlpha(selection, "30"));
  root.style.setProperty("--hover", withAlpha(hover, "22"));
  root.style.setProperty("--focus-ring", focus);

  const semantic = (role: AppearanceSemanticRole) =>
    getAppearanceSemanticColor(config, mode, role);
  const danger = semantic("danger");
  root.style.setProperty("--danger", danger);
  root.style.setProperty("--on-danger", getContrastColor(danger));
  root.style.setProperty("--warning", semantic("warning"));
  // Base tokens are still read directly by many rules (`var(--success)`,
  // `var(--info)`); their derived `--*-bg` tokens follow automatically.
  root.style.setProperty("--success", semantic("success"));
  root.style.setProperty("--info", semantic("info"));
  root.style.setProperty("--status-success", semantic("success"));
  root.style.setProperty("--status-error", semantic("danger"));
  root.style.setProperty("--status-waiting", semantic("warning"));
  root.style.setProperty("--status-running", accent);
  root.style.setProperty("--status-idle", muted);
  root.style.setProperty("--status-disconnected", soft);
  root.style.setProperty("--status-info", semantic("info"));
  root.style.setProperty("--ctx-system", semantic("ctxSystem"));
  root.style.setProperty("--ctx-user", semantic("ctxUser"));
  root.style.setProperty("--ctx-tool", semantic("ctxTool"));
  root.style.setProperty("--ctx-assistant", semantic("ctxAssistant"));
  root.style.setProperty("--ctx-summary", semantic("ctxSummary"));
  root.style.setProperty("--ctx-sliding", semantic("ctxSliding"));
  root.style.setProperty("--diff-add", semantic("diffAdded"));
  root.style.setProperty("--diff-delete", semantic("diffDeleted"));
  root.style.setProperty("--diff-hunk", semantic("diffHunk"));
  root.style.setProperty(
    "--syntax-keyword",
    getAppearanceSyntaxColor(config, mode, "keyword"),
  );
  root.style.setProperty(
    "--syntax-type",
    getAppearanceSyntaxColor(config, mode, "type"),
  );
  root.style.setProperty(
    "--syntax-property",
    getAppearanceSyntaxColor(config, mode, "property"),
  );
  root.style.setProperty(
    "--syntax-string",
    getAppearanceSyntaxColor(config, mode, "string"),
  );
  root.style.setProperty(
    "--syntax-number",
    getAppearanceSyntaxColor(config, mode, "number"),
  );

  // UI font
  if (config.uiFont === "system") {
    root.style.removeProperty("--font-ui");
  } else {
    root.style.setProperty(
      "--font-ui",
      `"${config.uiFont}", system-ui, sans-serif`,
    );
  }
  root.style.setProperty("--font-weight-ui", config.uiFontWeight);
  root.style.setProperty("--font-weight-content", config.contentFontWeight);

  // Content font
  if (config.contentFont === "same") {
    root.style.removeProperty("--font-content");
  } else if (config.contentFont === "system") {
    root.style.setProperty("--font-content", "system-ui, sans-serif");
  } else {
    root.style.setProperty("--font-content", `"${config.contentFont}", serif`);
  }

  // Code font
  if (config.codeFont === "system") {
    root.style.removeProperty("--font-code");
  } else {
    root.style.setProperty(
      "--font-code",
      `"${config.codeFont}", Consolas, monospace`,
    );
  }
  root.style.setProperty("--font-weight-code", config.codeFontWeight);

  // Font sizes and text rhythm
  const uiFontSize = config.uiFontSize ?? 13;
  const codeFontSize = config.codeFontSize ?? 13;
  root.style.setProperty("--font-size-ui", `${uiFontSize}px`);
  root.style.setProperty("--font-size-code", `${codeFontSize}px`);
  root.style.setProperty(
    "--line-height-ui",
    String(config.uiLineHeight ?? 1.45),
  );
  root.style.setProperty(
    "--line-height-content",
    String(config.contentLineHeight ?? 1.6),
  );
  root.style.setProperty(
    "--line-height-code",
    String(config.codeLineHeight ?? 1.55),
  );
  root.style.setProperty(
    "--letter-spacing-ui",
    `${config.uiLetterSpacing ?? 0}px`,
  );
  root.style.setProperty(
    "--letter-spacing-content",
    `${config.contentLetterSpacing ?? 0}px`,
  );
  root.style.setProperty(
    "--letter-spacing-code",
    `${config.codeLetterSpacing ?? 0}px`,
  );
  root.style.setProperty(
    "--font-ligatures",
    config.codeLigatures === false ? "none" : "common-ligatures",
  );

  // Diff marker mode
  root.dataset.diffMarker = config.diffMarker ?? "color";
  const density = config.density ?? "comfortable";
  const densityValues = {
    compact: [3, 6, 9, 12, 16],
    comfortable: [4, 8, 12, 16, 20],
    spacious: [5, 10, 15, 20, 26],
  }[density];
  [1, 2, 3, 4, 5].forEach((index, offset) => {
    root.style.setProperty(`--space-${index}`, `${densityValues[offset]}px`);
  });
  root.dataset.density = density;

  const [radiusSm, radiusMd, radiusLg, radiusBase] =
    RADIUS_SCALES[config.cornerRadius ?? "medium"];
  root.style.setProperty("--radius-xs", `${Math.max(0, radiusSm - 2)}px`);
  root.style.setProperty("--radius-sm", `${radiusSm}px`);
  root.style.setProperty("--radius-md", `${radiusMd}px`);
  root.style.setProperty("--radius-lg", `${radiusLg}px`);
  root.style.setProperty("--radius-xl", `${radiusLg + 4}px`);
  // Older panels still read the unscoped --radius token.
  root.style.setProperty("--radius", `${radiusBase}px`);

  const shadowStrength = Math.min(
    100,
    Math.max(0, config.shadowStrength ?? 50),
  );
  root.dataset.shadow = shadowStrength === 0 ? "none" : "on";
  if (shadowStrength === 0) {
    root.style.setProperty("--shadow", "none");
    root.style.setProperty("--shadow-canvas", "0 0 0 1px var(--hairline)");
    root.style.setProperty("--shadow-xs", "0 0 0 1px var(--hairline)");
    root.style.setProperty("--shadow-sm", "0 0 0 1px var(--hairline)");
    root.style.setProperty("--shadow-md", "0 0 0 1px var(--hairline-strong)");
    root.style.setProperty("--shadow-lg", "0 0 0 1px var(--hairline-strong)");
  } else {
    const scale = shadowStrength / 50;
    const clampAlpha = (base: number) =>
      Math.min(0.85, base * scale).toFixed(3);
    const rgb = isDark ? "0, 0, 0" : "15, 23, 42";
    const alpha = (
      0.04 +
      (shadowStrength / 100) * (isDark ? 0.3 : 0.16)
    ).toFixed(3);
    root.style.setProperty(
      "--shadow",
      isDark
        ? `0 14px 48px rgba(0, 0, 0, ${alpha})`
        : `0 14px 48px rgba(32, 32, 28, ${alpha})`,
    );
    const topGloss = isDark
      ? `, inset 0 1px 0 color-mix(in srgb, var(--text) 5%, transparent)`
      : "";
    root.style.setProperty(
      "--shadow-canvas",
      `0 2px 8px rgba(${rgb}, ${clampAlpha(isDark ? 0.28 : 0.04)}), 0 0 0 1px var(--hairline)${topGloss}`,
    );
    root.style.setProperty(
      "--shadow-xs",
      `0 1px 3px rgba(${rgb}, ${clampAlpha(isDark ? 0.26 : 0.05)}), 0 0 0 1px var(--hairline)${topGloss}`,
    );
    root.style.setProperty(
      "--shadow-sm",
      `0 4px 12px -2px rgba(${rgb}, ${clampAlpha(isDark ? 0.34 : 0.06)}), 0 1px 2px rgba(${rgb}, ${clampAlpha(isDark ? 0.2 : 0.03)}), 0 0 0 1px var(--hairline)${topGloss}`,
    );
    root.style.setProperty(
      "--shadow-md",
      `0 12px 32px -6px rgba(${rgb}, ${clampAlpha(isDark ? 0.46 : 0.12)}), 0 3px 8px -2px rgba(${rgb}, ${clampAlpha(isDark ? 0.28 : 0.05)}), 0 0 0 1px var(--hairline-strong)${topGloss}`,
    );
    root.style.setProperty(
      "--shadow-lg",
      `0 24px 56px -12px rgba(${rgb}, ${clampAlpha(isDark ? 0.58 : 0.18)}), 0 6px 16px -4px rgba(${rgb}, ${clampAlpha(isDark ? 0.36 : 0.07)}), 0 0 0 1px var(--hairline-strong)${topGloss}`,
    );
  }

  root.dataset.motion = config.motion ?? "full";

  root.style.colorScheme = isDark ? "dark" : "light";
}

/* Color conversion utilities */
function hexToHsv(hex: string): { h: number; s: number; v: number } {
  let cleanHex = hex.replace("#", "");
  if (cleanHex.length === 3) {
    cleanHex = cleanHex
      .split("")
      .map((c) => c + c)
      .join("");
  }
  const r = Number.parseInt(cleanHex.substring(0, 2), 16) / 255 || 0;
  const g = Number.parseInt(cleanHex.substring(2, 4), 16) / 255 || 0;
  const b = Number.parseInt(cleanHex.substring(4, 6), 16) / 255 || 0;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  const s = max === 0 ? 0 : d / max;
  const v = max;

  if (max !== min) {
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    v: Math.round(v * 100),
  };
}

function hsvToHex(h: number, s: number, v: number): string {
  const normH = (h % 360) / 60;
  const normS = Math.min(100, Math.max(0, s)) / 100;
  const normV = Math.min(100, Math.max(0, v)) / 100;

  const c = normV * normS;
  const x = c * (1 - Math.abs((normH % 2) - 1));
  const m = normV - c;

  let r = 0;
  let g = 0;
  let b = 0;

  if (normH >= 0 && normH < 1) {
    r = c;
    g = x;
  } else if (normH >= 1 && normH < 2) {
    r = x;
    g = c;
  } else if (normH >= 2 && normH < 3) {
    g = c;
    b = x;
  } else if (normH >= 3 && normH < 4) {
    g = x;
    b = c;
  } else if (normH >= 4 && normH < 5) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }

  const toHex = (n: number) => {
    const val = Math.round((n + m) * 255);
    return val.toString(16).padStart(2, "0").toUpperCase();
  };

  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/* ─── Interactive Color Picker Popover ─── */
function ColorPickerPopover({
  color,
  onChange,
  onClose,
}: {
  color: string;
  onChange: (hex: string) => void;
  onClose: () => void;
}) {
  const [hsv, setHsv] = useState(() => hexToHsv(color));
  const popoverRef = useRef<HTMLDivElement>(null);
  const svBoxRef = useRef<HTMLDivElement>(null);
  const isDraggingSV = useRef(false);
  const isDraggingHue = useRef(false);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  const updateSV = useCallback(
    (clientX: number, clientY: number) => {
      if (!svBoxRef.current) return;
      const rect = svBoxRef.current.getBoundingClientRect();
      const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
      const y = Math.max(0, Math.min(rect.height, clientY - rect.top));
      const s = Math.round((x / rect.width) * 100);
      const v = Math.round((1 - y / rect.height) * 100);
      const next = { ...hsv, s, v };
      setHsv(next);
      onChange(hsvToHex(next.h, next.s, next.v));
    },
    [hsv, onChange],
  );

  const updateHue = useCallback(
    (clientX: number, target: HTMLDivElement) => {
      const rect = target.getBoundingClientRect();
      const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
      const h = Math.round((x / rect.width) * 360);
      const next = { ...hsv, h };
      setHsv(next);
      onChange(hsvToHex(next.h, next.s, next.v));
    },
    [hsv, onChange],
  );

  return (
    <div className="color-picker-popover" ref={popoverRef}>
      {/* 2D Saturation / Value Gradient Canvas */}
      <div
        className="color-picker-sv"
        ref={svBoxRef}
        style={{
          backgroundColor: `hsl(${hsv.h}, 100%, 50%)`,
        }}
        onMouseDown={(e) => {
          isDraggingSV.current = true;
          updateSV(e.clientX, e.clientY);
          const handleMove = (moveEv: MouseEvent) => {
            if (isDraggingSV.current) updateSV(moveEv.clientX, moveEv.clientY);
          };
          const handleUp = () => {
            isDraggingSV.current = false;
            window.removeEventListener("mousemove", handleMove);
            window.removeEventListener("mouseup", handleUp);
          };
          window.addEventListener("mousemove", handleMove);
          window.addEventListener("mouseup", handleUp);
        }}
      >
        <div className="color-picker-sv-white" />
        <div className="color-picker-sv-black" />
        <div
          className="color-picker-sv-cursor"
          style={{
            left: `${hsv.s}%`,
            top: `${100 - hsv.v}%`,
          }}
        />
      </div>

      {/* Rainbow Hue Slider */}
      <div
        className="color-picker-hue"
        onMouseDown={(e) => {
          isDraggingHue.current = true;
          const target = e.currentTarget;
          updateHue(e.clientX, target);
          const handleMove = (moveEv: MouseEvent) => {
            if (isDraggingHue.current) updateHue(moveEv.clientX, target);
          };
          const handleUp = () => {
            isDraggingHue.current = false;
            window.removeEventListener("mousemove", handleMove);
            window.removeEventListener("mouseup", handleUp);
          };
          window.addEventListener("mousemove", handleMove);
          window.addEventListener("mouseup", handleUp);
        }}
      >
        <div
          className="color-picker-hue-thumb"
          style={{
            left: `${(hsv.h / 360) * 100}%`,
            backgroundColor: `hsl(${hsv.h}, 100%, 50%)`,
          }}
        />
      </div>

      {/* Quick Swatches & Hex Input */}
      <div className="color-picker-footer">
        <input
          type="text"
          className="color-picker-hex-input"
          value={color}
          maxLength={7}
          onChange={(e) => {
            const val = e.target.value;
            if (/^#[0-9A-Fa-f]{0,6}$/.test(val)) {
              onChange(val);
              if (val.length === 7) setHsv(hexToHsv(val));
            }
          }}
        />
        <div className="color-picker-swatches">
          {[
            "#FFFFFF",
            "#000000",
            "#0D0D0D",
            "#1E1E1E",
            "#2563EB",
            "#0EA5E9",
            "#10B981",
            "#F59E0B",
            "#EF4444",
          ].map((c) => (
            <button
              key={c}
              type="button"
              className="color-picker-swatch-mini"
              style={{ backgroundColor: c }}
              onClick={() => {
                onChange(c);
                setHsv(hexToHsv(c));
              }}
              title={c}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

/* ─── Unified Color Picker Row Component ─── */
function UnifiedColorPickerRow({
  label,
  description,
  color,
  onChange,
  isOpen,
  onToggle,
  onClose,
  onReset,
}: {
  label: string;
  description?: string;
  color: string;
  onChange: (hex: string) => void;
  isOpen: boolean;
  onToggle: () => void;
  onClose: () => void;
  onReset?: () => void;
}) {
  return (
    <div className="custom-row relative-anchor">
      <span className="custom-label">
        <span>{label}</span>
        {description && <small>{description}</small>}
      </span>
      <div className="custom-controls">
        <button
          type="button"
          className={`unified-color-btn ${isOpen ? "active" : ""}`}
          onClick={onToggle}
          title={`选择${label}`}
          aria-label={`选择${label}`}
        >
          <span
            className="unified-color-swatch"
            style={{ backgroundColor: color }}
          />
          <span className="unified-color-value">{color.toUpperCase()}</span>
          <svg
            className="unified-color-chevron"
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
        {isOpen && (
          <ColorPickerPopover
            color={color}
            onChange={onChange}
            onClose={onClose}
          />
        )}
        {onReset && (
          <button
            type="button"
            className="appearance-reset-inline"
            onClick={onReset}
            title="恢复自动计算"
          >
            自动
          </button>
        )}
      </div>
    </div>
  );
}

/* ─── Studio: restore actions grouped behind one disclosure ─── */
function RestoreMenu({
  onResetMode,
  onResetAll,
}: {
  onResetMode: () => void;
  onResetAll: () => void;
}) {
  const menuRef = useRef<HTMLDetailsElement>(null);
  const close = () => menuRef.current?.removeAttribute("open");
  return (
    <details className="settings-restore-menu" ref={menuRef}>
      <summary>
        <span>恢复</span>
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </summary>
      <div className="settings-restore-list" role="menu">
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onResetMode();
            close();
          }}
        >
          恢复当前模式颜色
        </button>
        <button
          type="button"
          role="menuitem"
          className="settings-danger-item"
          onClick={() => {
            onResetAll();
            close();
          }}
        >
          恢复全部默认
        </button>
      </div>
    </details>
  );
}

/* ─── Main AppearanceSettingsView Component ─── */
export function AppearanceSettingsView({
  theme,
  setTheme,
  config,
  onChangeConfig,
  section = "all",
  onOpenStudio,
  language = "zh-CN",
}: {
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  config: AppearanceConfig;
  onChangeConfig: (newConfig: AppearanceConfig) => void | Promise<void>;
  /** "basic" = theme/fonts/sizes, "studio" = theme editor, "all" = both. */
  section?: "basic" | "studio" | "all";
  /** Jumps to the Theme Studio tab (presets and colors live there). */
  onOpenStudio?: () => void;
  /** Language for the JSON import UI; other settings keep their existing copy. */
  language?: AppearanceLanguage;
}) {
  const [activePicker, setActivePicker] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [copiedNotification, setCopiedNotification] = useState(false);
  const [savedThemes, setSavedThemes] = useState<
    Record<string, AppearanceConfig>
  >(() => {
    if (typeof window === "undefined") return {};
    try {
      const saved = window.localStorage.getItem("tsunami_saved_themes");
      const parsed = saved ? JSON.parse(saved) : {};
      return isAppearanceObject(parsed)
        ? Object.fromEntries(
            Object.entries(parsed).map(([name, value]) => [
              name,
              normalizeAppearanceConfig(value),
            ]),
          )
        : {};
    } catch {
      return {};
    }
  });
  const [themeSaveNotice, setThemeSaveNotice] = useState<string | null>(null);
  const [paletteMode, setPaletteMode] = useState<AppearancePaletteMode>(
    theme === "dark" ||
      (theme === "system" &&
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches)
      ? "dark"
      : "light",
  );

  const [localUiFontSize, setLocalUiFontSize] = useState<string>(
    String(config.uiFontSize ?? 13),
  );
  const [localCodeFontSize, setLocalCodeFontSize] = useState<string>(
    String(config.codeFontSize ?? 13),
  );

  useEffect(() => {
    setLocalUiFontSize(String(config.uiFontSize ?? 13));
  }, [config.uiFontSize]);

  useEffect(() => {
    setLocalCodeFontSize(String(config.codeFontSize ?? 13));
  }, [config.codeFontSize]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        "tsunami_saved_themes",
        JSON.stringify(savedThemes),
      );
    } catch {
      // Ignore storage failures; the active theme still remains usable.
    }
  }, [savedThemes]);

  const isDark =
    theme === "dark" ||
    (theme === "system" &&
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);

  useEffect(() => {
    if (theme === "light" || theme === "dark") {
      setPaletteMode(theme);
    }
  }, [theme]);

  const currentMode: AppearancePaletteMode = isDark ? "dark" : "light";
  const currentBg = getAppearanceColor(config, currentMode, "background");
  const currentFg = getAppearanceColor(config, currentMode, "foreground");

  const paletteColor = (role: AppearanceColorRole) =>
    getAppearanceColor(config, paletteMode, role);
  const semanticColor = (role: AppearanceSemanticRole) =>
    getAppearanceSemanticColor(config, paletteMode, role);
  const syntaxColor = (role: AppearanceSyntaxRole) =>
    getAppearanceSyntaxColor(config, paletteMode, role);

  const updatePaletteColor = (
    role: AppearanceColorRole,
    color: string,
    mode: AppearancePaletteMode = paletteMode,
  ) => {
    const key = paletteFieldMap[mode][role];
    onChangeConfig({ ...config, [key]: color });
  };

  const updateSemanticColor = (
    role: AppearanceSemanticRole,
    color: string,
    mode: AppearancePaletteMode = paletteMode,
  ) => {
    const key = semanticFieldMap[mode][role];
    onChangeConfig({ ...config, [key]: color });
  };

  const updateSyntaxColor = (
    role: AppearanceSyntaxRole,
    color: string,
    mode: AppearancePaletteMode = paletteMode,
  ) => {
    const key = syntaxFieldMap[mode][role];
    onChangeConfig({ ...config, [key]: color });
  };

  const resetPaletteColor = (
    role: AppearanceColorRole,
    mode: AppearancePaletteMode = paletteMode,
  ) => {
    const key = paletteFieldMap[mode][role];
    const next = { ...config };
    delete next[key];
    onChangeConfig(next);
  };

  const resetSemanticColor = (
    role: AppearanceSemanticRole,
    mode: AppearancePaletteMode = paletteMode,
  ) => {
    const key = semanticFieldMap[mode][role];
    const next = { ...config };
    delete next[key];
    onChangeConfig(next);
  };

  const resetSyntaxColor = (
    role: AppearanceSyntaxRole,
    mode: AppearancePaletteMode = paletteMode,
  ) => {
    const key = syntaxFieldMap[mode][role];
    const next = { ...config };
    delete next[key];
    onChangeConfig(next);
  };

  const updateSetting = <K extends keyof AppearanceConfig>(
    key: K,
    val: AppearanceConfig[K],
  ) => {
    const next = { ...config, [key]: val };
    onChangeConfig(next);
  };

  const selectPreset = (presetKey: string) => {
    const lightPreset = LIGHT_THEME_PRESETS[presetKey];
    const darkPreset = DARK_THEME_PRESETS[presetKey];
    const legacy = THEME_PRESETS[presetKey];

    if (lightPreset) {
      const next: AppearanceConfig = {
        ...config,
        preset: presetKey,
        presetLight: presetKey,
        accent: lightPreset.accent,
        accentLight: lightPreset.accent,
        bgLight: lightPreset.bg,
        fgLight: lightPreset.fg,
        surfaceLight: lightPreset.surface,
        contrast: lightPreset.contrast,
      };
      if (theme === "dark") {
        setTheme("light");
      }
      onChangeConfig(next);
      return;
    }

    if (darkPreset) {
      const next: AppearanceConfig = {
        ...config,
        preset: presetKey,
        presetDark: presetKey,
        accent: darkPreset.accent,
        accentDark: darkPreset.accent,
        bgDark: darkPreset.bg,
        fgDark: darkPreset.fg,
        surfaceDark: darkPreset.surface,
        contrast: darkPreset.contrast,
      };
      if (theme === "light") {
        setTheme("dark");
      }
      onChangeConfig(next);
      return;
    }

    if (legacy) {
      const next: AppearanceConfig = {
        ...config,
        preset: presetKey,
        accent: legacy.accent,
        accentLight: legacy.accent,
        accentDark: legacy.accent,
        bgLight: legacy.bgLight,
        fgLight: legacy.fgLight,
        surfaceLight: legacy.surfaceLight,
        bgDark: legacy.bgDark,
        fgDark: legacy.fgDark,
        surfaceDark: legacy.surfaceDark,
        contrast: legacy.contrast,
      };
      onChangeConfig(next);
    }
  };

  const handleCopyTheme = () => {
    const json = JSON.stringify(
      {
        theme,
        config,
      },
      null,
      2,
    );
    void navigator.clipboard.writeText(json);
    setCopiedNotification(true);
    setTimeout(() => setCopiedNotification(false), 2000);
  };

  const handleImportTheme = () => {
    setImportOpen(true);
  };

  const importTheme = async (json: string) => {
    const imported = parseAppearanceThemeImport(json, language);
    await onChangeConfig(imported.config);
    if (imported.theme) setTheme(imported.theme);
  };

  const paletteRows: Array<{
    role: AppearanceColorRole;
    label: string;
    description: string;
  }> = [
    {
      role: "accent",
      label: "该模式强调色",
      description: "按钮、链接和活动状态的主色",
    },
    {
      role: "surface",
      label: "面板背景",
      description: "对话、设置和卡片的主要表面",
    },
    {
      role: "sidebar",
      label: "侧边栏背景",
      description: "项目列表、标题栏和导航区域",
    },
    {
      role: "surface2",
      label: "次级表面",
      description: "输入框、代码块和列表项背景",
    },
    {
      role: "surface3",
      label: "提升表面",
      description: "悬停、浮层和激活控件背景",
    },
    { role: "line", label: "边框颜色", description: "分割线和普通控件边框" },
    {
      role: "lineStrong",
      label: "强调边框",
      description: "重点区域和激活状态边框",
    },
    {
      role: "muted",
      label: "次要文字",
      description: "描述、辅助标签和说明文字",
    },
    { role: "soft", label: "弱化文字", description: "时间、占位和禁用文字" },
    {
      role: "selection",
      label: "选中背景",
      description: "文本和项目选中状态的底色",
    },
    { role: "hover", label: "悬停背景", description: "鼠标经过控件时的底色" },
    {
      role: "focus",
      label: "焦点环颜色",
      description: "键盘导航和输入聚焦提示",
    },
  ];

  const semanticRows: Array<{
    role: AppearanceSemanticRole;
    label: string;
    description: string;
  }> = [
    { role: "success", label: "成功", description: "完成、已连接和有效状态" },
    {
      role: "warning",
      label: "警告",
      description: "等待、风险和需要关注的状态",
    },
    { role: "danger", label: "错误", description: "失败、删除和危险操作" },
    { role: "info", label: "信息", description: "提示和辅助信息" },
  ];

  const contextRows: Array<{
    role: AppearanceSemanticRole;
    label: string;
  }> = [
    { role: "ctxSystem", label: "系统" },
    { role: "ctxUser", label: "用户" },
    { role: "ctxTool", label: "工具" },
    { role: "ctxAssistant", label: "助手" },
    { role: "ctxSummary", label: "摘要" },
    { role: "ctxSliding", label: "滑动窗口" },
  ];

  const syntaxRows: Array<{
    role: AppearanceSyntaxRole;
    label: string;
  }> = [
    { role: "keyword", label: "关键字" },
    { role: "type", label: "类型" },
    { role: "property", label: "属性" },
    { role: "string", label: "字符串" },
    { role: "number", label: "数字" },
  ];

  const resetAdvancedColors = () => {
    const next = { ...config };
    for (const { role } of paletteRows) {
      delete next[paletteFieldMap[paletteMode][role]];
    }
    for (const role of Object.keys(
      semanticFieldMap[paletteMode],
    ) as AppearanceSemanticRole[]) {
      delete next[semanticFieldMap[paletteMode][role]];
    }
    for (const role of Object.keys(
      syntaxFieldMap[paletteMode],
    ) as AppearanceSyntaxRole[]) {
      delete next[syntaxFieldMap[paletteMode][role]];
    }
    onChangeConfig(next);
  };

  const resetAllAppearance = () => {
    onChangeConfig({ ...DEFAULT_APPEARANCE_CONFIG });
    setActivePicker(null);
  };

  const saveCurrentTheme = () => {
    const name = (config.themeName ?? "").trim() || "我的主题";
    setSavedThemes((prev) => ({
      ...prev,
      [name]: { ...config, themeName: name },
    }));
    setThemeSaveNotice(`已保存“${name}”`);
    window.setTimeout(() => setThemeSaveNotice(null), 1800);
  };

  const applySavedTheme = (name: string) => {
    const saved = savedThemes[name];
    if (!saved) return;
    onChangeConfig(sanitizeAppearanceConfig(saved));
  };

  const removeSavedTheme = (name: string) => {
    setSavedThemes((prev) => {
      const next = { ...prev };
      delete next[name];
      return next;
    });
  };

  const showBasic = section !== "studio";
  const showStudio = section !== "basic";

  return (
    <div
      className={`appearance-settings-view${showStudio && !showBasic ? " theme-studio-page" : ""}`}
    >
      {showBasic && (
        <>
          <div className="appearance-section">
            <div className="appearance-section-head">
              <h2 className="appearance-subtitle">主题</h2>
              <p className="appearance-section-hint">
                选择界面的明暗模式；配色、字体与密度在“主题编辑器”中微调。
              </p>
            </div>

            {/* ─── 3 Theme Preview Cards (System, Light, Dark) ─── */}
            <div className="theme-cards-row">
              {/* System Card */}
              <button
                type="button"
                className={`theme-card system ${theme === "system" ? "selected" : ""}`}
                onClick={() => setTheme("system")}
                aria-label="跟随系统主题"
                aria-pressed={theme === "system"}
              >
                <div className="theme-card-preview system-preview">
                  <div className="mockup-window system-mockup">
                    <div className="mockup-half light-half">
                      <div className="mockup-header" />
                      <div className="mockup-body">
                        <div className="mockup-sidebar" />
                        <div className="mockup-lines">
                          <div className="mockup-line" />
                          <div className="mockup-line short" />
                          <div className="mockup-line medium" />
                        </div>
                      </div>
                    </div>
                    <div className="mockup-half dark-half">
                      <div className="mockup-header" />
                      <div className="mockup-body">
                        <div className="mockup-sidebar" />
                        <div className="mockup-lines">
                          <div className="mockup-line" />
                          <div className="mockup-line short" />
                          <div className="mockup-line medium" />
                        </div>
                      </div>
                    </div>
                  </div>
                  <span className="theme-card-check" aria-hidden="true">
                    ✓
                  </span>
                </div>
                <span className="theme-card-label">系统</span>
              </button>

              {/* Light Card */}
              <button
                type="button"
                className={`theme-card light ${theme === "light" ? "selected" : ""}`}
                onClick={() => setTheme("light")}
                aria-label="浅色主题"
                aria-pressed={theme === "light"}
              >
                <div className="theme-card-preview light-preview">
                  <div className="mockup-window light-mockup">
                    <div className="mockup-header" />
                    <div className="mockup-body">
                      <div className="mockup-sidebar" />
                      <div className="mockup-lines">
                        <div className="mockup-line" />
                        <div className="mockup-line short" />
                        <div className="mockup-line medium" />
                        <div className="mockup-line" />
                      </div>
                    </div>
                  </div>
                  <span className="theme-card-check" aria-hidden="true">
                    ✓
                  </span>
                </div>
                <span className="theme-card-label">浅色</span>
              </button>

              {/* Dark Card */}
              <button
                type="button"
                className={`theme-card dark ${theme === "dark" ? "selected" : ""}`}
                onClick={() => setTheme("dark")}
                aria-label="深色主题"
                aria-pressed={theme === "dark"}
              >
                <div className="theme-card-preview dark-preview">
                  <div className="mockup-window dark-mockup">
                    <div className="mockup-header" />
                    <div className="mockup-body">
                      <div className="mockup-sidebar" />
                      <div className="mockup-lines">
                        <div className="mockup-line" />
                        <div className="mockup-line short" />
                        <div className="mockup-line medium" />
                        <div className="mockup-line" />
                      </div>
                    </div>
                  </div>
                  <span className="theme-card-check" aria-hidden="true">
                    ✓
                  </span>
                </div>
                <span className="theme-card-label">深色</span>
              </button>
            </div>

            {/* ─── Code Diff Preview Box ─── */}
            <p className="theme-diff-preview-caption">
              {language === "zh-CN"
                ? "代码与差异预览"
                : "Code and diff preview"}
            </p>
            <div className="theme-diff-preview-box">
              <div className="diff-panes-container">
                {/* Left Pane (Old / Baseline) */}
                <div className="diff-pane deleted-pane">
                  <div className="diff-line">
                    <span className="diff-line-num">1</span>
                    <span className="diff-code">
                      <span className="syn-kw">const</span> themePreview:{" "}
                      <span className="syn-type">ThemeConfig</span> = &#123;
                    </span>
                  </div>
                  <div className="diff-line is-deleted">
                    <span className="diff-line-num">2</span>
                    <span className="diff-code">
                      &nbsp;&nbsp;<span className="syn-prop">surface</span>:{" "}
                      <span className="syn-str">"sidebar"</span>,
                    </span>
                  </div>
                  <div className="diff-line is-deleted">
                    <span className="diff-line-num">3</span>
                    <span className="diff-code">
                      &nbsp;&nbsp;<span className="syn-prop">accent</span>:{" "}
                      <span className="syn-str">"#2563eb"</span>,
                    </span>
                  </div>
                  <div className="diff-line is-deleted">
                    <span className="diff-line-num">4</span>
                    <span className="diff-code">
                      &nbsp;&nbsp;<span className="syn-prop">contrast</span>:{" "}
                      <span className="syn-num">42</span>,
                    </span>
                  </div>
                  <div className="diff-line">
                    <span className="diff-line-num">5</span>
                    <span className="diff-code">&#125;;</span>
                  </div>
                </div>

                {/* Right Pane (Current Custom Settings) */}
                <div className="diff-pane added-pane">
                  <div className="diff-line">
                    <span className="diff-line-num">1</span>
                    <span className="diff-code">
                      <span className="syn-kw">const</span> themePreview:{" "}
                      <span className="syn-type">ThemeConfig</span> = &#123;
                    </span>
                  </div>
                  <div className="diff-line is-added">
                    <span className="diff-line-num">2</span>
                    <span className="diff-code">
                      &nbsp;&nbsp;<span className="syn-prop">surface</span>:{" "}
                      <span className="syn-str">"sidebar-elevated"</span>,
                    </span>
                  </div>
                  <div className="diff-line is-added">
                    <span className="diff-line-num">3</span>
                    <span className="diff-code">
                      &nbsp;&nbsp;<span className="syn-prop">accent</span>:{" "}
                      <span className="syn-str">"{config.accent}"</span>,
                    </span>
                  </div>
                  <div className="diff-line is-added">
                    <span className="diff-line-num">4</span>
                    <span className="diff-code">
                      &nbsp;&nbsp;<span className="syn-prop">contrast</span>:{" "}
                      <span className="syn-num">{config.contrast}</span>,
                    </span>
                  </div>
                  <div className="diff-line">
                    <span className="diff-line-num">5</span>
                    <span className="diff-code">&#125;;</span>
                  </div>
                </div>
              </div>
              {/* Scrollbar footer */}
              <div className="diff-scrollbar-track">
                <span className="diff-scroll-arrow left" aria-hidden="true">
                  <svg
                    width="10"
                    height="10"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="15 18 9 12 15 6" />
                  </svg>
                </span>
                <div className="diff-scroll-thumb" />
                <span className="diff-scroll-arrow right" aria-hidden="true">
                  <svg
                    width="10"
                    height="10"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </span>
              </div>
            </div>

            {/* ─── Detailed Customization Form Table / Card ─── */}
            <div className="appearance-custom-card">
              <div className="custom-row">
                <span className="custom-label">主题与配色</span>
                <div className="custom-controls">
                  <span
                    className="preset-preview-pill"
                    style={{ background: currentBg, color: currentFg }}
                    title="当前主题"
                  >
                    <span
                      className="preset-preview-accent-dot"
                      style={{
                        background: getAppearanceColor(
                          config,
                          currentMode,
                          "accent",
                        ),
                      }}
                    />
                    Aa
                  </span>
                  {onOpenStudio && (
                    <button
                      type="button"
                      className="custom-action-btn"
                      onClick={onOpenStudio}
                    >
                      在主题编辑器中调整
                    </button>
                  )}
                </div>
              </div>

              {/* Row 5: UI Font */}
              <div className="custom-row">
                <span className="custom-label">UI 字体</span>
                <div className="custom-controls">
                  <Select
                    value={config.uiFont}
                    onChange={(next) => updateSetting("uiFont", next)}
                    aria-label="UI 字体系列"
                  >
                    <option value="system">系统默认</option>
                    <option value="Segoe UI">Segoe UI</option>
                    <option value="Inter">Inter</option>
                    <option value="PingFang SC">PingFang SC</option>
                    <option value="Microsoft YaHei">Microsoft YaHei</option>
                    <option value="Roboto">Roboto</option>
                  </Select>
                  <Select
                    className="font-weight-select"
                    value={config.uiFontWeight}
                    onChange={(next) => updateSetting("uiFontWeight", next)}
                    aria-label="UI 字体粗细"
                  >
                    <option value="400">常规</option>
                    <option value="500">中等</option>
                    <option value="600">半粗</option>
                    <option value="700">粗体</option>
                  </Select>
                </div>
              </div>

              {/* Row 6: Content Font */}
              <div className="custom-row">
                <span className="custom-label">内容字体</span>
                <div className="custom-controls">
                  <Select
                    value={config.contentFont}
                    onChange={(next) => updateSetting("contentFont", next)}
                    aria-label="内容字体系列"
                  >
                    <option value="same">与界面字体相同</option>
                    <option value="system">系统默认</option>
                    <option value="Georgia">Georgia</option>
                    <option value="Noto Serif SC">Noto Serif SC</option>
                    <option value="Inter">Inter</option>
                  </Select>
                  <Select
                    className="font-weight-select"
                    value={config.contentFontWeight}
                    onChange={(next) =>
                      updateSetting("contentFontWeight", next)
                    }
                    aria-label="内容字体粗细"
                  >
                    <option value="400">常规</option>
                    <option value="500">中等</option>
                    <option value="600">半粗</option>
                  </Select>
                </div>
              </div>

              {/* Row 7: Code Font */}
              <div className="custom-row">
                <span className="custom-label">代码字体</span>
                <div className="custom-controls">
                  <Select
                    value={config.codeFont}
                    onChange={(next) => updateSetting("codeFont", next)}
                    aria-label="代码字体系列"
                  >
                    <option value="system">系统默认</option>
                    <option value="Consolas">Consolas</option>
                    <option value="JetBrains Mono">JetBrains Mono</option>
                    <option value="Fira Code">Fira Code</option>
                    <option value="Cascadia Code">Cascadia Code</option>
                    <option value="Source Code Pro">Source Code Pro</option>
                  </Select>
                  <Select
                    className="font-weight-select"
                    value={config.codeFontWeight}
                    onChange={(next) => updateSetting("codeFontWeight", next)}
                    aria-label="代码字体粗细"
                  >
                    <option value="400">常规</option>
                    <option value="500">中等</option>
                    <option value="600">半粗</option>
                  </Select>
                </div>
              </div>

              {/* Row 8: Contrast */}
              <div className="custom-row">
                <span className="custom-label">对比度</span>
                <div className="custom-controls contrast-control">
                  <Slider
                    layout="inline"
                    className="contrast-slider-field"
                    min={10}
                    max={90}
                    step={1}
                    value={config.contrast}
                    defaultMarker={DEFAULT_APPEARANCE_CONFIG.contrast}
                    valueText={config.contrast}
                    resetLabel="重置对比度"
                    aria-label="对比度滑块"
                    onChange={(next) => updateSetting("contrast", next)}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* ─── Font Size & Display Section (Matching User's Screenshot) ─── */}
          <div className="appearance-section">
            <div className="appearance-section-head">
              <h2 className="appearance-subtitle">字号与差异</h2>
              <p className="appearance-section-hint">
                界面与代码字号即时生效；差异标记决定变更用颜色还是 +/-
                符号表示。
              </p>
            </div>
            <div className="appearance-custom-card">
              {/* Row 1: UI 字号 */}
              <div className="settings-feature-row">
                <div className="settings-feature-info">
                  <div className="settings-feature-title">UI 字号</div>
                  <div className="settings-feature-desc">
                    调整界面使用的基准字号
                  </div>
                </div>
                <div className="font-size-control">
                  <input
                    type="number"
                    min={10}
                    max={24}
                    className="font-size-input"
                    value={localUiFontSize}
                    onChange={(e) => {
                      setLocalUiFontSize(e.target.value);
                      const val = Number.parseInt(e.target.value, 10);
                      if (!Number.isNaN(val) && val >= 10 && val <= 24) {
                        updateSetting("uiFontSize", val);
                      }
                    }}
                    onBlur={() => {
                      const val = Number.parseInt(localUiFontSize, 10);
                      if (Number.isNaN(val) || val < 10) {
                        setLocalUiFontSize("10");
                        updateSetting("uiFontSize", 10);
                      } else if (val > 24) {
                        setLocalUiFontSize("24");
                        updateSetting("uiFontSize", 24);
                      } else {
                        updateSetting("uiFontSize", val);
                      }
                    }}
                    aria-label="UI 字号"
                  />
                  <span className="font-size-unit">px</span>
                </div>
              </div>

              {/* Row 2: 代码字体大小 */}
              <div className="settings-feature-row">
                <div className="settings-feature-info">
                  <div className="settings-feature-title">代码字体大小</div>
                  <div className="settings-feature-desc">
                    调整聊天和差异视图中代码使用的基础字号
                  </div>
                </div>
                <div className="font-size-control">
                  <input
                    type="number"
                    min={9}
                    max={24}
                    className="font-size-input"
                    value={localCodeFontSize}
                    onChange={(e) => {
                      setLocalCodeFontSize(e.target.value);
                      const val = Number.parseInt(e.target.value, 10);
                      if (!Number.isNaN(val) && val >= 9 && val <= 24) {
                        updateSetting("codeFontSize", val);
                      }
                    }}
                    onBlur={() => {
                      const val = Number.parseInt(localCodeFontSize, 10);
                      if (Number.isNaN(val) || val < 9) {
                        setLocalCodeFontSize("9");
                        updateSetting("codeFontSize", 9);
                      } else if (val > 24) {
                        setLocalCodeFontSize("24");
                        updateSetting("codeFontSize", 24);
                      } else {
                        updateSetting("codeFontSize", val);
                      }
                    }}
                    aria-label="代码字体大小"
                  />
                  <span className="font-size-unit">px</span>
                </div>
              </div>

              {/* Row 3: 差异标记 */}
              <div className="settings-feature-row">
                <div className="settings-feature-info">
                  <div className="settings-feature-title">差异标记</div>
                  <div className="settings-feature-desc">
                    使用颜色或 +/- 标记显示更改
                  </div>
                </div>
                <div
                  className="diff-marker-segment"
                  role="group"
                  aria-label="差异标记"
                >
                  <button
                    type="button"
                    className={`diff-marker-btn ${(config.diffMarker ?? "color") === "color" ? "active" : ""}`}
                    onClick={() => updateSetting("diffMarker", "color")}
                  >
                    颜色
                  </button>
                  <button
                    type="button"
                    className={`diff-marker-btn ${(config.diffMarker ?? "color") === "symbols" ? "active" : ""}`}
                    onClick={() => updateSetting("diffMarker", "symbols")}
                  >
                    +/-
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {showStudio && (
        <div className="theme-studio-layout">
          <section
            className="appearance-advanced-section theme-studio-controls"
            aria-labelledby="appearance-studio-title"
          >
            <div className="appearance-advanced-heading">
              <div className="appearance-advanced-intro">
                <h2
                  id="appearance-studio-title"
                  className="appearance-subtitle"
                >
                  配色与排版
                </h2>
                <p className="appearance-advanced-hint">
                  精细调整颜色层级、字体排版、界面密度和代码视图，所有修改会即时应用。
                </p>
              </div>
              <div
                className="appearance-mode-switch"
                role="group"
                aria-label="编辑主题模式"
              >
                <button
                  type="button"
                  className={paletteMode === "light" ? "active" : ""}
                  onClick={() => setPaletteMode("light")}
                >
                  浅色
                </button>
                <button
                  type="button"
                  className={paletteMode === "dark" ? "active" : ""}
                  onClick={() => setPaletteMode("dark")}
                >
                  深色
                </button>
              </div>
            </div>

            <div className="appearance-advanced-toolbar theme-studio-name-bar">
              <label className="appearance-theme-name-field">
                <span className="settings-field-label">主题名称</span>
                <input
                  type="text"
                  className="appearance-text-input"
                  value={config.themeName ?? ""}
                  maxLength={48}
                  onChange={(e) => updateSetting("themeName", e.target.value)}
                  placeholder="我的主题"
                  aria-label="主题名称"
                />
              </label>
              <div className="theme-studio-name-actions">
                <button
                  type="button"
                  className="settings-primary-action"
                  onClick={saveCurrentTheme}
                >
                  保存主题
                </button>
                <RestoreMenu
                  onResetMode={resetAdvancedColors}
                  onResetAll={resetAllAppearance}
                />
              </div>
            </div>
            {themeSaveNotice && (
              <div className="appearance-save-notice" role="status">
                {themeSaveNotice}
              </div>
            )}

            <div className="theme-preset-gallery-head">
              <h3>预设主题</h3>
              <div className="appearance-toolbar-actions">
                <button
                  type="button"
                  className="settings-secondary-action"
                  onClick={handleImportTheme}
                >
                  {language === "en-US" ? "Import" : "导入"}
                </button>
                <button
                  type="button"
                  className="settings-secondary-action"
                  onClick={handleCopyTheme}
                >
                  {copiedNotification ? "已复制" : "复制主题"}
                </button>
              </div>
            </div>
            {(["light", "dark"] as const).map((mode) => {
              const presets =
                mode === "light" ? LIGHT_THEME_PRESETS : DARK_THEME_PRESETS;
              const activeKey =
                mode === "light"
                  ? config.presetLight || "tsunami-light"
                  : config.presetDark || "tsunami-dark";
              return (
                <div key={mode} className="theme-preset-group">
                  <span className="theme-preset-group-label">
                    {mode === "light" ? "浅色" : "深色"}
                  </span>
                  <div className="theme-preset-grid" role="radiogroup">
                    {Object.entries(presets).map(([key, item]) => (
                      <button
                        key={key}
                        type="button"
                        role="radio"
                        aria-checked={activeKey === key}
                        className={`theme-preset-card${activeKey === key ? " active" : ""}`}
                        onClick={() => {
                          selectPreset(key);
                          setPaletteMode(mode);
                        }}
                        title={item.description}
                      >
                        <span
                          className="theme-preset-swatch"
                          style={{ background: item.bg, color: item.fg }}
                        >
                          <span
                            className="theme-preset-swatch-surface"
                            style={{ background: item.surface }}
                          />
                          <span
                            className="theme-preset-swatch-accent"
                            style={{ background: item.accent }}
                          />
                          <span className="theme-preset-swatch-aa">Aa</span>
                        </span>
                        <span className="theme-preset-name">{item.name}</span>
                        {activeKey === key && (
                          <span
                            className="theme-preset-check"
                            aria-hidden="true"
                          >
                            ✓
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}

            {Object.keys(savedThemes).length > 0 && (
              <details className="appearance-advanced-card appearance-saved-themes">
                <summary>已保存主题</summary>
                <div className="appearance-saved-theme-list">
                  {Object.keys(savedThemes).map((name) => (
                    <div className="appearance-saved-theme-row" key={name}>
                      <button
                        type="button"
                        className="appearance-saved-theme-name"
                        onClick={() => applySavedTheme(name)}
                      >
                        {name}
                      </button>
                      <button
                        type="button"
                        className="appearance-reset-inline"
                        onClick={() => removeSavedTheme(name)}
                        aria-label={`删除主题 ${name}`}
                      >
                        删除
                      </button>
                    </div>
                  ))}
                </div>
              </details>
            )}

            <details className="appearance-advanced-card" open>
              <summary>颜色角色</summary>
              <p className="appearance-advanced-description">
                当前编辑：{paletteMode === "dark" ? "深色主题" : "浅色主题"}
                。点击“自动”可恢复由背景、前景和对比度推导的颜色。
              </p>
              <div className="appearance-color-grid">
                {paletteRows.map((item) => {
                  const pickerId = `palette-${paletteMode}-${item.role}`;
                  return (
                    <UnifiedColorPickerRow
                      key={item.role}
                      label={item.label}
                      description={item.description}
                      color={paletteColor(item.role)}
                      onChange={(hex) => updatePaletteColor(item.role, hex)}
                      isOpen={activePicker === pickerId}
                      onToggle={() =>
                        setActivePicker((prev) =>
                          prev === pickerId ? null : pickerId,
                        )
                      }
                      onClose={() => setActivePicker(null)}
                      onReset={() => resetPaletteColor(item.role)}
                    />
                  );
                })}
              </div>
            </details>

            <details className="appearance-advanced-card">
              <summary>状态颜色</summary>
              <p className="appearance-advanced-description">
                为成功、警告、错误和信息状态设置独立颜色，避免所有状态都依赖强调色。
              </p>
              <div className="appearance-color-grid">
                {semanticRows.map((item) => {
                  const pickerId = `semantic-${paletteMode}-${item.role}`;
                  return (
                    <UnifiedColorPickerRow
                      key={item.role}
                      label={item.label}
                      description={item.description}
                      color={semanticColor(item.role)}
                      onChange={(hex) => updateSemanticColor(item.role, hex)}
                      isOpen={activePicker === pickerId}
                      onToggle={() =>
                        setActivePicker((prev) =>
                          prev === pickerId ? null : pickerId,
                        )
                      }
                      onClose={() => setActivePicker(null)}
                      onReset={() => resetSemanticColor(item.role)}
                    />
                  );
                })}
              </div>
            </details>

            <details className="appearance-advanced-card">
              <summary>上下文和差异视图</summary>
              <p className="appearance-advanced-description">
                调整上下文统计图、差异标记和代码变更的颜色，不改变代码内容本身。
              </p>
              <div className="appearance-color-grid">
                {contextRows.map((item) => {
                  const pickerId = `context-${paletteMode}-${item.role}`;
                  return (
                    <UnifiedColorPickerRow
                      key={item.role}
                      label={item.label}
                      color={semanticColor(item.role)}
                      onChange={(hex) => updateSemanticColor(item.role, hex)}
                      isOpen={activePicker === pickerId}
                      onToggle={() =>
                        setActivePicker((prev) =>
                          prev === pickerId ? null : pickerId,
                        )
                      }
                      onClose={() => setActivePicker(null)}
                      onReset={() => resetSemanticColor(item.role)}
                    />
                  );
                })}
                {(["diffAdded", "diffDeleted", "diffHunk"] as const).map(
                  (role) => {
                    const labels: Record<typeof role, string> = {
                      diffAdded: "新增代码",
                      diffDeleted: "删除代码",
                      diffHunk: "差异标题",
                    };
                    const pickerId = `context-${paletteMode}-${role}`;
                    return (
                      <UnifiedColorPickerRow
                        key={role}
                        label={labels[role]}
                        color={semanticColor(role)}
                        onChange={(hex) => updateSemanticColor(role, hex)}
                        isOpen={activePicker === pickerId}
                        onToggle={() =>
                          setActivePicker((prev) =>
                            prev === pickerId ? null : pickerId,
                          )
                        }
                        onClose={() => setActivePicker(null)}
                        onReset={() => resetSemanticColor(role)}
                      />
                    );
                  },
                )}
              </div>
            </details>

            <details className="appearance-advanced-card">
              <summary>语法高亮</summary>
              <p className="appearance-advanced-description">
                自定义主题预览和差异视图中的关键字、类型、属性、字符串与数字颜色。
              </p>
              <div className="appearance-color-grid">
                {syntaxRows.map((item) => {
                  const pickerId = `syntax-${paletteMode}-${item.role}`;
                  return (
                    <UnifiedColorPickerRow
                      key={item.role}
                      label={item.label}
                      color={syntaxColor(item.role)}
                      onChange={(hex) => updateSyntaxColor(item.role, hex)}
                      isOpen={activePicker === pickerId}
                      onToggle={() =>
                        setActivePicker((prev) =>
                          prev === pickerId ? null : pickerId,
                        )
                      }
                      onClose={() => setActivePicker(null)}
                      onReset={() => resetSyntaxColor(item.role)}
                    />
                  );
                })}
              </div>
            </details>

            <details className="appearance-advanced-card">
              <summary>字体与排版</summary>
              <p className="appearance-advanced-description">
                行高和字间距会分别作用于界面文字、消息内容和代码区域。
              </p>
              <div className="appearance-option-grid">
                <div className="appearance-option">
                  <Slider
                    label="UI 行高"
                    min={1.1}
                    max={2}
                    step={0.05}
                    value={config.uiLineHeight ?? 1.45}
                    defaultMarker={1.45}
                    valueText={(config.uiLineHeight ?? 1.45).toFixed(2)}
                    resetLabel="重置 UI 行高"
                    aria-label="UI 行高"
                    onChange={(next) => updateSetting("uiLineHeight", next)}
                  />
                </div>
                <div className="appearance-option">
                  <Slider
                    label="内容行高"
                    min={1.2}
                    max={2.2}
                    step={0.05}
                    value={config.contentLineHeight ?? 1.68}
                    defaultMarker={1.68}
                    valueText={(config.contentLineHeight ?? 1.68).toFixed(2)}
                    resetLabel="重置内容行高"
                    aria-label="内容行高"
                    onChange={(next) =>
                      updateSetting("contentLineHeight", next)
                    }
                  />
                </div>
                <div className="appearance-option">
                  <Slider
                    label="代码行高"
                    min={1.1}
                    max={2}
                    step={0.05}
                    value={config.codeLineHeight ?? 1.55}
                    defaultMarker={1.55}
                    valueText={(config.codeLineHeight ?? 1.55).toFixed(2)}
                    resetLabel="重置代码行高"
                    aria-label="代码行高"
                    onChange={(next) => updateSetting("codeLineHeight", next)}
                  />
                </div>
                <div className="appearance-option">
                  <Slider
                    label="UI 字间距"
                    min={-0.5}
                    max={1.5}
                    step={0.1}
                    value={config.uiLetterSpacing ?? 0}
                    defaultMarker={0}
                    valueText={`${(config.uiLetterSpacing ?? 0).toFixed(1)}px`}
                    resetLabel="重置 UI 字间距"
                    aria-label="UI 字间距"
                    onChange={(next) => updateSetting("uiLetterSpacing", next)}
                  />
                </div>
                <div className="appearance-option">
                  <Slider
                    label="内容字间距"
                    min={-0.5}
                    max={1.5}
                    step={0.1}
                    value={config.contentLetterSpacing ?? 0}
                    defaultMarker={0}
                    valueText={`${(config.contentLetterSpacing ?? 0).toFixed(1)}px`}
                    resetLabel="重置内容字间距"
                    aria-label="内容字间距"
                    onChange={(next) =>
                      updateSetting("contentLetterSpacing", next)
                    }
                  />
                </div>
                <div className="appearance-option">
                  <Slider
                    label="代码字间距"
                    min={-0.5}
                    max={1.5}
                    step={0.1}
                    value={config.codeLetterSpacing ?? 0}
                    defaultMarker={0}
                    valueText={`${(config.codeLetterSpacing ?? 0).toFixed(1)}px`}
                    resetLabel="重置代码字间距"
                    aria-label="代码字间距"
                    onChange={(next) =>
                      updateSetting("codeLetterSpacing", next)
                    }
                  />
                </div>
              </div>
              <div className="appearance-switch-row">
                <div className="appearance-switch-copy">
                  <strong>启用代码连字</strong>
                  <small>
                    JetBrains Mono、Fira Code 等支持连字的等宽字体生效
                  </small>
                </div>
                <Switch
                  checked={config.codeLigatures !== false}
                  onChange={(checked) =>
                    updateSetting("codeLigatures", checked)
                  }
                  aria-label="启用代码连字"
                />
              </div>
            </details>

            <details className="appearance-advanced-card">
              <summary>界面密度、圆角和动效</summary>
              <div className="appearance-select-grid">
                <label className="appearance-option">
                  <span>界面密度</span>
                  <Select
                    value={config.density ?? "comfortable"}
                    onChange={(next) =>
                      updateSetting(
                        "density",
                        next as AppearanceConfig["density"],
                      )
                    }
                  >
                    <option value="compact">紧凑</option>
                    <option value="comfortable">标准</option>
                    <option value="spacious">宽松</option>
                  </Select>
                </label>
                <label className="appearance-option">
                  <span>圆角风格</span>
                  <Select
                    value={config.cornerRadius ?? "medium"}
                    onChange={(next) =>
                      updateSetting(
                        "cornerRadius",
                        next as AppearanceConfig["cornerRadius"],
                      )
                    }
                  >
                    <option value="sharp">锐利</option>
                    <option value="small">小圆角</option>
                    <option value="medium">标准</option>
                    <option value="large">大圆角</option>
                  </Select>
                </label>
                <label className="appearance-option">
                  <span>动效</span>
                  <Select
                    value={config.motion ?? "full"}
                    onChange={(next) =>
                      updateSetting(
                        "motion",
                        next as AppearanceConfig["motion"],
                      )
                    }
                  >
                    <option value="full">完整动效</option>
                    <option value="reduced">减少动效</option>
                    <option value="off">关闭动效</option>
                  </Select>
                </label>
                <div className="appearance-option appearance-option-slider-align">
                  <Slider
                    label="阴影强度"
                    min={0}
                    max={100}
                    step={5}
                    value={config.shadowStrength ?? 50}
                    defaultMarker={50}
                    valueText={`${config.shadowStrength ?? 50}%`}
                    resetLabel="重置阴影强度"
                    aria-label="阴影强度"
                    onChange={(next) => updateSetting("shadowStrength", next)}
                  />
                </div>
              </div>
            </details>
          </section>
          <ThemeStudioPreview mode={paletteMode} config={config} />
        </div>
      )}
      {importOpen && (
        <AppearanceThemeImportDialog
          language={language}
          onClose={() => setImportOpen(false)}
          onImport={importTheme}
        />
      )}
    </div>
  );
}

/**
 * Live preview for the theme studio. It renders with the same CSS variables
 * the app uses, so every edit shows up here immediately. The tokens for the
 * mode being edited are applied inline to the preview window, so editing the
 * light palette while the app runs in dark still previews light. The
 * `data-theme-preview` attribute marks the scope for stylesheet rules.
 */
function ThemeStudioPreview({
  mode,
  config,
}: {
  mode: AppearancePaletteMode;
  config: AppearanceConfig;
}) {
  const isDark = mode === "dark";
  const color = (role: AppearanceColorRole) =>
    getAppearanceColor(config, mode, role);
  const semantic = (role: AppearanceSemanticRole) =>
    getAppearanceSemanticColor(config, mode, role);
  const syntax = (role: AppearanceSyntaxRole) =>
    getAppearanceSyntaxColor(config, mode, role);
  const accent = color("accent");
  const [radiusSm, radiusMd, radiusLg, radiusBase] =
    RADIUS_SCALES[config.cornerRadius ?? "medium"];
  const previewVariables = {
    "--bg": color("background"),
    "--text": color("foreground"),
    "--sidebar": color("sidebar"),
    "--surface-1": color("surface"),
    "--surface-2": color("surface2"),
    "--surface-3": color("surface3"),
    "--line": color("line"),
    "--line-strong": color("lineStrong"),
    "--muted": color("muted"),
    "--soft": color("soft"),
    "--accent": accent,
    "--accent-strong": isDark
      ? adjustBrightness(accent, 15)
      : adjustBrightness(accent, -15),
    "--accent-soft": withAlpha(accent, isDark ? "2c" : "18"),
    "--on-accent": getContrastColor(accent),
    "--success": semantic("success"),
    "--warning": semantic("warning"),
    "--danger": semantic("danger"),
    "--info": semantic("info"),
    "--diff-add": semantic("diffAdded"),
    "--diff-delete": semantic("diffDeleted"),
    "--radius-sm": `${radiusSm}px`,
    "--radius-md": `${radiusMd}px`,
    "--radius-lg": `${radiusLg}px`,
    "--radius": `${radiusBase}px`,
    "--line-height-content": String(config.contentLineHeight ?? 1.6),
  } as CSSProperties;
  return (
    <aside
      className="theme-studio-preview"
      aria-label={mode === "dark" ? "深色主题预览" : "浅色主题预览"}
      data-theme-preview={mode}
    >
      <div className="theme-studio-preview-label">
        实时预览 · {mode === "dark" ? "深色" : "浅色"}
      </div>
      <div
        className="tsp-window"
        aria-hidden="true"
        data-theme={mode}
        style={previewVariables}
      >
        <div className="tsp-titlebar">
          <span className="tsp-brand">TSUNAMI</span>
          <span className="tsp-crumb">项目 / 会话</span>
        </div>
        <div className="tsp-body">
          <div className="tsp-sidebar">
            <div className="tsp-side-item active">当前会话</div>
            <div className="tsp-side-item">重构登录流程</div>
            <div className="tsp-side-item">修复测试</div>
          </div>
          <div className="tsp-main">
            <div className="tsp-user">帮我检查 auth 模块的错误处理</div>
            <p className="tsp-text">
              我读了 <code>auth.ts</code>，发现两处未捕获的异常：
            </p>
            <pre className="tsp-code">
              <span
                className="hljs-keyword"
                style={{ color: syntax("keyword") }}
              >
                const
              </span>{" "}
              token ={" "}
              <span className="hljs-title" style={{ color: syntax("type") }}>
                verify
              </span>
              (
              <span className="hljs-string" style={{ color: syntax("string") }}>
                "jwt"
              </span>
              );{"\n"}
              <span
                className="hljs-comment"
                style={{ color: color("soft"), fontStyle: "italic" }}
              >
                // 缺少 try/catch
              </span>
            </pre>
            <div className="tsp-tool">
              <span className="tsp-dot ok" />
              <span>read_file</span>
              <span className="tsp-dur">{formatDuration(320)}</span>
            </div>
            <div className="tsp-tool">
              <span className="tsp-dot fail" />
              <span>run_tests</span>
              <span className="tsp-dur">{formatDuration(4_100)}</span>
            </div>
            <div className="tsp-diff">
              <div className="tsp-diff-del">- return verify(token);</div>
              <div className="tsp-diff-add">
                + try {"{"} return verify(token); {"}"}
              </div>
            </div>
            <div className="tsp-composer">
              <span>描述要完成的工作…</span>
              <span className="tsp-send">发送</span>
            </div>
          </div>
        </div>
      </div>
      <p className="theme-studio-preview-note">
        预览按上方所选模式渲染（含语法与差异色）；切换"浅色/深色"可编辑另一套配色。
      </p>
    </aside>
  );
}
