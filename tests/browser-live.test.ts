import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BrowserPanel } from "../src/renderer/BrowserPanel.js";
import { clampQuality } from "../src/runtime/browser.js";

describe("browser live preview", () => {
  it("shows native browser controls when a surface is available", () => {
    const surface = {
      state: async () => ({ tabs: [] }),
      createTab: async () => ({ tabs: [] }),
      selectTab: async () => ({ tabs: [] }),
      closeTab: async () => ({ tabs: [] }),
      navigate: async () => ({ tabs: [] }),
      back: async () => ({ tabs: [] }),
      forward: async () => ({ tabs: [] }),
      reload: async () => ({ tabs: [] }),
      setBounds: async () => {},
      setVisible: async () => {},
      onState: () => () => {},
    };
    const html = renderToStaticMarkup(
      createElement(BrowserPanel, {
        onRequest: async () => ({}),
        surface,
      }),
    );
    expect(html).toContain("browser-native-viewport");
    expect(html).toContain("AI preview");
  });

  it("accepts only inline JPEG frames", async () => {
    const { frameImage } = await import("../src/renderer/BrowserPanel.js");
    const jpeg = "data:image/jpeg;base64,AAAA";
    expect(frameImage({ ok: true, value: { image: jpeg } })).toBe(jpeg);
    expect(frameImage({ image: jpeg })).toBe(jpeg);
    expect(
      frameImage({ ok: true, value: { image: "https://evil.test/x.jpg" } }),
    ).toBeUndefined();
    expect(
      frameImage({
        ok: true,
        value: { image: "data:image/svg+xml;base64,AA" },
      }),
    ).toBeUndefined();
    expect(frameImage(null)).toBeUndefined();
  });

  it("clamps JPEG quality to a sane range", () => {
    expect(clampQuality(undefined)).toBe(60);
    expect(clampQuality(5)).toBe(20);
    expect(clampQuality(500)).toBe(90);
    expect(clampQuality(Number.NaN)).toBe(60);
  });
});
