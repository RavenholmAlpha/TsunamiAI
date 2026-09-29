import hljs from "highlight.js/lib/common";
import { marked } from "marked";
import { memo, useCallback, useMemo, useRef } from "react";
import { escapeHtml, isSafeExternalUrl } from "../shared/safe-url.js";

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

renderer.code = function ({ text, lang }: { text: string; lang?: string }) {
  const language = (lang || "").trim() || "text";
  const safeLang = language.replace(/[^a-zA-Z0-9_-]/g, "");
  const escaped = highlightCode(text, safeLang);

  const encodedRaw = encodeURIComponent(text);

  return `
<div class="md-code-block" data-language="${safeLang}">
  <div class="md-code-header">
    <span class="md-code-lang">${safeLang}</span>
    <button type="button" class="md-code-copy-btn" data-raw="${encodedRaw}" aria-label="复制代码">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
      </svg>
      <span>复制</span>
    </button>
  </div>
  <pre><code class="hljs language-${safeLang}">${escaped}</code></pre>
</div>
`;
};

renderer.link = function ({
  href,
  title,
  text,
}: {
  href: string;
  title?: string | null;
  text: string;
}) {
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
  // Only absolute http/https/mailto links are clickable; anything else is
  // rendered as plain text so it can never navigate or launch a handler.
  if (!isSafeExternalUrl(href)) return `<span${titleAttr}>${text}</span>`;
  return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${text}</a>`;
};

// Model output is untrusted: raw HTML is shown as text instead of injected.
renderer.html = function ({ text }: { text: string }) {
  return escapeHtml(text);
};

renderer.image = function ({
  href,
  title,
  text,
}: {
  href: string;
  title?: string | null;
  text: string;
}) {
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
  if (!isSafeExternalUrl(href) || href.startsWith("mailto:"))
    return escapeHtml(text);
  return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text)}"${titleAttr} loading="lazy" referrerpolicy="no-referrer">`;
};

/** Render untrusted Markdown to HTML with raw HTML and unsafe URLs neutralized. */
export function renderMarkdown(content: string): string {
  try {
    return marked.parse(content, { renderer }) as string;
  } catch {
    return escapeHtml(content);
  }
}

function MarkdownMessageImpl({
  content,
  className = "",
}: {
  content: string;
  className?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);

  const html = useMemo(() => renderMarkdown(content), [content]);

  // Click delegation for code block copy buttons
  const handleClick = useCallback((e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    const btn = target.closest<HTMLButtonElement>(".md-code-copy-btn");
    if (!btn) return;

    e.preventDefault();
    e.stopPropagation();

    const raw = btn.getAttribute("data-raw");
    if (!raw) return;

    const decoded = decodeURIComponent(raw);
    void navigator.clipboard.writeText(decoded);

    const span = btn.querySelector("span");
    const originalText = span ? span.textContent : "复制";
    if (span) span.textContent = "已复制";
    btn.classList.add("copied");

    setTimeout(() => {
      if (span) span.textContent = originalText;
      btn.classList.remove("copied");
    }, 2000);
  }, []);

  return (
    <div
      ref={containerRef}
      className={`markdown-body ${className}`}
      onClick={handleClick}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/** Memoized: long transcripts re-render often, and parsing is the costly part. */
export const MarkdownMessage = memo(MarkdownMessageImpl);
