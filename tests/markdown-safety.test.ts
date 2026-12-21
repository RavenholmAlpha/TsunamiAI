import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/renderer/MarkdownMessage.js";
import { isHostMethod } from "../src/runtime/host.js";
import { isSafeExternalUrl } from "../src/shared/safe-url.js";

describe("isSafeExternalUrl", () => {
  it("accepts absolute http, https and mailto URLs", () => {
    for (const url of [
      "https://example.com/a?b=1",
      "http://127.0.0.1:3000",
      "mailto:someone@example.com",
    ])
      expect(isSafeExternalUrl(url), url).toBe(true);
  });

  it("rejects script, data, file, custom and malformed URLs", () => {
    for (const url of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      " javascript:alert(1)",
      "java\tscript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///C:/Windows/System32/calc.exe",
      "ms-settings:",
      "/relative/path",
      "",
      undefined,
      42,
    ])
      expect(isSafeExternalUrl(url), String(url)).toBe(false);
  });
});

describe("renderMarkdown", () => {
  it("escapes raw HTML from model output", () => {
    const html = renderMarkdown(
      '<img src=x onerror="alert(1)"><script>alert(2)</script>',
    );
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;");
  });

  it("drops the href of unsafe links but keeps their text", () => {
    for (const href of [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "data:text/html;base64,PHNjcmlwdD4=",
      "vbscript:x",
      "file:///etc/passwd",
    ]) {
      const html = renderMarkdown(`[click](${href})`);
      expect(html, href).not.toContain("<a ");
      expect(html, href).toContain("click");
    }
  });

  it("renders the label of a link by the same rules as other text", () => {
    for (const href of ["https://example.com", "javascript:alert(1)"]) {
      const html = renderMarkdown(
        `[<img src=x onerror=alert(1)> **bold**](${href})`,
      );
      expect(html, href).not.toContain("<img");
      expect(html, href).toContain("&lt;img");
      expect(html, href).toContain("<strong>bold</strong>");
    }
  });

  it("shows an image as the link to it, which asks the network for nothing", () => {
    const image = "https://example.invalid/p.png";
    const link = (href: string, label: string) =>
      `<p><a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a></p>\n`;
    for (const [markdown, html] of [
      [
        `![远程 **图** <b>](${image})`,
        link(image, "远程 <strong>图</strong> &lt;b&gt;"),
      ],
      [`![](${image})`, link(image, image)],
      // The image of a link is only its text: one link holds no other.
      [
        `[**![徽章](${image})**](https://example.com)`,
        link("https://example.com", "<strong>徽章</strong>"),
      ],
    ] as const)
      expect(renderMarkdown(markdown)).toBe(html);
  });

  it("keeps safe links and escapes titles", () => {
    const html = renderMarkdown(
      '[docs](https://example.com "a\\" onmouseover=\\"x")',
    );
    expect(html).toContain('<a href="https://example.com"');
    expect(html).not.toMatch(/onmouseover="/);
  });

  it("still renders code blocks escaped", () => {
    const html = renderMarkdown("```html\n<b>hi</b>\n```");
    // Highlighting wraps tokens in spans, so check escaping, not exact text.
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;");
    expect(html).toContain("hi");
    expect(html).toContain('data-language="html"');
  });
});

describe("isHostMethod", () => {
  it("allows listed git methods but not arbitrary git-prefixed names", () => {
    expect(isHostMethod("gitStatus")).toBe(true);
    expect(isHostMethod("gitAnythingElse")).toBe(false);
    expect(isHostMethod("constructor")).toBe(false);
  });
});

describe("code highlighting", () => {
  it("highlights known languages and keeps the source escaped", async () => {
    const { highlightCode } = await import(
      "../src/renderer/MarkdownMessage.js"
    );
    const html = highlightCode('const a = "<b>";', "typescript");
    expect(html).toContain("hljs-keyword");
    expect(html).toContain("&lt;b&gt;");
    expect(html).not.toContain("<b>");
    expect(highlightCode("<script>x</script>", "nolang")).toBe(
      "&lt;script&gt;x&lt;/script&gt;",
    );
  });
});
