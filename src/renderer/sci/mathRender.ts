import katex from "katex";
import { escapeHtml } from "../../shared/safe-url.js";

/** Render a standalone LaTeX formula string safely into KaTeX HTML. */
export function renderLatexHtml(latex: string, displayMode = false): string {
  const source = latex.trim();
  if (!source) return "";
  try {
    return katex.renderToString(source, {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      maxExpand: 1000,
      maxSize: 50,
    });
  } catch {
    return `<code class="sci-math-fallback">${escapeHtml(source)}</code>`;
  }
}

export interface ProtectedMathResult {
  markdown: string;
  placeholders: Map<string, string>;
}

/**
 * Extract math expressions before `marked` parses so underscores, backslashes,
 * and asterisks inside LaTeX are never mangled by Markdown emphasis rules,
 * while strictly leaving fenced code blocks and inline code spans untouched.
 */
export function protectMathInMarkdown(
  input: string,
  copyLabel = "Copy LaTeX",
): ProtectedMathResult {
  const placeholders = new Map<string, string>();
  const codeSpans: string[] = [];
  let tokenIndex = 0;

  const stashCode = (match: string): string => {
    const id = `\uE000CODE_${codeSpans.length}\uE001`;
    codeSpans.push(match);
    return id;
  };

  // 1. Temporarily protect fenced code blocks (``` or ~~~) and inline code (`...`)
  let working = input.replace(
    /(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g,
    stashCode,
  );
  working = working.replace(/(`+)([^`\n]|[^`]\n[^`])*?\1/g, stashCode);

  const registerMath = (tex: string, displayMode: boolean): string => {
    const id = `TSUNAMIMATHTOKEN${tokenIndex++}END`;
    const rendered = renderLatexHtml(tex, displayMode);
    if (displayMode) {
      const encoded = encodeURIComponent(tex.trim());
      placeholders.set(
        id,
        `<div class="sci-math-block"><div class="sci-math-scroll">${rendered}</div><button type="button" class="sci-math-copy-btn" data-raw="${encoded}" aria-label="${escapeHtml(copyLabel)}" title="${escapeHtml(copyLabel)}">TeX</button></div>`,
      );
    } else {
      placeholders.set(id, `<span class="sci-math-inline">${rendered}</span>`);
    }
    return id;
  };

  // 2. Display math: $$...$$ and \[...\]
  working = working.replace(/\$\$([\s\S]+?)\$\$/g, (_m, body: string) =>
    registerMath(body, true),
  );
  working = working.replace(/\\\[([\s\S]+?)\\\]/g, (_m, body: string) =>
    registerMath(body, true),
  );

  // 3. Inline math: \(...\) and conservative $...$ (avoids currency like "$100 and $200")
  working = working.replace(/\\\((.+?)\\\)/g, (_m, body: string) =>
    registerMath(body, false),
  );
  working = working.replace(
    /(^|[^\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g,
    (match, prefix: string, body: string) => {
      // Skip pure currency pairs like "$5" or "$10.50"
      if (/^\d+(?:[.,]\d+)?$/.test(body.trim())) return match;
      return `${prefix}${registerMath(body, false)}`;
    },
  );

  // 4. Restore protected code spans untouched
  working = working.replace(/\uE000CODE_(\d+)\uE001/g, (_m, idx: string) => {
    return codeSpans[Number(idx)] ?? "";
  });

  return { markdown: working, placeholders };
}

export function restoreMathPlaceholders(
  html: string,
  placeholders: Map<string, string>,
): string {
  if (placeholders.size === 0) return html;
  let output = html;
  for (const [token, rendered] of placeholders) {
    output = output.replaceAll(token, rendered);
  }
  return output;
}
