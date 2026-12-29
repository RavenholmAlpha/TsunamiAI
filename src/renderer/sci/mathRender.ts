import { escapeHtml } from "../../shared/safe-url.js";
import {
  renderLatexHtml,
  replaceFormulas,
} from "../../shared/sci-inline-math.js";

export interface ProtectedMathResult {
  markdown: string;
  placeholders: Map<string, string>;
}

/** Puts a token in the place of each formula, so that `marked` leaves it alone. */
export function protectMathInMarkdown(
  input: string,
  copyLabel = "Copy LaTeX",
): ProtectedMathResult {
  const placeholders = new Map<string, string>();
  const markdown = replaceFormulas(input, (tex, displayMode) => {
    const id = `TSUNAMIMATHTOKEN${placeholders.size}END`;
    const rendered = renderLatexHtml(tex, displayMode);
    placeholders.set(
      id,
      displayMode
        ? `<div class="sci-math-block"><div class="sci-math-scroll">${rendered}</div><button type="button" class="sci-math-copy-btn" data-raw="${encodeURIComponent(tex)}" aria-label="${escapeHtml(copyLabel)}" title="${escapeHtml(copyLabel)}">TeX</button></div>`
        : `<span class="sci-math-inline">${rendered}</span>`,
    );
    return id;
  });
  return { markdown, placeholders };
}

export function restoreMathPlaceholders(
  html: string,
  placeholders: Map<string, string>,
): string {
  if (placeholders.size === 0) return html;
  let output = html;
  for (const [token, rendered] of placeholders) {
    output = output.replaceAll(token, () => rendered);
  }
  return output;
}
