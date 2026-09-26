import { marked } from "marked";
import { describe, expect, it } from "vitest";

describe("Markdown parsing in dialogue messages", () => {
  it("correctly parses headers, bold, italics, inline code, and lists", () => {
    const md = `# Title\n\nThis is **bold** and *italic* with \`inline_code\`.\n\n- Item 1\n- Item 2`;
    const html = marked.parse(md, { breaks: true, gfm: true }) as string;

    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<code>inline_code</code>");
    expect(html).toContain("<ul>");
    expect(html).toContain("<li>Item 1</li>");
    expect(html).toContain("<li>Item 2</li>");
  });

  it("handles tables and blockquotes", () => {
    const md = `> This is a quote\n\n| Header 1 | Header 2 |\n| --- | --- |\n| Cell 1 | Cell 2 |`;
    const html = marked.parse(md, { breaks: true, gfm: true }) as string;

    expect(html).toContain("<blockquote>");
    expect(html).toContain("<table>");
    expect(html).toContain("<th>Header 1</th>");
    expect(html).toContain("<td>Cell 1</td>");
  });

  it("handles fenced code blocks with language", () => {
    const b = "```";
    const md = `${b}typescript\nconst message: string = "hello";\n${b}`;
    const html = marked.parse(md, { breaks: true, gfm: true }) as string;

    expect(html).toContain('<pre><code class="language-typescript">');
    expect(html).toContain("const message: string = &quot;hello&quot;;");
  });
});
