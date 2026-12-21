import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApprovalArguments } from "../src/renderer/ApprovalArguments.js";

const command = `echo ${"x".repeat(500)}; Remove-Item important.txt`;
describe("approval full argument review", () => {
  it("preserves the command tail and additional arguments as escaped text", () => {
    const html = renderToStaticMarkup(
      <ApprovalArguments
        language="en-US"
        args={{
          command,
          cwd: "C:/project",
          extra: "<script>alert(1)</script>",
        }}
      />,
    );
    expect(html).toContain("Full operation and arguments");
    expect(html).toContain("Remove-Item important.txt");
    expect(html).toContain("C:/project");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(
      renderToStaticMarkup(<ApprovalArguments language="zh-CN" args={null} />),
    ).toBe("");
  });

  it("shows the code of a script, not only the title the agent gave it", () => {
    const code = "import os\nos.remove('library.db')";
    expect(
      renderToStaticMarkup(
        <ApprovalArguments
          language="zh-CN"
          args={{ title: "Plot the spectrum", code }}
        />,
      ),
    ).toContain(
      `<code class="approval-banner-args">${renderToStaticMarkup(<>{code}</>)}</code>`,
    );
  });

  it("supports keyboard expansion and bounded content on desktop and narrow screens", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      for (const width of [1440, 390]) {
        const page = await browser.newPage({
          viewport: { width, height: 900 },
        });
        await page.setContent(
          `<style>body{margin:16px;font:14px sans-serif}.approval-banner-args{display:block;white-space:pre-wrap;overflow-wrap:anywhere}summary{cursor:pointer}</style>` +
            renderToStaticMarkup(
              <ApprovalArguments
                language="en-US"
                args={{ command, content: "<script>unsafe</script>" }}
              />,
            ),
        );
        const details = page.locator("details");
        expect(await details.getAttribute("open")).toBeNull();
        await page.locator("summary").focus();
        await page.keyboard.press("Enter");
        expect(await details.getAttribute("open")).not.toBeNull();
        expect(await page.locator("pre").first().innerText()).toBe(command);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true);
        const output = path.resolve("output/playwright/approval-review");
        await fs.mkdir(output, { recursive: true });
        await page.screenshot({
          path: path.join(output, `full-arguments-${width}.png`),
          fullPage: true,
        });
        await page.close();
      }
    } finally {
      await browser.close();
    }
  }, 20000);
});
