import hljs from "highlight.js/lib/common";
import { marked, type Tokens } from "marked";
import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import type { Language } from "../shared/contracts.js";
import {
  escapeHtml,
  isSafeExternalUrl,
  withoutLinks,
} from "../shared/safe-url.js";
import type { SciPlotSpec } from "../shared/sci-contracts.js";
import { normalizeSciPlotSpec } from "../shared/sci-plot-normalize.js";
import {
  protectMathInMarkdown,
  restoreMathPlaceholders,
} from "./sci/mathRender";
import { SciChart } from "./sci/SciChart";

const COPY = {
  "zh-CN": {
    copy: "复制",
    label: "复制代码",
    copying: "复制中…",
    copied: "已复制",
    copiedLabel: "已复制代码",
    failed: "复制失败，重试",
  },
  "en-US": {
    copy: "Copy",
    label: "Copy code",
    copying: "Copying…",
    copied: "Copied",
    copiedLabel: "Code copied",
    failed: "Copy failed, retry",
  },
};

// Configure marked defaults
marked.setOptions({
  gfm: true,
  breaks: true,
});

/** Code blocks larger than this skip highlighting to keep rendering fast. */
const MAX_HIGHLIGHT_CHARS = 100_000;

/**
 * Highlight code with highlight.js. Its output escapes the source text and
 * only adds <span class="hljs-..."> wrappers, so it is safe to inject.
 * Unknown languages and oversized blocks fall back to escaped plain text.
 */
export function highlightCode(text: string, language: string): string {
  if (text.length > MAX_HIGHLIGHT_CHARS) return escapeHtml(text);
  try {
    if (language && language !== "text" && hljs.getLanguage(language))
      return hljs.highlight(text, { language, ignoreIllegals: true }).value;
  } catch {
    /* fall through to plain text */
  }
  return escapeHtml(text);
}

// Custom renderer to format code blocks with header and copy button
const renderer = new marked.Renderer();

function renderCode(
  { text, lang }: { text: string; lang?: string },
  uiLanguage: Language,
) {
  const labels = COPY[uiLanguage];
  const language = (lang || "").trim() || "text";
  const safeLang = language.replace(/[^a-zA-Z0-9_-]/g, "");
  const escaped = highlightCode(text, safeLang);

  const encodedRaw = encodeURIComponent(text);

  return `
<div class="md-code-block" data-language="${safeLang}">
  <div class="md-code-header">
    <span class="md-code-lang">${safeLang}</span>
    <button type="button" class="md-code-copy-btn" data-raw="${encodedRaw}" aria-label="${labels.label}">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
      </svg>
      <span>${labels.copy}</span>
    </button>
  </div>
  <pre><code class="hljs language-${safeLang}">${escaped}</code></pre>
</div>
`;
}

renderer.link = function ({ href, title, tokens }: Tokens.Link) {
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
  // The label is text of the model like the rest: its raw HTML is shown as text.
  const label = withoutLinks(this.parser.parseInline(tokens));
  // Only absolute http/https/mailto links are clickable; anything else is
  // rendered as plain text so it can never navigate or launch a handler.
  if (!isSafeExternalUrl(href)) return `<span${titleAttr}>${label}</span>`;
  return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${label || escapeHtml(href)}</a>`;
};

// No image of the model is fetched: it is shown as the link to it.
renderer.image = function (image: Tokens.Image) {
  return this.link({ ...image, type: "link" });
};

// Model output is untrusted: raw HTML is shown as text instead of injected.
renderer.html = function ({ text }: { text: string }) {
  return escapeHtml(text);
};

// The box lets a page scroll a wide table without changing the table itself.
const table = renderer.table;
renderer.table = function (token: Tokens.Table) {
  return `<div class="md-table">${table.call(this, token)}</div>`;
};

/** Render untrusted Markdown (with KaTeX math) to HTML with raw HTML and unsafe URLs neutralized. */
export function renderMarkdown(
  content: string,
  language: Language = "zh-CN",
): string {
  try {
    const copyTexLabel = language === "zh-CN" ? "复制 LaTeX" : "Copy LaTeX";
    const { markdown, placeholders } = protectMathInMarkdown(
      content,
      copyTexLabel,
    );
    const localized = new marked.Renderer();
    localized.code = (token) => renderCode(token, language);
    localized.link = renderer.link;
    localized.image = renderer.image;
    localized.html = renderer.html;
    localized.table = renderer.table;
    const html = marked.parse(markdown, { renderer: localized }) as string;
    return restoreMathPlaceholders(html, placeholders);
  } catch {
    return escapeHtml(content);
  }
}

type MarkdownSegment =
  | { kind: "markdown"; text: string }
  | { kind: "sci-plot"; spec: SciPlotSpec };

const SCI_PLOT_FENCE = /```sci-plot[ \t]*\r?\n([\s\S]*?)```/g;

function splitSciPlotSegments(content: string): MarkdownSegment[] {
  if (!content.includes("```sci-plot")) {
    return [{ kind: "markdown", text: content }];
  }
  const segments: MarkdownSegment[] = [];
  let cursor = 0;
  SCI_PLOT_FENCE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SCI_PLOT_FENCE.exec(content)) !== null) {
    const rawJson = (match[1] ?? "").trim();
    let parsed: SciPlotSpec | undefined;
    try {
      parsed = normalizeSciPlotSpec(JSON.parse(rawJson));
    } catch {
      parsed = undefined;
    }
    if (!parsed) continue;
    if (match.index > cursor) {
      segments.push({
        kind: "markdown",
        text: content.slice(cursor, match.index),
      });
    }
    segments.push({ kind: "sci-plot", spec: parsed });
    cursor = match.index + match[0].length;
  }
  if (cursor < content.length) {
    segments.push({ kind: "markdown", text: content.slice(cursor) });
  }
  return segments.length ? segments : [{ kind: "markdown", text: content }];
}

