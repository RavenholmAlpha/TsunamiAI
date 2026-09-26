import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const styles = readFileSync(
  resolve(process.cwd(), "src/renderer/styles.css"),
  "utf8",
);

describe("responsive UI maturity contract", () => {
  it("defines the three workspace breakpoints", () => {
    expect(styles).toMatch(/@media\s*\(max-width:\s*1280px\)/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*1024px\)/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*800px\)/);
  });

  it("caps saved sidebar widths and turns optional panels into overlays", () => {
    expect(styles).toMatch(
      /@media\s*\(max-width:\s*1024px\)[\s\S]*?\.sidebar\s*\{[\s\S]*?max-width:\s*min\(260px,\s*28vw\)\s*!important/,
    );
    expect(styles).toMatch(
      /@media\s*\(max-width:\s*800px\)[\s\S]*?\.context-panel\s*\{[\s\S]*?position:\s*absolute[\s\S]*?max-width:\s*92vw/,
    );
  });

  it("keeps desktop navigation targets usable and panels keyboard visible", () => {
    expect(styles).toMatch(
      /@media\s*\(min-width:\s*801px\)[\s\S]*?\.nav-list button[\s\S]*?min-height:\s*36px/,
    );
    expect(styles).toMatch(
      /\.product-panel\s*:is\(button, input, select, textarea, \[role="button"\]\):focus-visible/,
    );
    expect(styles).toMatch(
      /\.ui-panel\s*:is\(button, input, select, textarea, \[role="button"\]\):focus-visible/,
    );
  });

  it("disables motion in the new product and workspace panels", () => {
    expect(styles).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.product-panel \*[\s\S]*?transition-duration:\s*0\.001ms\s*!important/,
    );
    expect(styles).toContain(".context-panel *");
    expect(styles).toContain("scroll-behavior: auto !important");
  });
});
