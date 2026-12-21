import type { AddressInfo } from "node:net";
import { type Browser, chromium } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installReadabilityFixture } from "./maturity-readability.fixture";
import { installMaturityFixture } from "./maturity-workspace.fixture";
import {
  installLibraryFixture,
  type LibraryFixture,
} from "./sci-library.fixture";

let server: ViteDevServer;
let browser: Browser;
let url = "";
beforeAll(async () => {
  server = await createServer({
    logLevel: "error",
    server: { host: "127.0.0.1", port: 5341, strictPort: false },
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

/** Controls of the task area whose right end is cut off or under the dock. */
function cutOffControls() {
  const column = document.querySelector(".conversation-column")!;
  const dock = document.querySelector(".right-dock")!.getBoundingClientRect();
  const out: string[] = [];
  for (const control of column.querySelectorAll<HTMLElement>(
    "button,summary,textarea,input,[role=combobox]",
  )) {
    if (!control.checkVisibility({ visibilityProperty: true })) continue;
    let { right } = control.getBoundingClientRect();
    let limit = dock.left;
    for (
      let box = control.parentElement!;
      column.contains(box);
      box = box.parentElement!
    ) {
      const { overflowX } = getComputedStyle(box);
      const edge = box.getBoundingClientRect().right;
      // What lies outside a scrolling area can be scrolled into view.
      if (overflowX === "auto" || overflowX === "scroll")
        right = Math.min(right, edge);
      else if (overflowX !== "visible") limit = Math.min(limit, edge);
    }
    if (right > limit + 1)
      out.push(
        `${(control.getAttribute("aria-label") ?? control.textContent ?? "").trim()} ends at ${Math.round(right)}, visible up to ${Math.round(limit)}`,
      );
  }
  return out;
}

describe("task area in narrow windows", { timeout: 30000 }, () => {
  // 720 is the minimum of a session window; 819 is the main window's minimum
  // at 125% zoom.
  it.each([
    [720, "zh-CN"],
    [720, "en-US"],
    [819, "zh-CN"],
    [819, "en-US"],
    [1024, "zh-CN"],
    [1024, "en-US"],
    [1280, "zh-CN"],
    [1280, "en-US"],
    [1440, "zh-CN"],
    [1440, "en-US"],
  ] as const)(
    "keeps every control reachable at %s px in %s",
    async (width, language) => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      page.setDefaultTimeout(5000);
      page.setDefaultNavigationTimeout(20000);
      try {
        await page.addInitScript(
          installMaturityFixture,
          installReadabilityFixture("/work/project", language, "light"),
        );
        await page.goto(url);
        await page
          .getByRole("button", {
            name: language === "zh-CN" ? "允许一次" : "Allow once",
            exact: true,
          })
          .waitFor();
        expect(await page.evaluate(cutOffControls)).toEqual([]);
        await page
          .getByRole("button", {
            name: language === "zh-CN" ? "解题报告" : "Solve Report",
            exact: true,
          })
          .last()
          .click();
        await page.locator(".right-dock.open .right-dock-panel").waitFor();
        await page.waitForTimeout(400);
        // Up to 800 px the open panel is a sheet over the task area.
        if (width > 800)
          expect(await page.evaluate(cutOffControls)).toEqual([]);
        else {
          await page
            .getByRole("button", {
              name: language === "zh-CN" ? "关闭面板" : "Close panel",
              exact: true,
            })
            .last()
            .click();
          expect(await page.evaluate(cutOffControls)).toEqual([]);
        }
      } finally {
        await page.close();
      }
    },
  );
});

/** Controls that are shown but cannot be clicked at both ends where they are now. */
function unreachable(selector: string) {
  return [...document.querySelectorAll<HTMLElement>(selector)]
    .filter((control) => {
      if (!control.checkVisibility({ visibilityProperty: true })) return false;
      const { left, right, top, bottom } = control.getBoundingClientRect();
      return [left + 4, right - 4].some((x) => {
        const hit = document.elementFromPoint(x, (top + bottom) / 2);
        return !hit || !control.contains(hit) || bottom > innerHeight;
      });
    })
    .map((control) =>
      (control.getAttribute("aria-label") ?? control.textContent ?? "").trim(),
    );
}

describe("a failed request in a zoomed window", { timeout: 30000 }, () => {
  // The size of the window on the screen; the page is zoomed in.
  it.each([
    [1440, 900, 1, "zh-CN"],
    [800, 800, 1, "zh-CN"],
    [1440, 800, 1.5, "zh-CN"],
    [1440, 800, 1.5, "en-US"],
    [1200, 800, 1.5, "zh-CN"],
    [1200, 800, 1.5, "en-US"],
    [1024, 680, 1.5, "zh-CN"],
    [1024, 680, 1.5, "en-US"],
  ] as const)(
    "leaves everything reachable at %s x %s px and zoom %s in %s",
    async (width, height, zoom, language) => {
      const page = await browser.newPage({
        viewport: {
          width: Math.round(width / zoom),
          height: Math.round(height / zoom),
        },
        deviceScaleFactor: zoom,
      });
      page.setDefaultTimeout(5000);
      page.setDefaultNavigationTimeout(20000);
      const zh = language === "zh-CN";
      try {
        await page.addInitScript(installLibraryFixture, {
          language,
          projectName: "classical-mechanics-of-rigid-body-notes-课程笔记整理",
        });
        await page.goto(url);
        await page.locator(".conversation-column .composer textarea").waitFor();
        await page.evaluate(() =>
          (window as unknown as { library: LibraryFixture }).library.refuse(
            "enqueueMessage",
            `Error invoking remote method 'tsunami:request': Error: Invalid parameter: mode must be one of plan, execute, goal\n[TSUNAMI_REQUEST:${JSON.stringify({ code: "REQUEST_FAILED", outcome: "not_started", operationId: "op-1" })}]`,
          ),
        );
        await page
          .locator(".conversation-column .composer textarea")
          .fill("Derive the spectrum");
        await page.locator(".conversation-column .send-button").click();
        await page.locator(".request-failure").waitFor();
        const always =
          ".breadcrumb-btn, .request-failure summary, .request-failure button, .composer button";
        expect(await page.evaluate(unreachable, always)).toEqual([]);
        await page.locator(".request-failure summary").click();
        expect(
          await page.evaluate(unreachable, ".composer .send-button"),
        ).toEqual([]);

        await page.locator(".request-failure-close").click();
        await page
          .locator(".right-dock-rail")
          .getByRole("button", {
            name: zh ? "文献与路由" : "Literature & Route",
          })
          .click();
        await page
          .locator(".right-dock.open .sci-global-banner")
          .first()
          .waitFor();
        await page.waitForTimeout(400);
        expect(
          await page.evaluate(
            unreachable,
            ".right-dock-header button, .right-dock.open [role=tab], .sci-scope-pill",
          ),
        ).toEqual([]);
        expect(
          await page.evaluate(() =>
            [...document.querySelectorAll(".sci-kb-kpi-value")]
              .filter(
                (value) =>
                  value.scrollWidth > value.clientWidth ||
                  value.getBoundingClientRect().right >
                    value.parentElement!.getBoundingClientRect().right,
              )
              .map((value) => value.textContent),
          ),
        ).toEqual([]);
        expect(
          await page.evaluate(() =>
            [...document.querySelectorAll(".policy-chip-value")]
              .filter((value) => value.getBoundingClientRect().width < 40)
              .map((value) => value.textContent),
          ),
        ).toEqual([]);
      } finally {
        await page.close();
      }
    },
  );

  it.each([
    [1024, 800, 1],
    [1280, 800, 1.5],
  ] as const)(
    "leaves the way out of an unanswered message reachable at %s x %s px and zoom %s",
    async (width, height, zoom) => {
      const page = await browser.newPage({
        viewport: {
          width: Math.round(width / zoom),
          height: Math.round(height / zoom),
        },
        deviceScaleFactor: zoom,
      });
      page.setDefaultTimeout(5000);
      page.setDefaultNavigationTimeout(20000);
      try {
        await page.addInitScript(() => {
          localStorage.setItem("tsunami_right_dock_panel", "literature");
        });
        await page.addInitScript(installLibraryFixture, {
          language: "en-US" as const,
        });
        await page.goto(url);
        const input = page.locator(".conversation-column .composer textarea");
        await input.waitFor();
        await page.evaluate(() =>
          (window as unknown as { library: LibraryFixture }).library.refuse(
            "enqueueMessage",
            `Error invoking remote method 'tsunami:request': HostRequestError: ${JSON.stringify({ code: "REQUEST_TIMEOUT", outcome: "unknown", operationId: "op-1" })}`,
          ),
        );
        await input.fill("Derive the spectrum");
        await page.locator(".conversation-column .send-button").click();
        const cancel = page.getByRole("button", { name: "Cancel submission" });
        await cancel.waitFor();
        await page.locator(".request-failure summary").click();
        expect(
          await page.evaluate(unreachable, ".composer .send-button"),
        ).toEqual([]);
        // The rest of the column scrolls behind the composer.
        await cancel.click({ trial: true });
        await page
          .getByRole("button", { name: "Retry original request" })
          .click({ trial: true });
        expect(
          await page
            .locator(".conversation-scroll-wrapper")
            .evaluate((area) => area.clientHeight),
        ).toBeGreaterThanOrEqual(100);
      } finally {
        await page.close();
      }
    },
  );
});
