import type { AddressInfo } from "node:net";
import { type Browser, chromium } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  installMaturityFixture,
  maturitySnapshot,
} from "./maturity-workspace.fixture";
import {
  prepareRound3Evidence,
  round3EvidencePath,
} from "./repair-round3-evidence";

let server: ViteDevServer;
let browser: Browser;
let url = "";
beforeAll(async () => {
  server = await createServer({
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  await server.listen();
  url =
    "http://127.0.0.1:" + (server.httpServer!.address() as AddressInfo).port;
  browser = await chromium.launch({ headless: true });
  await prepareRound3Evidence();
}, 30000);
afterAll(async () => {
  await browser?.close();
  await server?.close();
});

async function expectPointerHit(
  page: import("playwright").Page,
  selector: string,
) {
  const target = page.locator(selector);
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  expect(box).not.toBeNull();
  const hit = await page.evaluate(
    ({ selector, box }) => {
      const target = document.querySelector(selector)!;
      const element = document.elementFromPoint(
        box.x + box.width / 2,
        box.y + box.height / 2,
      );
      const scroll = target.closest(
        ".conversation-scroll",
      ) as HTMLElement | null;
      const wrapper = target.closest(
        ".conversation-scroll-wrapper",
      ) as HTMLElement | null;
      const column = target.closest(
        ".conversation-column",
      ) as HTMLElement | null;
      const style = (node: HTMLElement | null) =>
        node
          ? {
              rect: node.getBoundingClientRect().toJSON(),
              flex: getComputedStyle(node).flex,
              minHeight: getComputedStyle(node).minHeight,
              position: getComputedStyle(node).position,
            }
          : null;
      return {
        isTargetHit: Boolean(
          element && (element === target || target.contains(element)),
        ),
        element: element
          ? {
              tag: element.tagName,
              className: String((element as HTMLElement).className),
            }
          : null,
        target: {
          tag: target.tagName,
          className: String((target as HTMLElement).className),
        },
        rect: target.getBoundingClientRect().toJSON(),
        scrollRect: scroll?.getBoundingClientRect().toJSON(),
        scrollTop: scroll?.scrollTop,
        wrapper: style(wrapper),
        column: style(column),
        composer: style(
          column?.querySelector(".composer-wrap") as HTMLElement | null,
        ),
        policy: style(
          column?.querySelector(".execution-policy") as HTMLElement | null,
        ),
        header: style(
          column?.querySelector(".conversation-header") as HTMLElement | null,
        ),
      };
    },
    { selector, box: box! },
  );
  expect(hit.isTargetHit, JSON.stringify(hit)).toBe(true);
}

it.each([
  [1440, 900],
  [1024, 768],
  [800, 600],
])(
  "keeps history and collaboration questions pointer- and keyboard-reachable with long persisted policy at %sx%s",
  async (width, height) => {
    const snapshot = structuredClone(maturitySnapshot);
    snapshot.activeRuns![0]!.effectiveConfig!.projectRoot =
      "C:/fixture/long-strategy/" +
      "nested-policy-and-project-path/".repeat(10);
    snapshot.activeRuns![0]!.effectiveConfig!.limits = {
      steps: 1200,
      tokens: 500000,
      timeMs: 7200000,
      concurrency: 8,
    };
    const page = await browser.newPage({ viewport: { width, height } });
    try {
      await page.addInitScript(installMaturityFixture, snapshot);
      await page.goto(url);
      const approval = page.getByRole("button", {
        name: "允许一次",
        exact: true,
      });
      await approval.waitFor();
      await page
        .locator(".collaboration-panel input[type=radio]")
        .first()
        .waitFor();
      const history = page.getByRole("button", {
        name: "加载更早记录",
        exact: true,
      });
      await history.waitFor();
      await expectPointerHit(page, ".conversation-content > button");
      const before = await page.evaluate(
        () =>
          (window as any).maturityProbe.requests.filter(
            (r: any) => r.method === "listSessionMessages",
          ).length,
      );
      await history.click();
      await expect
        .poll(async () =>
          page.evaluate(
            () =>
              (window as any).maturityProbe.requests.filter(
                (r: any) => r.method === "listSessionMessages",
              ).length,
          ),
        )
        .toBeGreaterThan(before);

      const firstRadio = page.getByRole("radio", {
        name: "仅当前项目",
        exact: true,
      });
      const secondRadio = page.getByRole("radio", {
        name: "取消变更",
        exact: true,
      });
      await expectPointerHit(
        page,
        ".collaboration-panel fieldset label:first-of-type",
      );
      await firstRadio.check();
      expect(await firstRadio.isChecked()).toBe(true);
      await secondRadio.focus();
      expect(
        await secondRadio.evaluate(
          (element) => element === document.activeElement,
        ),
      ).toBe(true);
      await page.keyboard.press("Space");
      expect(await secondRadio.isChecked()).toBe(true);
      await page.screenshot({
        path: round3EvidencePath(
          "composer-overlap-" + width + "x" + height + ".png",
        ),
        fullPage: true,
      });
    } finally {
      await page.close();
    }
  },
  20000,
);
