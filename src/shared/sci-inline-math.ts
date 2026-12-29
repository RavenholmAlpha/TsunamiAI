import katex from "katex";
import { escapeHtml } from "./safe-url.js";

// $$…$$, \[…\], \(…\), an environment for formulas, and $…$ within a line. "$5 and $6" is money, not a formula. With blanks
// beside the dollar signs it needs a command, or to be one word with ^ or _, to be a formula. Nor is "5$, 6$ or 7$" one.
const FORMULA =
  /\$\$(?<dollars>[\s\S]+?)\$\$|\\\[(?<brackets>[\s\S]+?)\\\]|\\\((?<parens>.+?)\\\)|(?<environment>\\begin\{(?<kind>(?:equation|align|alignat|gather|multline|eqnarray)\*?)\}[\s\S]+?\\end\{\k<kind>\})|(?<![\\$])\$(?!(?<=\d\$)[,;./)])(?:(?!\s)(?<dollar>[^$`\n]+?)(?<!\s)|[ \t]+(?![ \t])(?=[^$`\n]*\\[A-Za-z]|(?=[^\s$`]*[\^_])[^\s$`]+[ \t]+\$)(?<spaced>[^$`\n]*[^$`\s])[ \t]+)\$(?!\d)/g;

// A block of code, also in a list or a quotation and while it is still being written, and code
// within a paragraph.
const CODE =
  /(?<=^|\n)(?:[ \t>]|[-*+][ \t]|\d+[.)][ \t])*(?<fence>`{3,}(?=[^`\n]*(?:\n|$))|~{3,})[\s\S]*?(?:\n[ \t>]*\k<fence>[`~]*[ \t]*(?=\n|$)|$)|(?<!`)(?<ticks>`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])+?(?<!`)\k<ticks>(?!`)/;

const CODE_OR_FORMULA = new RegExp(`${CODE.source}|${FORMULA.source}`, "g");

/** The formula in a match of FORMULA, and whether it stands on a line of its own. */
function formulaOf(groups: Record<string, string | undefined> = {}) {
  const display = groups.dollars ?? groups.brackets ?? groups.environment;
  return {
    tex: (display ?? groups.parens ?? groups.dollar ?? groups.spaced)?.trim(),
    displayMode: display !== undefined,
  };
}

/**
 * A short text that the model wrote, as HTML for one line: its formulas go
 * through `renderTex`, everything else is escaped, so that markup of the
 * model stays text.
 */
export function renderInlineMath(
  text: string,
  renderTex: (tex: string) => string,
): string {
  if (typeof text !== "string" || !text) return "";
  let html = "";
  let end = 0;
  for (const match of text.matchAll(FORMULA)) {
    const { tex } = formulaOf(match.groups);
    if (!tex) continue;
    html += escapeHtml(text.slice(end, match.index)) + renderTex(tex);
    end = match.index + match[0].length;
  }
  return html + escapeHtml(text.slice(end));
}

/**
 * Replaces the formulas of a Markdown text before it is parsed: Markdown would take their
 * underscores and backslashes for its own. The dollar signs of code stay what they are.
 */
export function replaceFormulas(
  markdown: string,
  replace: (tex: string, displayMode: boolean) => string,
): string {
  if (typeof markdown !== "string" || !markdown) return "";
  return markdown.replace(CODE_OR_FORMULA, (match, ...rest) => {
    const { tex, displayMode } = formulaOf(rest.at(-1));
    return tex ? replace(tex, displayMode) : match;
  });
}

/**
 * A formula without what some models write with it: its delimiters, a label, and environments
 * that number their lines, which KaTeX counts through all formulas of the window.
 */
export function bareFormula(latex: string): string {
  if (typeof latex !== "string") return "";
  const source = latex.trim();
  const [match] = source.matchAll(FORMULA);
  const inner =
    match?.[0] === source
      ? formulaOf(match.groups).tex
      : /^\$([^$]+)\$$/.exec(source)?.[1];
  return (inner ?? source)
    .replace(/\\label\s*\{[^{}]*\}/g, "")
    .replace(/\\(begin|end)\{(equation|align|alignat|gather)\}/g, "\\$1{$2*}")
    .trim();
}

/** What KaTeX gives the function of a macro. */
interface MacroExpander {
  future(): { text: string };
  popToken(): unknown;
  consumeSpaces(): void;
  consumeArg(end?: string[]): { tokens: Array<{ text: string }> };
}

/** The arguments of a macro that are there, as source; some commands of physics may lack the last. */
function argumentsOf(expander: MacroExpander, most: number, open = "{") {
  const args: string[] = [];
  while (args.length < most) {
    expander.consumeSpaces();
    if (expander.future().text !== open) break;
    if (open === "[") expander.popToken();
    const { tokens } = expander.consumeArg(open === "[" ? ["]"] : undefined);
    args.push(
      tokens
        .map(({ text }) => (/^\\[A-Za-z]/.test(text) ? `${text} ` : text))
        .reverse()
        .join(""),
    );
  }
  return args;
}

/** \dv{x}, \dv{f}{x} and \dv[2]{f}{x}, and with a second variable \pdv{f}{x}{y}. */
const derivative = (d: string, most: number) => (expander: MacroExpander) => {
  const [power] = argumentsOf(expander, 1, "[");
  const args = argumentsOf(expander, most);
  const [of, ...by] = args.length > 1 ? args : ["", ...args];
  const order = power ?? (by.length > 1 ? by.length : undefined);
  const below = by.map((x) => `${d} ${x}${power ? `^{${power}}` : ""}`);
  return `\\frac{${d}${order ? `^{${order}}` : ""} ${of}}{${below.join("")}}`;
};

const ketbra = (expander: MacroExpander) => {
  const [ket = "", bra = ket] = argumentsOf(expander, 2);
  return `\\left|${ket}\\right\\rangle\\!\\left\\langle ${bra}\\right|`;
};

// Commands of the packages slashed, physics, dsfont and bbm, which KaTeX does not know.
const MACROS = {
  "\\dv": derivative("\\mathrm{d}", 2),
  "\\pdv": derivative("\\partial", 3),
  "\\ketbra": ketbra,
  "\\dyad": ketbra,
  // KaTeX has one for \braket{a|b}.
  "\\braket": (expander: MacroExpander) =>
    `\\left\\langle ${argumentsOf(expander, 2).join("\\middle|")}\\right\\rangle`,
  "\\mel": "\\left\\langle #1\\middle|#2\\middle|#3\\right\\rangle",
  "\\expval": (expander: MacroExpander) => {
    const [of = "", state] = argumentsOf(expander, 2);
    const inner = state ? `${state}\\middle|${of}\\middle|${state}` : of;
    return `\\left\\langle ${inner}\\right\\rangle`;
  },
  "\\comm": "\\left[#1,#2\\right]",
  "\\acomm": "\\left\\{#1,#2\\right\\}",
  "\\grad": "\\nabla",
  "\\laplacian": "\\nabla^2",
  "\\slashed": "{\\mathrlap{\\mkern1mu/}#1}",
  "\\Tr": "\\operatorname{Tr}",
  "\\tr": "\\operatorname{tr}",
  "\\abs": "\\left|#1\\right|",
  "\\norm": "\\left\\|#1\\right\\|",
  "\\order": "\\mathcal{O}\\left(#1\\right)",
  "\\vb": "\\mathbf{#1}",
  "\\dd": "\\mathrm{d}",
  "\\mathds": "\\mathbb{#1}",
  "\\mathbbm": "\\mathbb{#1}",
  "\\mbox": "\\text{#1}",
};

/** The two environments that KaTeX does not know, by the ones that look like them. */
const knownEnvironments = (source: string) =>
  source
    .replace(/\\(begin|end)\{multline\*?\}/g, "\\$1{gather*}")
    .replace(/\\begin\{eqnarray\*?\}/g, "\\begin{darray}{rcl}")
    .replace(/\\end\{eqnarray\*?\}/g, "\\end{darray}");

/** A formula of the model or of the kernel as KaTeX HTML. */
export function renderLatexHtml(latex: string, displayMode = false): string {
  if (typeof latex !== "string") return "";
  const source = bareFormula(latex);
  if (!source) return "";
  try {
    return katex.renderToString(knownEnvironments(source), {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      maxExpand: 1000,
      maxSize: 50,
      // A copy: \gdef in a formula would add to it.
      macros: { ...MACROS } as Record<string, string | object>,
    });
  } catch {
    return `<code class="sci-math-fallback">${escapeHtml(source)}</code>`;
  }
}
