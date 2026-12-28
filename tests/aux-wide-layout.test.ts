import type { AddressInfo } from "node:net";
import { type Browser, chromium, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  installMaturityFixture,
  maturitySnapshot,
} from "./maturity-workspace.fixture";

/**
 * Regression: auxiliary pages used percentage left/right padding computed from
 * the main area while capping themselves at 820px. On a maximized window the
 * padding exceeded the cap, the content box collapsed to zero and every line
 * wrapped one character per row. The frame now uses fixed gutters and centres a
 * max-width child instead, so the reading column must stay usable at any width.
 */

let server: ViteDevServer;
let browser: Browser;
let url: string;

beforeAll(async () => {
  server = await createServer({
    logLevel: "error",
    server: { host: "127.0.0.1", port: 5198, strictPort: false },
  });
  await server.listen();
  url =
    "http://127.0.0.1:" + (server.httpServer!.address() as AddressInfo).port;
  browser = await chromium.launch({ headless: true });
}, 30000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

async function open(width: number, height: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(8000);
  await page.addInitScript(installMaturityFixture, maturitySnapshot);
  await page.goto(url, { timeout: 25_000 });
  await page.locator(".app-shell").first().waitFor();
  return page;
}

async function contentWidth(page: Page): Promise<number> {
  return page.evaluate(() => {
    const aux = document.querySelector<HTMLElement>(".aux-view");
    if (!aux) return 0;
    const style = getComputedStyle(aux);
    return (
      aux.clientWidth -
      Number.parseFloat(style.paddingLeft) -
      Number.parseFloat(style.paddingRight)
    );
  });
}

describe("auxiliary pages on a maximized window", () => {
  it.each([
    [2437, 1021],
    [1920, 1080],
    [1440, 900],
  ])("keeps a usable reading column at %sx%s", async (width, height) => {
    const page = await open(width, height);
    try {
      await page.locator('.activity-bar-btn[title="设置"]').click();
      await page.getByRole("tab", { name: "外观", exact: true }).click();
      await page.waitForTimeout(300);
      const frame = await contentWidth(page);
      const view = await page
        .locator(".appearance-settings-view")
        .boundingBox();
      expect(frame).toBeGreaterThan(320);
      expect(view).not.toBeNull();
      expect(view!.width).toBeGreaterThan(320);
      // Nothing may spill outside the page frame horizontally.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
    } finally {
      await page.close();
    }
  });

  it("centres the goals page and keeps its cards inside the column", async () => {
    const page = await open(2437, 1021);
    try {
      await page.locator('.activity-bar-btn[title="设置"]').click();
      await page.getByRole("tab", { name: "常规", exact: true }).click();
      await page
        .locator(".settings-management-links button", {
          hasText: "长期目标",
        })
        .click();
      await page.waitForTimeout(400);
      const bounds = await page.evaluate(() => {
        const aux = document.querySelector<HTMLElement>(".aux-view");
        const first = aux?.firstElementChild as HTMLElement | undefined;
        if (!aux || !first) return undefined;
        const frame = aux.getBoundingClientRect();
        const content = first.getBoundingClientRect();
        return {
          frameLeft: frame.left,
          frameRight: frame.right,
          contentLeft: content.left,
          contentRight: content.right,
          contentWidth: content.width,
        };
      });
      expect(bounds).toBeDefined();
      expect(bounds!.contentWidth).toBeGreaterThan(600);
      expect(bounds!.contentWidth).toBeLessThanOrEqual(1000);
      // The column is inside the frame and roughly centred (20px tolerance).
      expect(bounds!.contentLeft).toBeGreaterThanOrEqual(bounds!.frameLeft);
      expect(bounds!.contentRight).toBeLessThanOrEqual(bounds!.frameRight);
      const leftGap = bounds!.contentLeft - bounds!.frameLeft;
      const rightGap = bounds!.frameRight - bounds!.contentRight;
      expect(Math.abs(leftGap - rightGap)).toBeLessThanOrEqual(40);
    } finally {
      await page.close();
    }
  });
});
