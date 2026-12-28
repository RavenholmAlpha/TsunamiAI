import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  installMaturityFixture,
  maturitySnapshot,
} from "./maturity-workspace.fixture";

const workspaceEvidence = path.resolve(
  "output/ui-maturity-repair",
  new Date().toISOString().replace(/[:.]/g, "-") + "-" + randomUUID(),
);

let server: ViteDevServer;
let browser: Browser;
let url: string;
beforeAll(async () => {
  server = await createServer({
    logLevel: "error",
    server: { host: "127.0.0.1", port: 5197, strictPort: false },
  });
  await server.listen();
  url =
    "http://127.0.0.1:" + (server.httpServer!.address() as AddressInfo).port;
  browser = await chromium.launch({ headless: true });
  await fs.mkdir(workspaceEvidence, { recursive: true });
}, 30000);
afterAll(async () => {
  await browser?.close();
  await server?.close();
});
async function open(width = 1440, height = 900, zoom = 1, english = false) {
  const page = await browser.newPage({
    viewport: {
      width: Math.floor(width / zoom),
      height: Math.floor(height / zoom),
    },
    deviceScaleFactor: zoom,
  });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installMaturityFixture, {
    ...maturitySnapshot,
    settings: {
      ...maturitySnapshot.settings,
      ...(english
        ? { language: "en-US" as const, theme: "dark" as const }
        : {}),
    },
  });
  await page.goto(url, { timeout: 25_000 });
  await page.locator(".composer textarea").first().waitFor();
  await page
    .getByRole("button", {
      name: english ? "Allow once" : "允许一次",
      exact: true,
    })
    .waitFor();

  return page;
}
async function requests(page: Page, method: string) {
  return page.evaluate(
    (method) =>
      (window as any).maturityProbe.requests.filter(
        (item: any) => item.method === method,
      ),
    method,
  );
}
async function screenshot(page: Page, name: string) {
  await page.screenshot({
    path: path.join(workspaceEvidence, name + ".png"),
    fullPage: true,
  });
}

