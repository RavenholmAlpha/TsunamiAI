import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { PullRequestChecks } from "../src/renderer/PullRequestChecks.js";

it("expands CI evidence with keyboard without overflowing narrow screens", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [390, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.setContent(
        renderToStaticMarkup(
          <PullRequestChecks
            language="en-US"
            openExternal={() => undefined}
            checks={[
              {
                name: "integration-tests-".repeat(12),
                state: "failed",
                conclusion: "FAILURE",
                url: "https://example.test/details",
              },
              { name: "lint", state: "pending", conclusion: "IN_PROGRESS" },
            ]}
          />,
        ),
      );
      await page.locator("summary").focus();
      await page.keyboard.press("Enter");
      expect(await page.locator("details").getAttribute("open")).not.toBeNull();
      expect(
        await page.getByRole("button", { name: "Open details" }).isVisible(),
      ).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      const output = path.resolve("output/playwright/pr-checks");
      await fs.mkdir(output, { recursive: true });
      await page.screenshot({ path: path.join(output, `checks-${width}.png`) });
      await page.close();
    }
  } finally {
    await browser.close();
  }
}, 20000);

it("shows named CI outcomes without treating absent checks as successful", () => {
  const empty = renderToStaticMarkup(
    <PullRequestChecks
      checks={[]}
      language="en-US"
      openExternal={() => undefined}
    />,
  );
  expect(empty).toContain("No checks reported");
  expect(empty).not.toContain("Passed");
  const html = renderToStaticMarkup(
    <PullRequestChecks
      language="zh-CN"
      openExternal={() => undefined}
      checks={[
        {
          name: "unit <script>",
          state: "failed",
          conclusion: "FAILURE",
          url: "https://example.test/check",
        },
        { name: "lint", state: "pending", conclusion: "IN_PROGRESS" },
      ]}
    />,
  );
  expect(html).toContain("检查详情");
  expect(html).toContain("失败");
  expect(html).toContain("等待");
  expect(html).toContain("打开详情");
  expect(html).not.toContain("<script>");
  expect(html).toContain("unit &lt;script&gt;");
});
