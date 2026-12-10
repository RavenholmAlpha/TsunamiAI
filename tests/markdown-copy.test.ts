import { createServer } from "node:http";
import { build } from "esbuild";
import { chromium } from "playwright";
import { expect, it } from "vitest";

it.each(["zh-CN", "en-US"] as const)(
  "reports clipboard result truthfully in %s",
  async (language) => {
    const bundle = await build({
      entryPoints: ["tests/markdown-copy.fixture.tsx"],
      bundle: true,
      write: false,
      format: "esm",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
    });
    const server = createServer((req, res) => {
      const script = req.url === "/fixture.js";
      res.setHeader("content-type", script ? "text/javascript" : "text/html");
      res.end(
        script
          ? bundle.outputFiles[0]!.text
          : '<!doctype html><div id="root"></div><script type="module" src="/fixture.js"></script>',
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing fixture port");
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${address.port}/?language=${language}`);
      const copy = page.locator(".md-code-copy-btn");
      expect(await copy.getAttribute("aria-label")).toBe(
        language === "en-US" ? "Copy code" : "复制代码",
      );
      await copy.click();
      expect(await copy.isDisabled()).toBe(true);
      expect(await copy.innerText()).toContain(
        language === "en-US" ? "Copying" : "复制中",
      );
      expect(await page.locator("#received").innerText()).toBe(
        'console.log("fixture");',
      );
      await page.getByRole("button", { name: "Reject clipboard" }).click();
      await page
        .getByRole("button", {
          name: language === "en-US" ? "Copy failed, retry" : "复制失败，重试",
        })
        .waitFor();
      expect(await copy.isEnabled()).toBe(true);
      expect(await copy.getAttribute("class")).not.toContain("copied");
      await copy.click();
      await page.getByRole("button", { name: "Resolve clipboard" }).click();
      await page
        .getByRole("button", {
          name: language === "en-US" ? "Code copied" : "已复制代码",
        })
        .waitFor();
      expect(await copy.getAttribute("class")).toContain("copied");
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
  20000,
);