describe("maturity source-rendered workspace", { timeout: 20000 }, () => {
  it("restores approvals on remount, identifies foreign source and stops current waiting run", async () => {
    const page = await open();
    try {
      expect(await page.locator(".approval-center").innerText()).toContain(
        "worker-2",
      );
      expect(await page.locator(".approval-center").innerText()).toContain(
        "C:/fixture/other-project",
      );
      await page.reload();
      await page
        .getByRole("button", { name: "允许一次", exact: true })
        .waitFor();
      await page
        .locator(".run-status-bar")
        .getByRole("button", { name: "停止当前任务" })
        .click();
      expect((await requests(page, "abortRun"))[0].params.runId).toBe("r1");
      expect(await page.locator(".approval-center").innerText()).toContain(
        "r2",
      );
    } finally {
      await page.close();
    }
  });
  it("locks duplicate approval, retains unknown outcome, reconciles without replay", async () => {
    const page = await open();
    try {
      await page.evaluate(() => {
        (window as any).maturityProbe.hold = true;
        (window as any).maturityProbe.loseAck = true;
      });
      await page.getByRole("button", { name: "允许一次", exact: true }).click();
      expect(
        await page
          .getByRole("button", { name: "允许一次", exact: true })
          .isDisabled(),
      ).toBe(true);
      expect(
        await page
          .getByRole("button", { name: "终止来源任务", exact: true })
          .isEnabled(),
      ).toBe(true);
      expect(await requests(page, "resolveApproval")).toHaveLength(1);
      await page.evaluate(() => (window as any).maturityProbe.release());
      await page.getByText("结果未知，必须先查询", { exact: false }).waitFor();
      await screenshot(page, "approval-unknown");
      await page
        .getByRole("button", { name: "查询状态", exact: true })
        .first()
        .click();
      await expect.poll(() => page.locator(".approval-banner").count()).toBe(0);
      expect(await requests(page, "resolveApproval")).toHaveLength(1);
      expect((await requests(page, "resolveApproval"))[0].params).toMatchObject(
        { approvalId: "approval-other", expectedRevision: 1 },
      );
    } finally {
      await page.close();
    }
  });
  it("paginates equal-time messages and reports frame failure without an empty claim", async () => {
    const page = await open();
    try {
      await page
        .getByRole("button", { name: "加载更早记录", exact: true })
        .click();
      const pages = await requests(page, "listSessionMessages");
      expect(
        pages.some((item: any) => item.params.beforeCursor === "older"),
      ).toBe(true);
      await page.evaluate(() => {
        (window as any).maturityProbe.historyError = true;
      });
      await page.getByRole("button", { name: "转到来源", exact: true }).click();
      await page
        .getByText("RESPONSE_FRAME_TOO_LARGE", { exact: false })
        .waitFor();
      expect(await page.locator(".empty-session").count()).toBe(0);
      await screenshot(page, "history-frame-error");
    } finally {
      await page.close();
    }
  });
  it("answers a durable question and approves only an edited current plan version", async () => {
    const page = await open();
    try {
      await page
        .getByRole("radio", { name: "仅当前项目", exact: true })
        .check();
      await page.getByRole("button", { name: "提交回答", exact: true }).click();
      await expect
        .poll(async () => (await requests(page, "answerInteraction")).length)
        .toBe(1);
      await page.getByRole("button", { name: "修改", exact: true }).click();
      await page
        .getByLabel("修改计划", { exact: true })
        .fill("1. 验证新的批准版本");
      expect(
        await page
          .getByRole("button", { name: "批准此版本", exact: true })
          .isDisabled(),
      ).toBe(true);
      await page
        .getByRole("button", { name: "保存新版本", exact: true })
        .click();
      await page
        .getByRole("button", { name: "批准此版本", exact: true })
        .click();
      await page.locator(".collaboration-panel summary").last().click();
      await page
        .getByRole("button", { name: "执行批准版本", exact: true })
        .click();
      await expect
        .poll(async () => (await requests(page, "sendMessage")).length)
        .toBe(1);
      expect((await requests(page, "sendMessage"))[0].params).toMatchObject({
        planVersion: 2,
        planDigest: "digest-v2",
        permissionMode: "ask",
        executionMode: "trusted_local",
      });
    } finally {
      await page.close();
    }
  });
  it("configures Goal budget without clearing evidence and requires audited unverified acceptance", async () => {
    const page = await open();
    try {
      await page
        .getByRole("navigation", { name: "任务工作流" })
        .getByRole("button", { name: "验证", exact: true })
        .click();
      await page.getByRole("button", { name: "配置预算", exact: true }).click();
      const dialog = page.getByRole("dialog", {
        name: "配置预算（保留已用额度）",
      });
      await dialog.getByLabel("Tokens", { exact: true }).fill("500000");
      await dialog
        .getByRole("button", { name: "配置预算（保留已用额度）", exact: true })
        .click();
      await dialog.waitFor({ state: "detached" });
      expect(
        (await requests(page, "updateGoal"))[0].params.budget,
      ).toMatchObject({ tokens: 500000, steps: 20, concurrency: 2 });
      await page.getByRole("button", { name: "解除阻塞", exact: true }).click();
      const recovery = page.getByRole("dialog", { name: "解除阻塞并暂停" });
      await recovery
        .getByLabel("原因（将保留审计记录）")
        .fill("已核实阻塞已解除，保持预算账本");
      await recovery
        .getByRole("button", { name: "解除阻塞并暂停", exact: true })
        .click();
      await recovery.waitFor({ state: "detached" });
      expect(
        await page
          .getByRole("button", { name: "恢复", exact: true })
          .isVisible(),
      ).toBe(true);
      await screenshot(page, "goal-budget-and-evidence");
      await page.evaluate(() => {
        const goal = (window as any).maturityProbe.snapshot.goals[0];
        goal.status = "active";
        goal.allowedActions = [
          "accept_unverified",
          "pause",
          "cancel",
          "verify",
          "configure_budget",
        ];
        window.dispatchEvent(new Event("focus"));
      });
      await page
        .getByRole("button", { name: "人工接受（未验证）", exact: true })
        .click();
      const accept = page.getByRole("dialog", {
        name: "人工接受（未验证）",
        exact: true,
      });
      expect(
        await accept
          .getByRole("button", { name: "人工接受（未验证）", exact: true })
          .isDisabled(),
      ).toBe(true);
      await accept
        .getByLabel("原因（将保留审计记录）")
        .fill("接受缺失验证的交付风险");
      await accept
        .getByRole("button", { name: "人工接受（未验证）", exact: true })
        .click();
      await accept.waitFor({ state: "detached" });
      await expect
        .poll(() => page.locator(".goal-quality").innerText())
        .toContain("人工接受（未验证）");
      expect(
        (await requests(page, "acceptGoalUnverified"))[0].params.reason,
      ).toBe("接受缺失验证的交付风险");
      await screenshot(page, "goal-accepted-unverified");
    } finally {
      await page.close();
    }
  });
  it("keeps the persisted current-run policy pinned after settings change", async () => {
    const page = await open();
    try {
      await expect
        .poll(() => page.locator(".effective-policy").innerText())
        .toContain("pinned-fixture-model");
      const persistedDetails = page.locator(".policy-persisted-details");
      const detailsSummary = persistedDetails.locator("summary");
      await detailsSummary.focus();
      await page.keyboard.press("Enter");
      expect(await persistedDetails.locator("pre").innerText()).toContain(
        '"model": "pinned-fixture-model"',
      );
      await page.evaluate(() => {
        const snapshot = (window as any).maturityProbe.snapshot;
        snapshot.settings.permissionMode = "full";
        snapshot.providers[0].modelId = "changed-next-model";
        window.dispatchEvent(new Event("focus"));
      });
      await expect
        .poll(() => page.locator(".execution-policy").innerText())
        .toContain("changed-next-model");
      expect(await page.locator(".effective-policy").innerText()).toContain(
        "pinned-fixture-model",
      );
      expect(await page.locator(".effective-policy").innerText()).toContain(
        "权限",
      );
      expect(await persistedDetails.locator("pre").innerText()).toContain(
        '"permissionMode": "ask"',
      );
      expect(await page.locator(".effective-policy").innerText()).not.toContain(
        "changed-next-model",
      );
      await screenshot(page, "pinned-effective-policy");
    } finally {
      await page.close();
    }
  });
  it("measures readable key workflow text contrast in light and dark defaults", async () => {
    for (const english of [false, true]) {
      const page = await open(1280, 800, 1, english);
      try {
        const ratios = await page.evaluate(() => {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 1;
          const context = canvas.getContext("2d")!;
          const rgba = (color: string) => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            return [...context.getImageData(0, 0, 1, 1).data];
          };
          const luminance = (color: number[]) =>
            color
              .slice(0, 3)
              .map((value) => value / 255)
              .map((value) =>
                value <= 0.04045
                  ? value / 12.92
                  : ((value + 0.055) / 1.055) ** 2.4,
              )
              .reduce(
                (sum, value, index) =>
                  sum + value * [0.2126, 0.7152, 0.0722][index]!,
                0,
              );
          return [
            ".approval-content summary",
            ".effective-policy",
            ".task-workflow button[aria-current=page]",
          ].map((selector) => {
            const element = document.querySelector(selector)!;
            const foreground = rgba(getComputedStyle(element).color);
            let parent: Element | null = element;
            let background = [255, 255, 255, 255];
            while (parent) {
              const color = rgba(getComputedStyle(parent).backgroundColor);
              if (color[3] === 255) {
                background = color;
                break;
              }
              parent = parent.parentElement;
            }
            const a = luminance(foreground),
              b = luminance(background);
            return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          });
        });
        expect(Math.min(...ratios)).toBeGreaterThanOrEqual(4.5);
      } finally {
        await page.close();
      }
    }
  });
  it("reads a 595018-byte UTF-8 message in both main chat and Dock", async () => {
    const page = await open();
    const longText = "中文😀".repeat(59501) + "中文ab";
    const utf8Bytes = Buffer.byteLength(longText, "utf8");
    expect(utf8Bytes).toBe(595018);
    const sha256 = createHash("sha256").update(longText, "utf8").digest("hex");
    const readInSegments = async (reader: import("playwright").Locator) => {
      const complete = reader.locator("pre");
      let previousOffset = 0;
      for (let i = 0; i < 10 && !(await complete.count()); i++) {
        const next = reader.getByRole("button", {
          name: /读取完整消息|继续读取下一段/,
        });
        try {
          await next.click();
        } catch (error) {
          if (await complete.count()) break;
          const diagnostics = await reader.evaluate((element) => {
            const root = element as HTMLElement;
            const button = root.querySelector("button");
            const pre = root.querySelector("pre");
            const rect = button?.getBoundingClientRect();
            const hit = rect
              ? document.elementFromPoint(
                  rect.x + rect.width / 2,
                  rect.y + rect.height / 2,
                )
              : null;
            const requests = (window as any).maturityProbe.requests.filter(
              (item: any) => item.method === "readMessageContent",
            );
            return {
              status: root.querySelector('[role="status"]')?.textContent,
              preBytes: pre
                ? new TextEncoder().encode(pre.textContent ?? "").byteLength
                : 0,
              buttonText: button?.textContent,
              hit: hit
                ? {
                    tag: hit.tagName,
                    className: String((hit as HTMLElement).className),
                  }
                : null,
              readRequests: requests.length,
              lastOffset: requests.at(-1)?.params.byteOffset,
            };
          });
          throw new Error(
            "Segment click " +
              i +
              ": " +
              JSON.stringify(diagnostics) +
              ": " +
              String(error),
          );
        }
        await expect
          .poll(async () => {
            if (await complete.count()) return utf8Bytes;
            const status = await reader
              .locator('[role="status"]')
              .first()
              .innerText();
            const match = status.match(/已读取\s+([\d,]+)/);
            return match ? Number(match[1]!.replaceAll(",", "")) : 0;
          })
          .toBeGreaterThan(previousOffset);
        previousOffset = (await complete.count())
          ? utf8Bytes
          : Number(
              (await reader.locator('[role="status"]').first().innerText())
                .match(/已读取\s+([\d,]+)/)?.[1]
                ?.replaceAll(",", "") ?? 0,
            );
      }
      expect(await complete.count()).toBe(1);
      const restored = (await complete.textContent()) ?? "";
      expect(restored).toBe(longText);
      expect(Buffer.byteLength(restored, "utf8")).toBe(utf8Bytes);
      expect(createHash("sha256").update(restored, "utf8").digest("hex")).toBe(
        sha256,
      );
    };
    try {
      await page.evaluate(
        ({ text, sha256 }) => {
          const probe = (window as any).maturityProbe;
          probe.longHistorySession = "s1";
          probe.longHistoryText = text;
          probe.longHistorySha256 = sha256;
        },
        { text: longText, sha256 },
      );

      await page
        .getByRole("button", { name: "加载更早记录", exact: true })
        .click();
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as any).maturityProbe.longHistoryPageDelivered,
          ),
        )
        .toBe(true);
      const marker = "完整消息正文超出历史页预算";
      const mainReader = page
        .locator('[data-message-id="round3-long-message"]')
        .locator(".message-content-reader");
      await mainReader.getByRole("button", { name: /读取完整消息/ }).waitFor();
      await readInSegments(mainReader);

      await page.getByRole("button", { name: "聊天", exact: true }).click();
      const dock = page.locator(".dock-chat");
      await dock.waitFor();
      await dock
        .getByRole("button", { name: "加载更早记录", exact: true })
        .click();
      const dockRows = dock.locator(".dock-chat-message");
      const dockTexts = await dockRows.allTextContents();
      const dockMessageIndex = dockTexts.findIndex((content) =>
        content.includes(marker),
      );
      expect(dockMessageIndex).toBeGreaterThanOrEqual(0);
      const dockReader = dockRows
        .nth(dockMessageIndex)
        .locator(".message-content-reader");
      await dockReader.getByRole("button", { name: /读取完整消息/ }).waitFor();
      await readInSegments(dockReader);
    } finally {
      await page.close();
    }
  }, 60000);
  it("keeps English dark controls labelled and keyboard reachable", async () => {
    const page = await open(1280, 800, 1, true);
    try {
      await page
        .getByRole("button", { name: "Allow once", exact: true })
        .focus();
      await page.keyboard.press("Tab");
      expect(
        await page
          .getByRole("button", { name: "Stop source task", exact: true })
          .evaluate((element) => element === document.activeElement),
      ).toBe(true);
      expect(
        await page
          .locator(".run-status-bar")
          .getByRole("button", { name: "Stop current task" })
          .isVisible(),
      ).toBe(true);
      await screenshot(page, "workspace-english-dark");
    } finally {
      await page.close();
    }
  });
  it.each([
    [1440, 900, 1],
    [1280, 800, 1],
    [1024, 768, 1],
    [1440, 900, 1.25],
    [1440, 900, 1.5],
    [1280, 800, 1.25],
    [1280, 800, 1.5],
    [1024, 768, 1.25],
    [1024, 768, 1.5],
  ])(
    "keeps primary controls reachable at %sx%s zoom %s",
    async (width, height, zoom) => {
      const page = await open(width, height, zoom);
      try {
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        const stop = page
          .locator(".run-status-bar")
          .getByRole("button", { name: "停止当前任务" });
        await stop.scrollIntoViewIfNeeded();
        const box = await stop.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 2,
        );
        expect(overflow).toBe(false);
        const allow = page.getByRole("button", {
          name: "允许一次",
          exact: true,
        });
        await allow.scrollIntoViewIfNeeded();
        expect(await allow.isVisible()).toBe(true);
        const composer = page.locator(
          ".conversation-column .composer textarea",
        );
        await composer.scrollIntoViewIfNeeded();
        const composerBox = await composer.boundingBox();
        expect(composerBox).not.toBeNull();
        expect(composerBox!.y + composerBox!.height).toBeLessThanOrEqual(
          Math.floor(height / zoom) + 1,
        );
        await screenshot(
          page,
          "workspace-" + width + "x" + height + "-" + Math.round(zoom * 100),
        );
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    },
  );
});
