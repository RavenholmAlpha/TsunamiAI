import { useCallback, useEffect, useRef, useState } from "react";
import type { ThemeMode } from "../shared/contracts.js";

export interface AppearanceConfig {
  preset: string;
  accent: string;
  bgLight: string;
  fgLight: string;
  bgDark: string;
  fgDark: string;
  uiFont: string;
  uiFontWeight: string;
  contentFont: string;
  contentFontWeight: string;
  codeFont: string;
  codeFontWeight: string;
  contrast: number;
}

export const DEFAULT_APPEARANCE_CONFIG: AppearanceConfig = {
  preset: "codex",
  accent: "#2563eb",
  bgLight: "#FFFFFF",
  fgLight: "#0D0D0D",
  bgDark: "#161617",
  fgDark: "#EAEAE8",
  uiFont: "system",
  uiFontWeight: "400",
  contentFont: "same",
  contentFontWeight: "400",
  codeFont: "system",
  codeFontWeight: "400",
  contrast: 45,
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
    contrast: number;
  }
> = {
  codex: {
    name: "Codex",
    accent: "#2563eb",
    bgLight: "#FFFFFF",
    fgLight: "#0D0D0D",
    bgDark: "#161617",
    fgDark: "#EAEAE8",
    contrast: 45,
  },
  github: {
    name: "GitHub",
    accent: "#0969da",
    bgLight: "#FFFFFF",
    fgLight: "#24292f",
    bgDark: "#0d1117",
    fgDark: "#c9d1d9",
    contrast: 50,
  },
  vscode: {
    name: "VS Code",
    accent: "#0078d4",
    bgLight: "#FFFFFF",
    fgLight: "#1f1f1f",
    bgDark: "#1e1e1e",
    fgDark: "#cccccc",
    contrast: 48,
  },
  onedark: {
    name: "One Dark",
    accent: "#61afef",
    bgLight: "#FAFAFA",
    fgLight: "#383a42",
    bgDark: "#282c34",
    fgDark: "#abb2bf",
    contrast: 52,
  },
  solarized: {
    name: "Solarized",
    accent: "#268bd2",
    bgLight: "#FDF6E3",
    fgLight: "#657b83",
    bgDark: "#002b36",
    fgDark: "#839496",
    contrast: 55,
  },
  dracula: {
    name: "Dracula",
    accent: "#bd93f9",
    bgLight: "#F8F8F2",
    fgLight: "#282a36",
    bgDark: "#282a36",
    fgDark: "#f8f8f2",
    contrast: 60,
  },
  nord: {
    name: "Nord",
    accent: "#88c0d0",
    bgLight: "#ECEFF4",
    fgLight: "#2e3440",
    bgDark: "#2e3440",
    fgDark: "#eceff4",
    contrast: 46,
  },
};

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

/* Apply appearance custom properties to document.documentElement */
export function applyAppearanceToDom(
  themeMode: ThemeMode,
  config: AppearanceConfig,
) {
  const root = document.documentElement;
  const isDark =
    themeMode === "dark" ||
    (themeMode === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);

  const bg = isDark ? config.bgDark : config.bgLight;
  const fg = isDark ? config.fgDark : config.fgLight;
  const accent = config.accent;

  root.style.setProperty("--bg", bg);
  root.style.setProperty("--text", fg);
  root.style.setProperty("--accent", accent);
  root.style.setProperty("--accent-strong", accent);
  root.style.setProperty(
    "--accent-soft",
    isDark ? `${accent}2c` : `${accent}18`,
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

  // Contrast adjustments
  const contrastFactor = (config.contrast ?? 45) / 45;

  root.style.setProperty("--bg", bg);
  root.style.setProperty("--text", fg);
  root.style.setProperty("--accent", accent);
  root.style.setProperty(
    "--accent-strong",
    isDark ? adjustBrightness(accent, 15) : adjustBrightness(accent, -15),
  );
  root.style.setProperty(
    "--accent-soft",
    isDark ? `${accent}2c` : `${accent}18`,
  );

  // Sidebar, Titlebar, and Source Control background
  const sidebar = isDark
    ? adjustBrightness(bg, Math.round(-4 * contrastFactor))
    : adjustBrightness(bg, Math.round(-3 * contrastFactor));
  root.style.setProperty("--sidebar", sidebar);

  // Surface, Surface-2, Line, Muted, Soft
  if (isDark) {
    root.style.setProperty(
      "--surface",
      adjustBrightness(bg, Math.round(7 * contrastFactor)),
    );
    root.style.setProperty(
      "--surface-2",
      adjustBrightness(bg, Math.round(14 * contrastFactor)),
    );
    root.style.setProperty(
      "--line",
      adjustBrightness(bg, Math.round(20 * contrastFactor)),
    );
    root.style.setProperty("--muted", adjustBrightness(fg, -35));
    root.style.setProperty("--soft", adjustBrightness(fg, -55));
  } else {
    root.style.setProperty("--surface", "#ffffff");
    root.style.setProperty(
      "--surface-2",
      adjustBrightness(bg, Math.round(-4 * contrastFactor)),
    );
    root.style.setProperty(
      "--line",
      adjustBrightness(bg, Math.round(-11 * contrastFactor)),
    );
    root.style.setProperty("--muted", adjustBrightness(fg, 45));
    root.style.setProperty("--soft", adjustBrightness(fg, 65));
  }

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
  color,
  onChange,
  isOpen,
  onToggle,
  onClose,
}: {
  label: string;
  color: string;
  onChange: (hex: string) => void;
  isOpen: boolean;
  onToggle: () => void;
  onClose: () => void;
}) {
  return (
    <div className="custom-row relative-anchor">
      <span className="custom-label">{label}</span>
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
      </div>
    </div>
  );
}

