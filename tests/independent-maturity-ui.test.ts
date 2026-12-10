import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { type Browser, chromium } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  independentEvidencePath,
  prepareIndependentEvidence,
} from "./independent-evidence-path.js";
import {
  installMaturityFixture,
  maturitySnapshot,
} from "./maturity-workspace.fixture";

let server: ViteDevServer;
let browser: Browser;
let url: string;
beforeAll(async () => {
  server = await createServer({
    logLevel: "error",
    server: { host: "127.0.0.1", port: 5318, strictPort: false },
  });
  await server.listen();
  url =
    "http://127.0.0.1:" + (server.httpServer!.address() as AddressInfo).port;
  browser = await chromium.launch({ headless: true });
  await prepareIndependentEvidence();
}, 30000);
afterAll(async () => {
  await browser?.close();
  await server?.close();
});
it("independently exercises source identity reload unknown-result query and keyboard focus", async () => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  try {
    await page.addInitScript(installMaturityFixture, maturitySnapshot);
    await page.goto(url);
    await page.getByRole("button", { name: "允许一次", exact: true }).waitFor();
    await page.reload();
    await page.getByRole("button", { name: "允许一次", exact: true }).waitFor();
    expect(await page.locator(".approval-center").innerText()).toContain("r2");
    await page.evaluate(() => {
      (window as any).maturityProbe.loseAck = true;
    });
    await page.getByRole("button", { name: "允许一次", exact: true }).click();
    await page
      .getByText("结果未知，必须先查询，操作不会自动重放。", { exact: false })
      .waitFor();
    expect(
      await page
        .getByRole("button", { name: "允许一次", exact: true })
        .isDisabled(),
    ).toBe(true);
    await page.getByRole("button", { name: "查询状态", exact: true }).focus();
    expect(
      await page.evaluate(() => document.activeElement?.textContent),
    ).toContain("查询状态");
    await page.screenshot({
      path: independentEvidencePath("ui-unknown-1440.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "查询状态", exact: true }).click();
    await page.waitForFunction(
      () => !document.querySelector(".approval-center article"),
    );
    expect(
      await page.evaluate(
        () =>
          (window as any).maturityProbe.requests.filter(
            (r: any) => r.method === "resolveApproval",
          ).length,
      ),
    ).toBe(1);
  } finally {
    await page.close();
  }
}, 20000);
it("keeps technical protocol details out of user-facing unknown-result summary", async () => {
  const page = await browser.newPage({
    viewport: { width: 1024, height: 768 },
  });
  try {
    await page.addInitScript(installMaturityFixture, maturitySnapshot);
    await page.goto(url);
    await page.getByRole("button", { name: "允许一次", exact: true }).waitFor();
    await page.evaluate(() => {
      (window as any).maturityProbe.loseAck = true;
    });
    await page.getByRole("button", { name: "允许一次", exact: true }).click();
    const alert = page.locator(".approval-center [role=alert]");
    await alert.waitFor();
    const text = await alert.innerText();
    await fs.writeFile(
      independentEvidencePath("ui-protocol-summary.json"),
      JSON.stringify({ text }, null, 2),
    );
    await page.screenshot({
      path: independentEvidencePath("ui-protocol-1024.png"),
      fullPage: true,
    });
    expect(text).not.toContain("TSUNAMI_REQUEST");
    const detail = alert.locator(".technical-error-details");
    expect(await detail.getAttribute("open")).toBeNull();
    await detail.locator("summary").focus();
    await page.keyboard.press("Enter");
    expect(await detail.locator("pre").innerText()).toContain(
      "REQUEST_TIMEOUT",
    );
    expect(await detail.locator("pre").innerText()).toContain("approval-op");
    await page.screenshot({
      path: independentEvidencePath("ui-technical-details.png"),
      fullPage: true,
    });
  } finally {
    await page.close();
  }
}, 20000);
it.each([
  { width: 1440, height: 900, scale: 1, language: "zh-CN" },
  { width: 1024, height: 768, scale: 1.25, language: "en-US" },
  { width: 800, height: 600, scale: 1.5, language: "zh-CN" },
])(
  "checks independent long-path layout and user-facing policy at $width / $scale",
  async ({ width, height, scale, language }) => {
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: scale,
    });
    try {
      const snapshot = structuredClone(maturitySnapshot);
      snapshot.settings.language = language as "zh-CN" | "en-US";
      const long = "C:/独立验证长路径/" + "nested-long-project-name/".repeat(8);
      snapshot.activeRuns![0]!.effectiveConfig!.projectRoot = long;
      await page.addInitScript(installMaturityFixture, snapshot);
      await page.goto(url);
      const policy = page.locator(".effective-policy");
      await policy.waitFor();
      const metrics = await page.evaluate(() => {
        const p = document.querySelector(".policy-summary")!;
        const actions = Array.from(
          document.querySelectorAll(
            ".approval-actions button,.run-status-bar button",
          ),
        ).map((e) => {
          const r = e.getBoundingClientRect();
          return {
            text: e.textContent,
            x: r.x,
            right: r.right,
            y: r.y,
            bottom: r.bottom,
            width: r.width,
            height: r.height,
          };
        });
        return {
          width: innerWidth,
          height: innerHeight,
          dpr: devicePixelRatio,
          scrollWidth: document.documentElement.scrollWidth,
          summary: p.textContent,
          fontSize: getComputedStyle(p).fontSize,
          actions,
        };
      });
      await fs.writeFile(
        independentEvidencePath("layout-" + width + ".json"),
        JSON.stringify(metrics, null, 2),
      );
      await page.screenshot({
        path: independentEvidencePath("layout-" + width + ".png"),
        fullPage: true,
      });
      expect(metrics.scrollWidth).toBeLessThanOrEqual(width + 1);
      expect(
        metrics.actions
          .filter((a) => a.width > 0)
          .every((a) => a.x >= 0 && a.right <= width + 1),
      ).toBe(true);
      expect(
        metrics.summary,
        "user-facing policy must map internal enums and budget fields to readable labels",
      ).not.toMatch(/trusted_local|{"tokens"/);
      expect(metrics.summary).toMatch(
        language === "zh-CN" ? /无系统隔离/ : /no OS isolation/,
      );
      const persisted = page.locator(".policy-persisted-details");
      await persisted.locator("summary").focus();
      await page.keyboard.press("Enter");
      expect(await persisted.locator("pre").innerText()).toContain(
        "trusted_local",
      );
      expect(await persisted.locator("pre").innerText()).toContain(long);
    } finally {
      await page.close();
    }
  },
  20000,
);
