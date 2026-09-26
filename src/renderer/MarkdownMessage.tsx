import { marked } from "marked";
import { useCallback, useMemo, useRef } from "react";

// Configure marked defaults
marked.setOptions({
  gfm: true,
  breaks: true,
});

// Custom renderer to format code blocks with header and copy button
const renderer = new marked.Renderer();

renderer.code = function ({ text, lang }: { text: string; lang?: string }) {
  const language = (lang || "").trim() || "text";
  const safeLang = language.replace(/[^a-zA-Z0-9_-]/g, "");
  // Escape HTML characters for code block content
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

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
  <pre><code class="language-${safeLang}">${escaped}</code></pre>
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
  const safeHref = href.startsWith("javascript:") ? "#" : href;
  const titleAttr = title ? ` title="${title.replace(/"/g, "&quot;")}"` : "";
  return `<a href="${safeHref}" target="_blank" rel="noopener noreferrer"${titleAttr}>${text}</a>`;
};

export function MarkdownMessage({
  content,
  className = "",
}: {
  content: string;
  className?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);

  const html = useMemo(() => {
    try {
      return marked.parse(content, { renderer }) as string;
    } catch {
      return content;
    }
  }, [content]);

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
