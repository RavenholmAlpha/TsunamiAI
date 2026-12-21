import { describe, expect, it } from "vitest";
import {
  renderLatexHtml,
  replaceFormulas,
} from "../src/shared/sci-inline-math.js";

/** The formula as it is seen, without the source that KaTeX keeps beside it. */
const seen = (tex: string) =>
  renderLatexHtml(tex, true).replace(/<annotation[\s\S]*?<\/annotation>/g, "");

describe("commands of the package physics", () => {
  it.each([
    ["\\dv{P}{\\omega}", "\\frac{\\mathrm{d}P}{\\mathrm{d}\\omega}"],
    ["\\dv{\\omega} P", "\\frac{\\mathrm{d}}{\\mathrm{d}\\omega} P"],
    ["\\dv[2]{x}{\\tau}", "\\frac{\\mathrm{d}^{2}x}{\\mathrm{d}\\tau^{2}}"],
    ["\\pdv{f}{x}", "\\frac{\\partial f}{\\partial x}"],
    ["\\pdv{f}{x}{y}", "\\frac{\\partial^{2}f}{\\partial x\\partial y}"],
    ["\\pdv[2]{f}{x}", "\\frac{\\partial^{2}f}{\\partial x^{2}}"],
    [
      "\\dv{P}{\\omega \\alpha b}",
      "\\frac{\\mathrm{d}P}{\\mathrm{d}\\omega \\alpha b}",
    ],
    ["\\ketbra{p}{q}", "\\left|p\\right\\rangle\\!\\left\\langle q\\right|"],
    [
      "\\ketbra{p} \\rho",
      "\\left|p\\right\\rangle\\!\\left\\langle p\\right| \\rho",
    ],
    ["\\mel{f}{S}{i}", "\\left\\langle f\\middle|S\\middle|i\\right\\rangle"],
    ["\\expval{A}", "\\left\\langle A\\right\\rangle"],
    [
      "\\expval{A}{\\psi}",
      "\\left\\langle\\psi\\middle|A\\middle|\\psi\\right\\rangle",
    ],
    ["\\braket{p}{q}", "\\left\\langle p\\middle|q\\right\\rangle"],
    ["\\braket{p|q}", "\\left\\langle p|q\\right\\rangle"],
    ["\\comm{A}{B}", "\\left[A,B\\right]"],
    ["\\acomm{\\psi}{\\bar\\psi}", "\\left\\{\\psi,\\bar\\psi\\right\\}"],
  ])("%s", (tex, same) => {
    expect(seen(tex)).toBe(seen(same));
    expect(seen(tex)).not.toContain("katex-error");
    expect(seen(tex)).not.toContain("#cc0000");
  });
});

describe("environments of LaTeX", () => {
  it.each([
    [
      "\\begin{eqnarray}\na &=& b \\\\\nc &=& d\n\\end{eqnarray}",
      "\\begin{darray}{rcl}\na &=& b \\\\\nc &=& d\n\\end{darray}",
    ],
    [
      "\\begin{multline*}\na \\\\ + b\n\\end{multline*}",
      "\\begin{gather*}\na \\\\ + b\n\\end{gather*}",
    ],
  ])("%s", (tex, same) => {
    expect(seen(tex)).toBe(seen(same));
    expect(seen(tex)).not.toContain("katex-error");
  });

  it("are formulas without dollar signs, too, but not in code", () => {
    const align = "\\begin{align}\nW &= 1_a \\\\\n &= 2_b\n\\end{align}";
    const found: Array<[string, boolean]> = [];
    const text = replaceFormulas(
      `So\n\n${align}\n\nand\n\n\`\`\`latex\n${align}\n\`\`\`\n\n$$\n${align}\n$$`,
      (tex, displayMode) => {
        found.push([tex, displayMode]);
        return "FORMULA";
      },
    );
    expect(found).toEqual([
      [align, true],
      [align, true],
    ]);
    expect(text).toBe(
      `So\n\nFORMULA\n\nand\n\n\`\`\`latex\n${align}\n\`\`\`\n\nFORMULA`,
    );
  });
});