function MarkdownMessageImpl({
  content,
  className = "",
  language = "zh-CN",
}: {
  content: string;
  className?: string;
  language?: Language;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const labels = COPY[language];

  const segments = useMemo(() => splitSciPlotSegments(content), [content]);
  const htmlParts = useMemo(
    () =>
      segments.map((seg) =>
        seg.kind === "markdown" ? renderMarkdown(seg.text, language) : "",
      ),
    [segments, language],
  );

  const resetTimers = useRef(
    new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>(),
  );
  useEffect(
    () => () => {
      for (const timer of resetTimers.current.values()) clearTimeout(timer);
      resetTimers.current.clear();
    },
    [],
  );

  // Click delegation for code block & block LaTeX copy buttons.
  const handleClick = useCallback(
    async (e: React.MouseEvent) => {
      const target = e.target as HTMLElement;
      const btn = target.closest<HTMLButtonElement>(
        ".md-code-copy-btn, .sci-math-copy-btn",
      );
      if (!btn || btn.disabled || !containerRef.current?.contains(btn)) return;
      e.preventDefault();
      e.stopPropagation();
      const raw = btn.getAttribute("data-raw");
      if (raw === null) return;
      const isMathBtn = btn.classList.contains("sci-math-copy-btn");
      const previous = resetTimers.current.get(btn);
      if (previous) clearTimeout(previous);
      resetTimers.current.delete(btn);
      btn.disabled = true;
      btn.classList.remove("copied");
      btn.setAttribute("aria-busy", "true");
      const span = btn.querySelector("span");
      if (span) span.textContent = labels.copying;
      else if (isMathBtn) btn.textContent = "…";
      try {
        if (!navigator.clipboard?.writeText)
          throw new Error("Clipboard unavailable");
        await navigator.clipboard.writeText(decodeURIComponent(raw));
        if (!containerRef.current?.contains(btn)) return;
        if (span) span.textContent = labels.copied;
        else if (isMathBtn) btn.textContent = "✓";
        btn.setAttribute("aria-label", labels.copiedLabel);
        btn.classList.add("copied");
      } catch {
        if (!containerRef.current?.contains(btn)) return;
        if (span) span.textContent = labels.failed;
        else if (isMathBtn) btn.textContent = "!";
        btn.setAttribute("aria-label", labels.failed);
      } finally {
        btn.disabled = false;
        btn.removeAttribute("aria-busy");
      }
      const timer = setTimeout(() => {
        if (span) span.textContent = labels.copy;
        else if (isMathBtn) btn.textContent = "TeX";
        btn.setAttribute("aria-label", labels.label);
        btn.classList.remove("copied");
        resetTimers.current.delete(btn);
      }, 2000);
      resetTimers.current.set(btn, timer);
    },
    [labels],
  );

  if (segments.length === 1 && segments[0]?.kind === "markdown") {
    return (
      <div
        ref={containerRef}
        className={`markdown-body ${className}`}
        onClick={handleClick}
        dangerouslySetInnerHTML={{ __html: htmlParts[0] ?? "" }}
      />
    );
  }

  return (
    <div
      ref={containerRef}
      className={`markdown-body ${className}`}
      onClick={handleClick}
    >
      {segments.map((seg, idx) =>
        seg.kind === "sci-plot" ? (
          <SciChart key={idx} spec={seg.spec} language={language} />
        ) : (
          <div
            key={idx}
            dangerouslySetInnerHTML={{ __html: htmlParts[idx] ?? "" }}
          />
        ),
      )}
    </div>
  );
}

/** Memoized: long transcripts re-render often, and parsing is the costly part. */
export const MarkdownMessage = memo(MarkdownMessageImpl);