/* ─── Main AppearanceSettingsView Component ─── */
export function AppearanceSettingsView({
  theme,
  setTheme,
  config,
  onChangeConfig,
}: {
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  config: AppearanceConfig;
  onChangeConfig: (newConfig: AppearanceConfig) => void;
}) {
  const [activePicker, setActivePicker] = useState<
    "accent" | "bg" | "fg" | null
  >(null);
  const [copiedNotification, setCopiedNotification] = useState(false);

  const isDark =
    theme === "dark" ||
    (theme === "system" &&
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);

  const currentBg = isDark ? config.bgDark : config.bgLight;
  const currentFg = isDark ? config.fgDark : config.fgLight;

  const updateSetting = <K extends keyof AppearanceConfig>(
    key: K,
    val: AppearanceConfig[K],
  ) => {
    const next = { ...config, [key]: val };
    onChangeConfig(next);
  };

  const selectPreset = (presetKey: string) => {
    const p = THEME_PRESETS[presetKey];
    if (!p) return;
    const next: AppearanceConfig = {
      ...config,
      preset: presetKey,
      accent: p.accent,
      bgLight: p.bgLight,
      fgLight: p.fgLight,
      bgDark: p.bgDark,
      fgDark: p.fgDark,
      contrast: p.contrast,
    };
    onChangeConfig(next);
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
    const pasted = window.prompt("请粘贴外观配置 JSON:");
    if (!pasted) return;
    try {
      const parsed = JSON.parse(pasted);
      if (parsed.config && typeof parsed.config === "object") {
        onChangeConfig({ ...DEFAULT_APPEARANCE_CONFIG, ...parsed.config });
        if (parsed.theme) setTheme(parsed.theme);
      } else if (typeof parsed === "object") {
        onChangeConfig({ ...DEFAULT_APPEARANCE_CONFIG, ...parsed });
      }
    } catch {
      window.alert("导入失败：无效的 JSON 格式");
    }
  };

  return (
    <div className="appearance-settings-view">
      <div className="appearance-header">
        <h1 className="appearance-title">外观</h1>
      </div>

      <div className="appearance-section">
        <h3 className="appearance-subtitle">主题</h3>

        {/* ─── 3 Theme Preview Cards (System, Light, Dark) ─── */}
        <div className="theme-cards-row">
          {/* System Card */}
          <button
            type="button"
            className={`theme-card system ${theme === "system" ? "selected" : ""}`}
            onClick={() => setTheme("system")}
            aria-label="跟随系统主题"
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
            </div>
            <span className="theme-card-label">系统</span>
          </button>

          {/* Light Card */}
          <button
            type="button"
            className={`theme-card light ${theme === "light" ? "selected" : ""}`}
            onClick={() => setTheme("light")}
            aria-label="浅色主题"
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
            </div>
            <span className="theme-card-label">浅色</span>
          </button>

          {/* Dark Card */}
          <button
            type="button"
            className={`theme-card dark ${theme === "dark" ? "selected" : ""}`}
            onClick={() => setTheme("dark")}
            aria-label="深色主题"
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
            </div>
            <span className="theme-card-label">深色</span>
          </button>
        </div>

        {/* ─── Code Diff Preview Box ─── */}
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
          {/* Row 1: Preset */}
          <div className="custom-row">
            <span className="custom-label">
              {isDark ? "深色主题" : "浅色主题"}
            </span>
            <div className="custom-controls">
              <button
                type="button"
                className="custom-action-btn"
                onClick={handleImportTheme}
              >
                导入
              </button>
              <button
                type="button"
                className="custom-action-btn"
                onClick={handleCopyTheme}
              >
                {copiedNotification ? "已复制" : "复制主题"}
              </button>
              <span className="custom-badge-icon" title="字体预览">
                Aa
              </span>
              <select
                className="custom-select"
                value={config.preset}
                onChange={(e) => selectPreset(e.target.value)}
                aria-label="选择预设主题"
              >
                {Object.entries(THEME_PRESETS).map(([key, item]) => (
                  <option key={key} value={key}>
                    {item.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Row 2: Accent Color */}
          <UnifiedColorPickerRow
            label="强调色"
            color={config.accent}
            onChange={(hex) => updateSetting("accent", hex)}
            isOpen={activePicker === "accent"}
            onToggle={() =>
              setActivePicker((prev) => (prev === "accent" ? null : "accent"))
            }
            onClose={() => setActivePicker(null)}
          />

          {/* Row 3: Background */}
          <UnifiedColorPickerRow
            label="背景"
            color={currentBg}
            onChange={(hex) => {
              if (isDark) updateSetting("bgDark", hex);
              else updateSetting("bgLight", hex);
            }}
            isOpen={activePicker === "bg"}
            onToggle={() =>
              setActivePicker((prev) => (prev === "bg" ? null : "bg"))
            }
            onClose={() => setActivePicker(null)}
          />

          {/* Row 4: Foreground */}
          <UnifiedColorPickerRow
            label="前景"
            color={currentFg}
            onChange={(hex) => {
              if (isDark) updateSetting("fgDark", hex);
              else updateSetting("fgLight", hex);
            }}
            isOpen={activePicker === "fg"}
            onToggle={() =>
              setActivePicker((prev) => (prev === "fg" ? null : "fg"))
            }
            onClose={() => setActivePicker(null)}
          />

          {/* Row 5: UI Font */}
          <div className="custom-row">
            <span className="custom-label">UI 字体</span>
            <div className="custom-controls">
              <select
                className="custom-select"
                value={config.uiFont}
                onChange={(e) => updateSetting("uiFont", e.target.value)}
                aria-label="UI 字体系列"
              >
                <option value="system">系统默认</option>
                <option value="Segoe UI">Segoe UI</option>
                <option value="Inter">Inter</option>
                <option value="PingFang SC">PingFang SC</option>
                <option value="Microsoft YaHei">Microsoft YaHei</option>
                <option value="Roboto">Roboto</option>
              </select>
              <select
                className="custom-select font-weight-select"
                value={config.uiFontWeight}
                onChange={(e) => updateSetting("uiFontWeight", e.target.value)}
                aria-label="UI 字体粗细"
              >
                <option value="400">常规</option>
                <option value="500">中等</option>
                <option value="600">半粗</option>
                <option value="700">粗体</option>
              </select>
            </div>
          </div>

          {/* Row 6: Content Font */}
          <div className="custom-row">
            <span className="custom-label">内容字体</span>
            <div className="custom-controls">
              <select
                className="custom-select"
                value={config.contentFont}
                onChange={(e) => updateSetting("contentFont", e.target.value)}
                aria-label="内容字体系列"
              >
                <option value="same">与界面字体相同</option>
                <option value="system">系统默认</option>
                <option value="Georgia">Georgia</option>
                <option value="Noto Serif SC">Noto Serif SC</option>
                <option value="Inter">Inter</option>
              </select>
              <select
                className="custom-select font-weight-select"
                value={config.contentFontWeight}
                onChange={(e) =>
                  updateSetting("contentFontWeight", e.target.value)
                }
                aria-label="内容字体粗细"
              >
                <option value="400">常规</option>
                <option value="500">中等</option>
                <option value="600">半粗</option>
              </select>
            </div>
          </div>

          {/* Row 7: Code Font */}
          <div className="custom-row">
            <span className="custom-label">代码字体</span>
            <div className="custom-controls">
              <select
                className="custom-select"
                value={config.codeFont}
                onChange={(e) => updateSetting("codeFont", e.target.value)}
                aria-label="代码字体系列"
              >
                <option value="system">系统默认</option>
                <option value="Consolas">Consolas</option>
                <option value="JetBrains Mono">JetBrains Mono</option>
                <option value="Fira Code">Fira Code</option>
                <option value="Cascadia Code">Cascadia Code</option>
                <option value="Source Code Pro">Source Code Pro</option>
              </select>
              <select
                className="custom-select font-weight-select"
                value={config.codeFontWeight}
                onChange={(e) =>
                  updateSetting("codeFontWeight", e.target.value)
                }
                aria-label="代码字体粗细"
              >
                <option value="400">常规</option>
                <option value="500">中等</option>
                <option value="600">半粗</option>
              </select>
            </div>
          </div>

          {/* Row 8: Contrast */}
          <div className="custom-row">
            <span className="custom-label">对比度</span>
            <div className="custom-controls contrast-control">
              <input
                type="range"
                className="contrast-slider"
                min={10}
                max={90}
                value={config.contrast}
                onChange={(e) =>
                  updateSetting("contrast", Number(e.target.value))
                }
                aria-label="对比度滑块"
              />
              <span className="contrast-num">{config.contrast}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
