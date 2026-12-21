import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/renderer/MarkdownMessage.js";
import {
  DOCK_PANEL_ORDER,
  dockMaxWidth,
  normalizeDockPanel,
} from "../src/renderer/rightDockState.js";
import {
  protectMathInMarkdown,
  restoreMathPlaceholders,
} from "../src/renderer/sci/mathRender.js";
import { filterSlashCommands } from "../src/renderer/slashCommands.js";
import { parseToolCall } from "../src/renderer/toolCards.js";
import { renderLatexHtml } from "../src/shared/sci-inline-math.js";

describe("TSUNAMI Sci KaTeX and Markdown rendering", () => {
  it("renders inline and display LaTeX safely with copy buttons", () => {
    const html = renderMarkdown(
      "Energy is $E = mc^2$.\n\n$$\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}$$",
      "en-US",
    );
    expect(html).toContain("katex");
    expect(html).toContain("sci-math-inline");
    expect(html).toContain("sci-math-block");
    expect(html).toContain("sci-math-copy-btn");
    expect(html).toContain("data-raw=");
  });

  it("typesets a number that is written as a formula and leaves amounts of money as text", () => {
    const html = renderMarkdown(
      "取 $\\chi_e$=$1$，值为 $0.5$。It costs $5 and $6, or $1,000 to $2,000.",
    );
    for (const tex of ["\\chi_e", "1", "0.5"])
      expect(html).toContain(
        `<annotation encoding="application/x-tex">${tex}</annotation>`,
      );
    expect(html.match(/sci-math-inline/g)).toHaveLength(3);
    expect(html).toContain("It costs $5 and $6, or $1,000 to $2,000.");
  });

  it("keeps literal dollar signs inside fenced code and inline code untouched", () => {
    const md = [
      "Shell var `$HOME` and inline `$E=mc^2$` stay raw.",
      "",
      "```bash",
      "echo $HOME && echo $$",
      "```",
    ].join("\n");
    const { markdown, placeholders } = protectMathInMarkdown(md);
    expect(placeholders.size).toBe(0);
    expect(restoreMathPlaceholders(markdown, placeholders)).toBe(md);
  });

  it.each([
    [
      "of a list",
      "1. Plot:\n\n   ```python\n   ax.set_xlabel(r'$\\omega$')\n\n   x = '$a$'\n   ```",
    ],
    [
      "that is still being written",
      "See $x$.\n\n```python\nax.set_xlabel(r'$\\omega$')\n\ny = ",
    ],
    ["with two backticks", "``r'$\\chi_e$' ` `` is the label"],
  ])("leaves the code %s as it is", (_, md) => {
    const { markdown, placeholders } = protectMathInMarkdown(md);
    expect(markdown.replace(/TSUNAMIMATHTOKEN0END/, "$x$")).toBe(md);
    expect(placeholders.size).toBe(md.startsWith("See") ? 1 : 0);
  });

  it.each([
    "$$ \\chi_e=1 $$",
    "\\[ \\chi_e=1 \\]",
    "$\\chi_e=1$",
    "\\(\\chi_e=1\\)",
    "\\chi_e=1 \\label{eq:chi}",
  ])("typesets a formula that the model writes as %s", (latex) => {
    expect(renderLatexHtml(latex, true)).toBe(
      renderLatexHtml("\\chi_e=1", true),
    );
  });

  it("numbers a formula only as the model does", () => {
    // KaTeX would count the lines of all formulas in the window.
    const html = renderLatexHtml(
      "\\begin{align} a&=b \\tag{7}\\\\ c&=d \\end{align}",
      true,
    );
    expect(html).not.toContain('class="eqn-num"');
    expect(html).toContain('<span class="mord">7</span>');
  });

  it("knows the commands of the packages that physicists use", () => {
    const html = renderMarkdown(
      "$$\\bar u(\\slashed{p}-m)=0,\\ \\abs{M}^2=\\Tr[\\slashed{k}\\slashed{A}],\\ \\norm{\\vb{k}},\\ \\order{\\alpha},\\ \\dd x,\\ \\mathds{1}=\\mathbbm{1}\\ \\mbox{for } \\tr\\rho=1$$",
    );
    // KaTeX shows a command that it does not know in this red.
    expect(html).not.toContain("#cc0000");
    expect(html).not.toContain("katex-error");
  });

  it("blocks untrusted LaTeX commands and raw HTML XSS", () => {
    const html = renderMarkdown(
      "[bad](javascript:alert(1)) and $\\href{javascript:alert(1)}{x}$ <script>alert(1)</script>",
      "en-US",
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('href="javascript:');
    const formula = renderLatexHtml("\\href{javascript:alert(1)}{x}", false);
    expect(formula).not.toContain("<a ");
    expect(formula).not.toContain('href="javascript:');
  });
});

describe("TSUNAMI Sci dock panels, slash commands, and tool summaries", () => {
  it("registers literature, compute, and reviews dock panels with wide chart layout", () => {
    expect(DOCK_PANEL_ORDER).toEqual(
      expect.arrayContaining(["literature", "compute", "reviews"]),
    );
    expect(normalizeDockPanel("literature")).toBe("literature");
    expect(normalizeDockPanel("compute")).toBe("compute");
    expect(normalizeDockPanel("reviews")).toBe("reviews");
    expect(dockMaxWidth("compute")).toBeGreaterThanOrEqual(1000);
    expect(dockMaxWidth("literature")).toBeGreaterThanOrEqual(1000);
  });

  it("exposes /literature, /compute, and /reviews slash commands and aliases", () => {
    expect(filterSlashCommands("literature").map((c) => c.name)).toContain(
      "literature",
    );
    expect(filterSlashCommands("route").map((c) => c.name)).toContain(
      "literature",
    );
    expect(filterSlashCommands("plot").map((c) => c.name)).toContain("compute");
    expect(filterSlashCommands("verify").map((c) => c.name)).toContain(
      "reviews",
    );
  });

  it("summarizes scientific tool calls cleanly", () => {
    const computeCall = parseToolCall(
      'sci_compute {"task":{"operation":"solve_equation","expression":"x**2 - 4 = 0"}}',
      "sci_compute",
    );
    expect(computeCall?.summary).toBe("solve_equation: x**2 - 4 = 0");

    const routeCall = parseToolCall(
      'sci_route {"query":"Noether theorem conserved current"}',
      "sci_route",
    );
    expect(routeCall?.summary).toBe("Noether theorem conserved current");
  });
});
