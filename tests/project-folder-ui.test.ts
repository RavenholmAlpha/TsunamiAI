import type { AddressInfo } from "node:net";
import { type Browser, chromium, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  installLibraryFixture,
  type LibraryFixture,
} from "./sci-library.fixture.js";

let server: ViteDevServer;
let browser: Browser;
let url: string;

beforeAll(async () => {
  server = await createServer({
    server: { host: "127.0.0.1", port: 0, strictPort: false },
    logLevel: "error",
  });
  await server.listen();
  url = `http://127.0.0.1:${(server.httpServer?.address() as AddressInfo).port}/`;
  browser = await chromium.launch({ headless: true });
}, 45_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

const GONE =
  "找不到项目文件夹：/Volumes/Lab/QED。它可能被移动、改名或删除了，或者所在的磁盘没有连接。";

/** The window, with a panel open whose requests are refused as the Host does it. */
async function openPanel(panel: string, method: string): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 1380, height: 900 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  await page.addInitScript(installLibraryFixture, {});
  await page.addInitScript(
    ([opened, refused, reason]) => {
      localStorage.setItem("tsunami_right_dock_panel", opened);
      localStorage.setItem("tsunami_right_dock_width", "460");
      const error = `Error invoking remote method 'tsunami:request': Error: ${reason}\n[TSUNAMI_REQUEST:{"code":"PROJECT_FOLDER_MISSING","outcome":"failed","operationId":"op-1"}]`;
      (window as unknown as { library: LibraryFixture }).library.refuse(
        refused,
        error,
        error,
        error,
      );
    },
    [panel, method, GONE] as const,
  );
  await page.goto(url, { timeout: 30_000 });
  return page;
}

it.each([
  ["files", "listProjectTree", ".file-explorer-error"],
  ["pull-requests", "listPullRequests", ".pr-alert"],
  ["changes", "gitDiff", ".panel-output"],
])(
  "the %s panel says that the folder of the project is gone, and nothing technical",
  async (panel, method, place) => {
    const page = await openPanel(panel, method);
    await page.locator(place).waitFor({ timeout: 30_000 });
    await expect.poll(() => page.locator(place).innerText()).toBe(GONE);
    await page.context().close();
  },
  60_000,
);

it("the source control view gives the reason why Git cannot answer, and offers a new repository only where there is none", async () => {
  const page = await openPanel("literature", "nothing");
  const answer = async (status: string) => {
    await page.evaluate((text) => {
      (window as unknown as { library: LibraryFixture }).library.answers = {
        gitStatus: text,
        gitLog: "",
      };
    }, status);
    await page.getByRole("button", { name: "刷新状态" }).click();
  };
  await page
    .locator(".activity-bar")
    .getByRole("button", { name: "源代码管理" })
    .click({ timeout: 30_000 });
  const create = page.getByRole("button", { name: "初始化 Git 仓库" });

  await answer("fatal: not a git repository");
  await create.waitFor();

  await answer(`fatal: ${GONE}`);
  await page.locator(".sc-scroll-body").getByText(GONE).waitFor();
  expect(await create.count()).toBe(0);

  const owner =
    "detected dubious ownership in repository at '/Volumes/Lab/QED'";
  await answer(`fatal: ${owner}`);
  await page.locator(".sc-scroll-body").getByText(owner).waitFor();
  expect(await create.count()).toBe(0);

  await answer("## main\n M note.md");
  await page.getByText("note.md").first().waitFor();
  await page.context().close();
}, 60_000);

it("the list of planned tasks says why one did not run, after the button and after the clock", async () => {
  const page = await openPanel("literature", "nothing");
  await page
    .getByRole("button", { name: "自动化" })
    .first()
    .click({ timeout: 30_000 });
  /** What the Host knows about the task; it says by an event that a run of the clock failed. */
  const know = (lastFailure?: { at: string; error: string }) =>
    page.evaluate(async (failure) => {
      const { library, tsunami } = window as unknown as {
        library: LibraryFixture;
        tsunami: { request(method: string): Promise<object> };
      };
      library.answers.snapshot = {
        ...(await tsunami.request("snapshot")),
        schedules: [
          {
            id: "t1",
            projectId: "p1",
            name: "每日推导",
            template: "推导",
            intervalMs: 3_600_000,
            enabled: true,
            nextRunAt: new Date(Date.now() + 3_600_000).toISOString(),
            missedPolicy: "skip",
            configurationStatus: "ready",
            executionConfig: { permissionMode: "auto", limits: {} },
            lastFailure: failure,
          },
        ],
      };
      library.answers.runSchedule = {
        status: "failed",
        scheduleId: "t1",
        error: failure?.error,
      };
      library.emit("schedule.failed", { scheduleId: "t1" });
    }, lastFailure);
  const row = page.locator(".schedule-row");

  await know();
  await row.getByText("每日推导").waitFor();
  expect(await row.innerText()).not.toContain("上次没能运行");
  await know({ at: new Date(2026, 11, 20, 5, 0).toISOString(), error: GONE });
  await row.getByText("上次没能运行（2026-12-20 05:00）").waitFor();
  expect(await row.innerText()).toContain(GONE);
  await know({
    at: new Date().toISOString(),
    error: `GOAL_BUDGET_EXCEEDED: ${JSON.stringify({
      reason: "declared context bound does not fit remaining tokens",
      recommendedTotalTokens: 147_456,
    })}`,
  });
  await row.getByText("把 Token 预算调到 147456 以上").waitFor();

  await know({ at: new Date().toISOString(), error: GONE });
  const alert = page.locator(".schedule-panel [role=alert]");
  expect(await alert.count()).toBe(0);
  await row.getByRole("button", { name: "立即运行" }).click();
  await expect.poll(() => alert.allInnerTexts()).toEqual([GONE]);
  await page.evaluate(() => {
    const { library } = window as unknown as { library: LibraryFixture };
    library.refuse(
      "runSchedule",
      `Error invoking remote method 'tsunami:request': Error: The model is gone\n[TSUNAMI_REQUEST:{"code":"REQUEST_FAILED","outcome":"failed","operationId":"op-1"}]`,
    );
  });
  await row.getByRole("button", { name: "立即运行" }).click();
  await expect.poll(() => alert.allInnerTexts()).toEqual(["The model is gone"]);
  await page.context().close();
}, 60_000);
