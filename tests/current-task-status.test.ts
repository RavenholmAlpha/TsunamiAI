import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { type Browser, chromium } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { statusSnapshot } from "./current-task-status.fixture";
import { installMaturityFixture } from "./maturity-workspace.fixture";

let server: ViteDevServer;
let browser: Browser;
let url: string;
const output = path.resolve(
  "output/ui-maturity-repair",
  new Date().toISOString().replace(/[:.]/g, "-") + "-" + randomUUID(),
);
beforeAll(async () => {
  await fs.mkdir(output, { recursive: true });
  server = await createServer({
    logLevel: "error",
    server: { host: "127.0.0.1", port: 5331, strictPort: false },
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
it.each(
  (["zh-CN", "en-US"] as const).flatMap((language) =>
    (["queued", "running", "waiting", "idle", "unknown"] as const).map(
      (status) => ({ language, status }),
    ),
  ),
)(
  "shows authoritative current-session $status in $language without foreign approvals inventing work",
  async ({ language, status }) => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    page.setDefaultTimeout(5000);
    try {
      const snapshot = statusSnapshot(language, status);
      await page.addInitScript(installMaturityFixture, snapshot);
      await page.goto(url, { timeout: 20_000 });
      const center = page.locator(".approval-center");
      await center
        .getByRole("button", {
          name: language === "zh-CN" ? "允许一次" : "Allow once",
          exact: true,
        })
        .waitFor();
      const bar = page.locator(".run-status-bar");
      if (["idle", "unknown"].includes(status)) {
        expect(await bar.count()).toBe(0);
      } else {
        const names =
          language === "zh-CN"
            ? { queued: "排队中", running: "执行中", waiting: "等待审批" }
            : {
                queued: "Queued",
                running: "Running",
                waiting: "Waiting for approval",
              };
        expect(await bar.locator("strong").textContent()).toBe(
          names[status as keyof typeof names],
        );
        const stop = bar.getByRole("button", {
          name: language === "zh-CN" ? "停止当前任务" : "Stop current task",
          exact: true,
        });
        await stop.click();
        const currentStop = await page.evaluate(() =>
          (window as any).maturityProbe.requests.filter(
            (request: any) => request.method === "abortRun",
          ),
        );
        expect(currentStop.map((item: any) => item.params.runId)).toEqual([
          "r1",
        ]);
      }
      expect(await center.innerText()).toContain("r2");
      expect(await center.innerText()).toContain("s2");
      const sourceStop = center.getByRole("button", {
        name: language === "zh-CN" ? "终止来源任务" : "Stop source task",
        exact: true,
      });
      await sourceStop.click();
      const stops = await page.evaluate(() =>
        (window as any).maturityProbe.requests
          .filter((request: any) => request.method === "abortRun")
          .map((request: any) => request.params.runId),
      );
      expect(stops.at(-1)).toBe("r2");
      expect(
        await center
          .getByRole("button", {
            name: language === "zh-CN" ? "拒绝此操作" : "Deny operation",
            exact: true,
          })
          .isEnabled(),
      ).toBe(true);
      await page.screenshot({
        path: path.join(output, language + "-" + status + ".png"),
      });
      await center
        .getByRole("button", {
          name: language === "zh-CN" ? "转到来源" : "Open source",
          exact: true,
        })
        .click();
      await expect
        .poll(() => page.locator(".conversation-header h1").textContent())
        .toContain("来源任务");
    } finally {
      await page.close();
    }
  },
  30_000,
);

it.each(
  (["zh-CN", "en-US"] as const).flatMap((language) =>
    (["pending", "unknown", "query-unavailable"] as const).map((outcome) => ({
      language,
      outcome,
    })),
  ),
)(
  "leaves a settled $outcome verification dialog in $language without replay or losing background control",
  async ({ language, outcome }) => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    page.setDefaultTimeout(5000);
    try {
      const snapshot = statusSnapshot(language, "waiting");
      const goal = snapshot.goals[0]!;
      Object.assign(goal, {
        status: "active",
        blockers: [],
        allowedActions: ["verify", "pause", "cancel", "accept_unverified"],
      });
      const criterionId = goal.quality!.criteria[0]!.id;
      const operationId = "synthetic-unresolved-" + language + "-" + outcome;
      const key = "tsunami.goal-verification-operation:" + goal.id;
      await page.addInitScript(
        ({
          key,
          operationId,
          goalId,
          criterionId,
          criteriaRevision,
          criterionText,
        }) => {
          localStorage.setItem(key, operationId);
          localStorage.setItem(
            key + ":context",
            JSON.stringify({
              operationId,
              goalId,
              criterionId,
              criteriaRevision,
              criterionText,
            }),
          );
        },
        {
          key,
          operationId,
          goalId: goal.id,
          criterionId,
          criteriaRevision: goal.quality!.criteriaRevision,
          criterionText: goal.quality!.criteria[0]!.text,
        },
      );
      await page.addInitScript(installMaturityFixture, snapshot);
      await page.goto(url);
      await page
        .getByRole("button", {
          name: language === "zh-CN" ? "允许一次" : "Allow once",
          exact: true,
        })
        .waitFor();
      await page.evaluate(
        ({ outcome }) => {
          const original = window.tsunami.request.bind(window.tsunami);
          (window as any).maturityProbe.verificationOutcome = outcome;
          window.tsunami.request = async (method, params, options) => {
            if (method === "getOperation") {
              (window as any).maturityProbe.requests.push({ method, params });
              const currentOutcome = (window as any).maturityProbe
                .verificationOutcome;
              if (currentOutcome === "query-unavailable")
                throw new Error("Synthetic status query unavailable");
              return { outcome: currentOutcome };
            }
            return original(method, params, options);
          };
        },
        { outcome },
      );
      const label = (zh: string, en: string) =>
        language === "zh-CN" ? zh : en;
      const workflow = page.getByRole("navigation", {
        name: label("任务工作流", "Task workflow"),
      });
      await workflow
        .getByRole("button", {
          name: label("验证", "Verification"),
          exact: true,
        })
        .click();
      const indicator = page.getByRole("status", {
        name: label("验证登记待对账", "Verification awaiting reconciliation"),
      });
      await indicator.waitFor();
      for (const identity of [goal.id, criterionId, operationId])
        expect(await indicator.innerText()).toContain(identity);
      const reopen = indicator.getByRole("button", {
        name: label("查询待对账验证", "Query pending verification"),
        exact: true,
      });
      await reopen.focus();
      await page.keyboard.press("Enter");
      let modal = page.getByRole("dialog", {
        name: label("登记运行时验证证据", "Record runtime verification"),
      });
      const query = modal.getByRole("button", {
        name: label("查询登记状态", "Query registration status"),
        exact: true,
      });
      const close = modal.getByRole("button", {
        name: label("关闭", "Close"),
        exact: true,
      });
      await query.focus();
      await page.keyboard.press("Tab");
      expect(
        await close.evaluate((element) => document.activeElement === element),
      ).toBe(true);
      await page.keyboard.press("Escape");
      await expect.poll(() => modal.count()).toBe(0);
      expect(
        await reopen.evaluate((element) => document.activeElement === element),
      ).toBe(true);
      expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(
        operationId,
      );
      await page
        .locator(".run-status-bar")
        .getByRole("button", {
          name: label("停止当前任务", "Stop current task"),
          exact: true,
        })
        .click();
      expect(
        await page.evaluate(() =>
          (window as any).maturityProbe.requests
            .filter((item: any) => item.method === "abortRun")
            .map((item: any) => item.params.runId),
        ),
      ).toEqual(["r1"]);
      await workflow
        .getByRole("button", {
          name: label("研究对话", "Research"),
          exact: true,
        })
        .click();
      await workflow
        .getByRole("button", {
          name: label("验证", "Verification"),
          exact: true,
        })
        .click();
      await indicator.waitFor();
      for (const identity of [goal.id, criterionId, operationId])
        expect(await indicator.innerText()).toContain(identity);
      await reopen.click();
      modal = page.getByRole("dialog");
      await modal
        .getByRole("button", {
          name: label("查询登记状态", "Query registration status"),
          exact: true,
        })
        .click();
      await expect
        .poll(() =>
          modal
            .getByRole("button", {
              name: label("查询登记状态", "Query registration status"),
              exact: true,
            })
            .isEnabled(),
        )
        .toBe(true);
      await modal.getByRole("alert").waitFor();
      expect(
        await modal
          .getByRole("button", {
            name: label("保存验证记录", "Save verification record"),
            exact: true,
          })
          .isDisabled(),
      ).toBe(true);
      await modal
        .getByRole("button", { name: label("关闭", "Close"), exact: true })
        .click();
      await expect.poll(() => modal.count()).toBe(0);
      expect(
        await reopen.evaluate((element) => document.activeElement === element),
      ).toBe(true);
      expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(
        operationId,
      );
      await page.screenshot({
        path: path.join(output, language + "-" + outcome + "-dismissed.png"),
      });
      await reopen.click();
      await page
        .getByRole("dialog")
        .getByRole("button", {
          name: label("查询登记状态", "Query registration status"),
          exact: true,
        })
        .click();
      await expect
        .poll(() =>
          page
            .getByRole("dialog")
            .getByRole("button", {
              name: label("查询登记状态", "Query registration status"),
              exact: true,
            })
            .isEnabled(),
        )
        .toBe(true);
      await page.keyboard.press("Escape");
      await expect.poll(() => page.getByRole("dialog").count()).toBe(0);
      const requests = await page.evaluate(
        () => (window as any).maturityProbe.requests,
      );
      expect(
        requests.filter(
          (item: any) => item.method === "recordGoalVerification",
        ),
      ).toHaveLength(0);
      expect(
        requests.filter((item: any) => item.method === "getOperation"),
      ).toHaveLength(2);
      expect(
        requests
          .filter((item: any) => item.method === "getOperation")
          .every((item: any) => item.params.operationId === operationId),
      ).toBe(true);
      expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(
        operationId,
      );
      const terminal =
        outcome === "pending"
          ? "succeeded"
          : outcome === "unknown"
            ? "failed"
            : "not_started";
      const otherKey = "tsunami.goal-verification-operation:unrelated-goal";
      await page.evaluate(
        ({ terminal, otherKey }) => {
          (window as any).maturityProbe.verificationOutcome = terminal;
          localStorage.setItem(otherKey, "unrelated-operation");
        },
        { terminal, otherKey },
      );
      await reopen.click();
      await page
        .getByRole("dialog")
        .getByRole("button", {
          name: label("查询登记状态", "Query registration status"),
          exact: true,
        })
        .click();
      await expect
        .poll(() => page.evaluate((key) => localStorage.getItem(key), key))
        .toBe(null);
      expect(
        await page.evaluate((key) => localStorage.getItem(key), otherKey),
      ).toBe("unrelated-operation");
      expect(await indicator.count()).toBe(0);
      if (terminal === "succeeded")
        expect(await page.getByRole("dialog").innerText()).toContain(
          label("验证记录已保存", "Verification record saved"),
        );
      else
        expect(await page.getByRole("dialog").innerText()).toContain(
          label("操作未成功", "operation did not succeed"),
        );
      await page
        .getByRole("dialog")
        .getByRole("button", { name: label("关闭", "Close"), exact: true })
        .click();
      await expect.poll(() => page.getByRole("dialog").count()).toBe(0);
      expect(
        (
          await page.evaluate(() => (window as any).maturityProbe.requests)
        ).filter((item: any) => item.method === "recordGoalVerification"),
      ).toHaveLength(0);
      await fs.writeFile(
        path.join(output, language + "-" + outcome + "-exit.json"),
        JSON.stringify(
          {
            language,
            outcome,
            goalId: goal.id,
            criterionId,
            operationId,
            requests,
          },
          null,
          2,
        ),
      );
    } finally {
      await page.close();
    }
  },
  30_000,
);

it.each(["zh-CN", "en-US"] as const)(
  "keeps late reconciliation bound to its original criterion revision in %s",
  async (language) => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    page.setDefaultTimeout(5000);
    try {
      const snapshot = statusSnapshot(language, "waiting");
      const goal = snapshot.goals[0]!;
      Object.assign(goal, {
        status: "active",
        blockers: [],
        allowedActions: ["verify", "pause", "cancel"],
      });
      const key = "tsunami.goal-verification-operation:" + goal.id;
      const pending = {
        goalId: goal.id,
        operationId: "old-criterion-operation",
        criterionId: goal.quality!.criteria[0]!.id,
        criteriaRevision: goal.quality!.criteriaRevision,
        criterionText: goal.quality!.criteria[0]!.text,
      };
      await page.addInitScript(
        ({ key, pending }) => {
          localStorage.setItem(key, pending.operationId);
          localStorage.setItem(key + ":context", JSON.stringify(pending));
        },
        { key, pending },
      );
      await page.addInitScript(installMaturityFixture, snapshot);
      await page.goto(url);
      const label = (zh: string, en: string) =>
        language === "zh-CN" ? zh : en;
      await page
        .getByRole("button", {
          name: label("允许一次", "Allow once"),
          exact: true,
        })
        .waitFor();
      await page.evaluate(() => {
        const original = window.tsunami.request.bind(window.tsunami);
        window.tsunami.request = async (method, params, options) => {
          if (method === "getOperation") {
            const probe = (window as any).maturityProbe;
            probe.requests.push({ method, params });
            return new Promise((resolve) => {
              probe.releaseVerification = () =>
                resolve({ outcome: "succeeded" });
            });
          }
          return original(method, params, options);
        };
      });
      await page
        .getByRole("navigation", { name: label("任务工作流", "Task workflow") })
        .getByRole("button", {
          name: label("验证", "Verification"),
          exact: true,
        })
        .click();
      await page
        .getByRole("button", {
          name: label("查询待对账验证", "Query pending verification"),
          exact: true,
        })
        .click();
      const modal = page.getByRole("dialog");
      await modal
        .getByRole("button", {
          name: label("查询登记状态", "Query registration status"),
          exact: true,
        })
        .click();
      await expect
        .poll(() =>
          page.evaluate(
            () => typeof (window as any).maturityProbe.releaseVerification,
          ),
        )
        .toBe("function");
      expect(
        await modal
          .getByRole("button", { name: label("关闭", "Close"), exact: true })
          .isDisabled(),
      ).toBe(true);
      await page.keyboard.press("Escape");
      expect(await modal.count()).toBe(1);
      await page.evaluate(() => {
        const probe = (window as any).maturityProbe;
        const target = probe.snapshot.goals[0];
        target.quality = {
          ...target.quality,
          criteriaRevision: "new-criteria-revision",
          criteria: [
            {
              id: "new-criterion",
              text: "Revised criterion remains unverified",
            },
          ],
          verifications: [],
        };
        probe.emit({
          eventId: "goal-criteria-update",
          type: "host.ready",
          timestamp: new Date().toISOString(),
          sequence: 40,
          schemaVersion: 1,
          payload: {},
        });
      });
      await expect
        .poll(() => page.locator(".goal-quality").innerText())
        .toContain("Revised criterion remains unverified");
      await page.evaluate(() => {
        const probe = (window as any).maturityProbe;
        probe.releaseVerification();
      });
      await expect
        .poll(() => modal.innerText())
        .toContain(
          label(
            "原验收项登记已成功；当前验收版本仍未验证。",
            "Previous criterion registration succeeded; current criteria remain unverified.",
          ),
        );
      expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(
        null,
      );
      expect(
        (
          await page.evaluate(() => (window as any).maturityProbe.requests)
        ).filter((item: any) => item.method === "recordGoalVerification"),
      ).toHaveLength(0);
      await modal
        .getByRole("button", { name: label("关闭", "Close"), exact: true })
        .click();
      await expect.poll(() => modal.count()).toBe(0);
      expect(
        await page.locator(".goal-quality details summary").first().innerText(),
      ).toContain(label("未验证", "Not verified"));
      await fs.writeFile(
        path.join(output, language + "-late-original-criterion.json"),
        JSON.stringify(
          {
            pending,
            requests: await page.evaluate(
              () => (window as any).maturityProbe.requests,
            ),
          },
          null,
          2,
        ),
      );
    } finally {
      await page.close();
    }
  },
  30_000,
);
