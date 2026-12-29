import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SciJobRecord } from "../src/shared/sci-contracts.js";
import {
  installLibraryFixture,
  type LibraryFixture,
  type LibraryFixtureOptions,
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

async function openPanel(
  panel: "literature" | "compute" | "reviews",
  options: LibraryFixtureOptions = {},
): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 1380, height: 900 },
    colorScheme: options.theme ?? "light",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  await page.addInitScript((opened) => {
    if (!sessionStorage.getItem("opened")) {
      sessionStorage.setItem("opened", "1");
      localStorage.setItem("tsunami_right_dock_panel", opened);
      localStorage.setItem("tsunami_right_dock_width", "460");
    }
  }, panel);
  await page.addInitScript(installLibraryFixture, options);
  // The first page waits until the development server has compiled everything.
  await page.goto(url, { timeout: 30_000 });
  await page.locator(".sci-panel").waitFor({ timeout: 30_000 });
  return page;
}

async function openLibrary(
  options: LibraryFixtureOptions = {},
  tab?: RegExp,
): Promise<Page> {
  const page = await openPanel("literature", options);
  if (tab) await page.getByRole("tab", { name: tab }).click();
  return page;
}

async function capture(page: Page, name: string) {
  const directory = process.env.TSUNAMI_UI_SCREENSHOT_DIR;
  if (!directory) return;
  fs.mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: path.join(directory, `${name}.png`) });
}

const library = (page: Page) => ({
  updateJob: (jobId: string, patch: Partial<SciJobRecord>) =>
    page.evaluate(
      ([id, change]) =>
        (window as unknown as { library: LibraryFixture }).library.updateJob(
          id as string,
          change as Partial<SciJobRecord>,
        ),
      [jobId, patch] as const,
    ),
  set: (patch: Parameters<LibraryFixture["set"]>[0]) =>
    page.evaluate(
      (change) =>
        (window as unknown as { library: LibraryFixture }).library.set(change),
      patch,
    ),
  emit: (type: string, payload: Record<string, unknown>) =>
    page.evaluate(
      ([name, data]) =>
        (window as unknown as { library: LibraryFixture }).library.emit(
          name as string,
          data as Record<string, unknown>,
        ),
      [type, payload] as const,
    ),
  sent: (method: string) =>
    page.evaluate(
      (name) =>
        (window as unknown as { library: LibraryFixture }).library.requests
          .filter((request) => request.method === name)
          .map((request) => request.params),
      method,
    ),
});

/** Closes the panel, or opens it again. */
const togglePanel = (page: Page) =>
  page
    .locator(".right-dock-rail")
    .getByRole("button", { name: "文献与路由", exact: true })
    .click();

const tasks = (page: Page) =>
  page.getByRole("region", { name: /知识库任务|Library tasks/ });

describe("library tasks in the literature panel", () => {
  it("follows a folder import while the panel stays usable", async () => {
    const page = await openLibrary({ documents: 100 }, /文献/);
    await page.getByRole("button", { name: "批量导入文件夹" }).click();
    const progress = tasks(page).getByRole("group", { name: "导入文献" });
    await progress.waitFor();
    expect(await library(page).sent("sciBatchIngest")).toEqual([
      expect.objectContaining({
        projectId: "p1",
        sources: ["/Users/me/papers"],
        scope: "global",
      }),
    ]);

    await library(page).set({ documents: 720 });
    await library(page).updateJob("scijob_1", {
      elapsed_ms: 192_400,
      progress: {
        phase: "extracting",
        total: 1234,
        done: 640,
        ingested: 620,
        skipped: 18,
        failed: 2,
      },
    });
    await progress.getByText("640 / 1,234").waitFor();
    expect(await progress.textContent()).toContain("正在读取文献");
    expect(await progress.textContent()).toContain("已导入 620");
    expect(await progress.textContent()).toContain("已在库中 18");
    expect(await progress.textContent()).toContain("失败 2");
    expect(await progress.textContent()).toContain("3m 12s");
    const bar = progress.getByRole("progressbar");
    expect(await bar.getAttribute("aria-valuenow")).toBe("640");
    expect(await bar.getAttribute("aria-valuemax")).toBe("1234");
    // Papers stored so far are counted and listed before the import ends.
    await page.getByRole("tab", { name: "文献 (720)" }).waitFor();
    await capture(page, "import-running-light");

    // Everything else still works; another task waits for this one.
    await page.getByRole("tab", { name: /内核/ }).click();
    await page.getByRole("button", { name: "深层完整性校验" }).click();
    const waiting = tasks(page).getByRole("group", { name: "完整性校验" });
    await waiting.getByText("等待前面的任务完成").waitFor();
    await page.getByRole("tab", { name: /方法卡/ }).click();
    await page.getByText("Method 1", { exact: true }).waitFor();
    expect(await progress.isVisible()).toBe(true);

    await library(page).set({ documents: 1293 });
    await library(page).updateJob("scijob_1", {
      status: "succeeded",
      elapsed_ms: 725_000,
      progress: { phase: "indexing", total: 1234, done: 1234, ingested: 1180 },
      result: {
        kb_scope: "global",
        ingested: [],
        skipped: [],
        failed: [
          {
            source: "/Users/me/papers/broken.pdf",
            error: "Stream has ended unexpectedly",
          },
        ],
        ingested_count: 1193,
        skipped_count: 40,
        failed_count: 1,
        blocks_added: 24_000,
        cards_created: 12_900,
        cancelled: false,
      },
    });
    const summary = tasks(page).getByRole("group", { name: "导入文献" });
    await summary
      .getByText(/已导入 1,193 篇文献，40 篇之前已在库中，1 个文件未能导入。/)
      .waitFor();
    expect(await summary.getByRole("button", { name: "取消" }).count()).toBe(0);
    await summary.getByText("查看未能导入的 1 个文件").click();
    await summary.getByText("broken.pdf", { exact: true }).waitFor();
    await summary.getByText("PDF 已损坏或不完整").waitFor();
    await page.getByRole("tab", { name: "文献 (1,293)" }).waitFor();
    await page.context().close();
  }, 40_000);

  it("cancels an import, keeps its papers and continues from there", async () => {
    const page = await openLibrary({}, /文献/);
    await page
      .getByRole("button", { name: "选择文献文件（支持多选）" })
      .click();
    const card = tasks(page).getByRole("group", { name: "导入文献" });
    await card.getByRole("button", { name: "取消" }).click();
    await card.getByText("正在停止，等待当前步骤结束").waitFor();
    expect(await library(page).sent("sciJobCancel")).toEqual([
      expect.objectContaining({ jobId: "scijob_1" }),
    ]);
    await library(page).updateJob("scijob_1", {
      status: "cancelled",
      result: {
        ingested: [],
        skipped: [],
        failed: [],
        ingested_count: 320,
        skipped_count: 0,
        failed_count: 0,
        blocks_added: 6400,
        cards_created: 3200,
        cancelled: true,
      },
    });
    await card
      .getByText(/已导入 320 篇文献。已导入的文献会保留在知识库中/)
      .waitFor();
    await card.getByRole("button", { name: "继续导入" }).click();
    await tasks(page)
      .getByRole("group", { name: "导入文献" })
      .getByRole("button", { name: "取消" })
      .waitFor();
    const started = await library(page).sent("sciBatchIngest");
    expect(started).toHaveLength(2);
    expect(started[1]).toEqual(started[0]);
    await page.context().close();
  }, 30_000);

  it("finds its task again after closing the panel and after a reload", async () => {
    const page = await openLibrary({}, /文献/);
    await page.getByRole("button", { name: "批量导入文件夹" }).click();
    const card = tasks(page).getByRole("group", { name: "导入文献" });
    await card.waitFor();
    await library(page).updateJob("scijob_1", {
      progress: { phase: "extracting", total: 10, done: 4, ingested: 4 },
    });

    await togglePanel(page);
    await page.locator(".sci-global-banner").waitFor({ state: "hidden" });
    await togglePanel(page);
    await card.getByText("4 / 10").waitFor();

    await page.reload();
    await card.getByText("4 / 10").waitFor();

    // It ends while nobody looks; the result is there on return, until dismissed.
    await togglePanel(page);
    await library(page).updateJob("scijob_1", {
      status: "succeeded",
      result: {
        ingested: [],
        skipped: [],
        failed: [],
        ingested_count: 10,
        skipped_count: 0,
        failed_count: 0,
        blocks_added: 200,
        cards_created: 90,
      },
    });
    await togglePanel(page);
    await card.getByText(/已导入 10 篇文献/).waitFor();
    await card.getByRole("button", { name: "关闭" }).click();
    await card.waitFor({ state: "detached" });
    await page.reload();
    await page.getByRole("tab", { name: "文献 (1,234)" }).waitFor();
    expect(await card.count()).toBe(0);
    await page.context().close();
  }, 40_000);

  it("shows tasks that were started elsewhere", async () => {
    const page = await openLibrary();
    await library(page).set({
      jobs: [
        {
          job_id: "scijob_other",
          kind: "rebuild",
          project_root: "/library",
          status: "running",
          started_at: "2026-12-17T08:00:00Z",
          elapsed_ms: 5000,
          progress: { phase: "checking", total: 1234, done: 100 },
        },
      ],
    });
    await page.reload();
    const card = tasks(page).getByRole("group", { name: "重建索引" });
    await card.getByText("100 / 1,234").waitFor();
    await page.context().close();
  }, 30_000);

  it("counts the papers while an import stores them, one request at a time", async () => {
    const page = await openLibrary({ documents: 100 }, /文献/);
    await page.getByRole("button", { name: "批量导入文件夹" }).click();
    const before = (await library(page).sent("sciKbStats")).length;
    // Beside an import the count takes longer than the next papers need.
    await page.evaluate(() => {
      const fixture = (window as unknown as { library: LibraryFixture })
        .library;
      fixture.slowMethods.sciKbStats = 2500;
    });
    const counts = new Set<string>();
    for (let stored = 1; stored <= 8; stored++) {
      await library(page).set({ documents: 100 + stored });
      await library(page).updateJob("scijob_1", {
        progress: {
          phase: "extracting",
          total: 50,
          done: stored,
          ingested: stored,
        },
      });
      await page.waitForTimeout(1000);
      counts.add(await page.getByRole("tab", { name: /^文献/ }).innerText());
    }
    expect(counts.size).toBeGreaterThan(2);
    const asked = (await library(page).sent("sciKbStats")).length - before;
    expect(asked).toBeLessThanOrEqual(4);
    await expect
      .poll(() => page.getByRole("tab", { name: /^文献/ }).innerText(), {
        timeout: 8_000,
      })
      .toBe("文献 (108)");
    await page.context().close();
  }, 40_000);

  it("offers to continue an import whose kernel was restarted", async () => {
    const page = await openLibrary({}, /文献/);
    await page.getByRole("button", { name: "批量导入文件夹" }).click();
    const card = tasks(page).getByRole("group", { name: "导入文献" });
    await card.getByRole("button", { name: "取消" }).waitFor();
    await library(page).set({ jobs: [] });
    // The Host can notice it before the panel does.
    await library(page).emit("sci.task.finished", {
      jobId: "scijob_1",
      kind: "batch_ingest",
      status: "failed",
      error: "Unknown scientific job_id: scijob_1",
      lost: true,
    });
    await card.getByText(/导入中断：科学计算内核重新启动了/).waitFor();
    await card.getByRole("button", { name: "继续导入" }).click();
    await card.getByRole("button", { name: "取消" }).waitFor();
    const started = await library(page).sent("sciBatchIngest");
    expect(started[1]).toEqual(started[0]);
    await page.context().close();
  }, 30_000);

  it("says why a task did not start", async () => {
    const page = await openLibrary({ failing: ["sciBatchIngest"] }, /文献/);
    await page.getByRole("button", { name: "批量导入文件夹" }).click();
    const card = tasks(page).getByRole("group", { name: "导入文献" });
    await card
      .getByText("导入没有开始：The scientific kernel is not running")
      .waitFor();
    await library(page).set({ failing: [] });
    await card.getByRole("button", { name: "重试" }).click();
    await card.getByRole("button", { name: "取消" }).waitFor();
    await page.context().close();
  }, 30_000);

  it("keeps the last known progress while the Host does not answer", async () => {
    const page = await openLibrary({}, /文献/);
    await page.getByRole("button", { name: "批量导入文件夹" }).click();
    const card = tasks(page).getByRole("group", { name: "导入文献" });
    await library(page).updateJob("scijob_1", {
      progress: { phase: "extracting", total: 10, done: 4, ingested: 4 },
    });
    await card.getByText("4 / 10").waitFor();
    await library(page).set({ failing: ["sciJobStatus"] });
    await tasks(page).getByText("暂时读不到任务进度，正在重试。").waitFor();
    expect(await card.getByText("4 / 10").isVisible()).toBe(true);
    await library(page).set({ failing: [] });
    await tasks(page)
      .getByText("暂时读不到任务进度，正在重试。")
      .waitFor({ state: "detached" });
    await page.context().close();
  }, 30_000);

  it("marks the closed panel when a task ends and forgets it with the kernel", async () => {
    const page = await openLibrary({}, /内核/);
    await page.getByRole("button", { name: "重建 LanceDB 索引" }).click();
    const card = tasks(page).getByRole("group", { name: "重建索引" });
    await card.getByText("正在准备").waitFor();
    await togglePanel(page);
    await library(page).emit("sci.task.finished", {
      jobId: "scijob_1",
      kind: "rebuild",
      status: "succeeded",
    });
    const button = page
      .locator(".right-dock-rail")
      .getByRole("button", { name: "文献与路由", exact: true });
    await expect
      .poll(() => button.getAttribute("class"))
      .toContain("has-activity");
    expect(await button.getAttribute("title")).toContain("重建索引：已完成");
    expect(await page.locator(".sci-global-banner").isVisible()).toBe(false);

    // By the time the panel is opened again, the kernel has been restarted.
    await library(page).set({ jobs: [] });
    await togglePanel(page);
    await page.getByRole("tab", { name: "文献 (1,234)" }).waitFor();
    await expect.poll(() => card.count()).toBe(0);
    await page.context().close();
  }, 30_000);

  it("asks less often while nothing answers", async () => {
    const page = await openLibrary({ failing: ["sciJobStatus"] });
    await page.waitForTimeout(4000);
    expect(
      (await library(page).sent("sciJobStatus")).filter(
        (params) => params.group === "library",
      ).length,
    ).toBeLessThanOrEqual(2);
    await page.context().close();
  }, 30_000);

  it("does not start the same task twice", async () => {
    const page = await openLibrary({}, /内核/);
    const rebuild = page.getByRole("button", { name: "重建 LanceDB 索引" });
    await rebuild.dblclick();
    const card = tasks(page).getByRole("group", { name: "重建索引" });
    await card.getByText("正在准备").waitFor();
    await rebuild.click();
    expect(await card.count()).toBe(1);
    expect(await library(page).sent("sciRebuild")).toHaveLength(1);
    await library(page).updateJob("scijob_1", {
      status: "succeeded",
      result: { ok: true, documents: 1234 },
    });
    await card.getByText("索引已重建：1,234 篇文献。").waitFor();
    await rebuild.click();
    await card.getByText("正在准备").waitFor();
    expect(await library(page).sent("sciRebuild")).toHaveLength(2);
    await page.context().close();
  }, 30_000);

  it("does not call a task interrupted that was cancelled while waiting", async () => {
    const page = await openLibrary({}, /内核/);
    await page.getByRole("button", { name: "重建 LanceDB 索引" }).click();
    await page.getByRole("button", { name: "深层完整性校验" }).click();
    const rebuild = tasks(page).getByRole("group", { name: "重建索引" });
    const check = tasks(page).getByRole("group", { name: "完整性校验" });
    await check.getByText("等待前面的任务完成").waitFor();
    await check.getByRole("button", { name: "取消" }).click();
    await check.getByText(/完整性校验已停止/).waitFor();
    // The kernel restarts and forgets both.
    await library(page).set({ jobs: [] });
    await page.reload();
    await rebuild.getByText(/重建索引中断/).waitFor();
    await expect.poll(() => check.count()).toBe(0);
    await page.context().close();
  }, 30_000);

  it("reports check, rebuild, cards, radar and embedding without raw data", async () => {
    const page = await openLibrary({ language: "en-US" }, /Vector/);
    const finish = async (
      jobId: string,
      result: Record<string, unknown>,
      text: RegExp,
    ) => {
      await library(page).updateJob(jobId, { status: "succeeded", result });
      await tasks(page).getByText(text).waitFor();
    };
    await page.getByRole("button", { name: "Deep Integrity Check" }).click();
    await finish(
      "scijob_1",
      { ok: true, issues: [] },
      /no problems were found/,
    );
    await page.getByRole("button", { name: "Rebuild LanceDB Index" }).click();
    await finish(
      "scijob_2",
      {
        ok: true,
        documents: 1234,
        blocks: 25_033,
        method_cards: 13_339,
        radar_entries: 2000,
      },
      /Index rebuilt: 1,234 papers/,
    );
    await page
      .getByRole("button", { name: "Embed Blocks/Cards/Radar" })
      .click();
    await finish(
      "scijob_3",
      { profile_id: "local-bge", blocks_embedded: 25_033 },
      /Embeddings computed for 25,033 text blocks/,
    );
    await page.getByRole("tab", { name: /Cards/ }).click();
    await page.getByRole("button", { name: "Extract Section Cards" }).click();
    await finish(
      "scijob_4",
      { cards_created: 13_339, cards: [] },
      /Re-extracted 13,339 method cards/,
    );
    await page.getByRole("tab", { name: /Radar/ }).click();
    await page.getByRole("button", { name: "Scan L0" }).first().click();
    await finish(
      "scijob_5",
      {
        batch_id: "external",
        scanned_files: 12,
        total_radar_entries: 2012,
        failed: [],
        cancelled: false,
      },
      /Scanned 12 files/,
    );
    expect(await library(page).sent("sciRadarScan")).toEqual([
      expect.objectContaining({
        source: "/Users/me/Zotero",
        batchId: "external",
        scope: "global",
      }),
    ]);
    expect(await tasks(page).textContent()).not.toMatch(/[{}]/);
    await page.context().close();
  }, 40_000);
});

describe("the lists of the literature panel", () => {
  it("loads papers, radar entries and cards in pages", async () => {
    const page = await openLibrary({}, /文献/);
    const shown = page.locator(".sci-panel .sci-card");
    await page.getByText("Paper 0050").waitFor();
    expect(await shown.count()).toBe(50);
    expect(await library(page).sent("sciDocuments")).toEqual([
      { projectId: "p1", scope: "federated", limit: 50, offset: 0 },
    ]);
    // Nothing else is loaded before it is looked at.
    expect(await library(page).sent("sciCards")).toEqual([]);
    expect(await library(page).sent("sciRadarList")).toEqual([]);

    await page
      .getByRole("button", { name: "加载更多（已显示 50 / 1,234）" })
      .click();
    await page.getByText("Paper 0100").waitFor();
    expect(await shown.count()).toBe(100);
    expect((await library(page).sent("sciDocuments")).at(-1)).toMatchObject({
      limit: 50,
      offset: 50,
    });

    await page.getByRole("tab", { name: "方法卡 (13,339)" }).click();
    await page
      .getByRole("button", { name: "加载更多（已显示 50 / 13,339）" })
      .waitFor();
    await page.getByRole("tab", { name: "雷达 (2,000)" }).click();
    await page
      .getByRole("button", { name: "加载更多（已显示 50 / 2,000）" })
      .waitFor();

    // A refresh keeps as many entries as were shown.
    await page.getByRole("tab", { name: "文献 (1,234)" }).click();
    await page.getByText("Paper 0100").waitFor();
    await expect
      .poll(async () => (await library(page).sent("sciDocuments")).at(-1))
      .toMatchObject({ limit: 100, offset: 0 });
    await page.context().close();
  }, 40_000);

  it("searches on the Host after a pause and ignores late answers", async () => {
    const page = await openLibrary({}, /文献/);
    const search = page.getByRole("searchbox", {
      name: "搜索标题、编号或文件名",
    });
    await page.getByText("Paper 0050").waitFor();
    await search.pressSequentially("bessel", { delay: 30 });
    await page.getByText("匹配 124 条").waitFor();
    await page.getByText("Paper 0011: Bessel beams").waitFor();
    expect(
      (await library(page).sent("sciDocuments"))
        .map((params) => params.query)
        .filter(Boolean),
    ).toEqual(["bessel"]);

    await page.evaluate(() => {
      (
        window as unknown as { library: LibraryFixture }
      ).library.slowQueries.plasma = 2000;
    });
    await search.fill("plasma");
    await expect
      .poll(async () => (await library(page).sent("sciDocuments")).length)
      .toBe(3);
    await page.getByText("正在搜索…").waitFor();
    await search.fill("paper 0011");
    await page.getByText("匹配 1 条").waitFor();
    // The answer for "plasma" arrives now and belongs to nothing on the screen.
    await page.waitForTimeout(2200);
    expect(await page.getByText("匹配 1 条").isVisible()).toBe(true);
    expect(await page.locator(".sci-panel .sci-card").count()).toBe(1);

    await search.fill("no such paper");
    await page.getByText("没有与“no such paper”匹配的条目。").waitFor();
    await search.fill("");
    await page.getByText("Paper 0050").waitFor();
    await page.context().close();
  }, 40_000);

  it("never presents a failure as an empty library", async () => {
    const page = await openLibrary(
      { failing: ["sciKbStats", "sciDocuments"] },
      /文献/,
    );
    const panel = page.locator(".sci-panel");
    await panel
      .getByText("知识库统计加载失败：The scientific kernel is not running。")
      .waitFor();
    await panel
      .getByText("文献列表加载失败：The scientific kernel is not running。")
      .waitFor();
    expect(await panel.getByText(/知识库尚未录入文献/).count()).toBe(0);
    expect(await panel.locator(".sci-kb-kpi-value").allTextContents()).toEqual([
      "—",
      "—",
      "—",
      "—",
    ]);
    expect(
      await page.getByRole("tab", { name: "文献", exact: true }).count(),
    ).toBe(1);
    await capture(page, "load-failure-light");

    await library(page).set({ failing: [] });
    for (const what of ["知识库统计", "文献列表"])
      await panel
        .getByRole("alert")
        .filter({ hasText: `${what}加载失败` })
        .getByRole("button", { name: "重试" })
        .click();
    await page.getByRole("tab", { name: "文献 (1,234)" }).waitFor();
    await page.getByText("Paper 0050").waitFor();
    expect(await panel.getByRole("alert").count()).toBe(0);

    // What was loaded stays on the screen when a later refresh fails.
    await library(page).set({ failing: ["sciKbStats", "sciDocuments"] });
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await panel.getByText("下面是上次加载的内容。").waitFor();
    expect(await page.getByText("Paper 0050").isVisible()).toBe(true);
    expect(await page.getByRole("tab", { name: "文献 (1,234)" }).count()).toBe(
      1,
    );
    await page.context().close();
  }, 40_000);

  it("counts all files with a problem although it lists only some", async () => {
    const page = await openLibrary({ strayFiles: 60 });
    const faults = page.getByRole("group", { name: "知识库中的损坏" });
    await faults.getByText("有 60 个文件有问题，不影响使用。").waitFor();
    await faults.getByText("查看有问题的 60 个文件").click();
    expect(await faults.getByRole("listitem").count()).toBe(50);
    await faults.getByText("这里只列出前 50 个。").waitFor();
    // Nothing of this can be repaired by a rebuild.
    expect(await faults.getByRole("button").count()).toBe(0);
    await page.context().close();
  }, 40_000);

  it("names the papers that are set aside and offers to repair them", async () => {
    const cut = {
      document_id: "paper-0101",
      file: "catalog/blocks/paper-0101.jsonl",
      problem: "blocks_unreadable",
      message: "the text blocks of the paper cannot be read (line 11: ...)",
      advice: "rebuild the index to repair it",
    };
    const gone = {
      document_id: "paper-0102",
      file: "sources/paper-0102/paper.pdf",
      problem: "source_missing",
      message: "the stored source file is missing",
      advice:
        "put the original file back in its place, or import the paper again from your copy",
    };
    const page = await openLibrary(
      { documents: 100, cards: 40, setAside: [cut, gone] },
      /文献/,
    );
    const panel = page.locator(".sci-panel");
    const faults = panel.getByRole("group", { name: "知识库中的损坏" });
    await faults
      .getByText(
        "2 篇文献因文件损坏被搁置，不参与检索和引用；知识库其余内容照常可用。",
      )
      .waitFor();
    // The rest of the library is counted and listed as before.
    expect(
      (await panel.locator(".sci-kb-kpi-value").allTextContents()).slice(0, 3),
    ).toEqual(["100", "25,033", "40"]);
    await page.getByText("Paper 0050").waitFor();
    await faults.getByText("查看被搁置的 2 篇文献").click();
    expect(await faults.getByRole("listitem").allTextContents()).toEqual([
      "paper-0101.jsonl文献 paper-0101：文本块文件已损坏。重建索引可以修复。catalog/blocks/paper-0101.jsonl",
      "paper.pdf文献 paper-0102：保存的原文件不见了。请把原文件放回原处，或者用你手里的副本重新导入这篇文献。sources/paper-0102/paper.pdf",
    ]);
    await capture(page, "set-aside-light");

    await faults.getByRole("button", { name: "重建索引来修复" }).click();
    expect(await library(page).sent("sciRebuild")).toEqual([
      { projectId: "p1", scope: "global" },
    ]);
    // The papers that were repaired are in use again once the task is over.
    await library(page).set({ setAside: [gone] });
    await library(page).updateJob("scijob_1", {
      status: "succeeded",
      result: {
        ok: true,
        documents: 101,
        blocks: 25_053,
        method_cards: 40,
        radar_entries: 2000,
        repaired: [{ document_id: cut.document_id, file: cut.file }],
        set_aside: [
          { ...gone, not_repaired: "its source files are missing as well" },
        ],
        problems: [],
        altered: [],
        unchecked: [],
      },
    });
    await tasks(page)
      .getByText(/修复了 1 个文件。仍有 1 篇文献被搁置，其余内容照常可用。/)
      .waitFor();
    await faults.getByText("全局知识库：1 篇文献因文件损坏被搁置").waitFor();
    await page.context().close();

    const english = await openLibrary(
      { language: "en-US", setAside: [gone] },
      /Docs/,
    );
    const group = english.getByRole("group", {
      name: "Damage in the library",
    });
    await group
      .getByText(
        "1 paper is set aside because one of its files is damaged: it is neither searched nor cited. The rest of the library works as before.",
      )
      .waitFor();
    expect(await group.getByRole("button").allTextContents()).toEqual([
      "Rebuild the index to repair",
    ]);
    await english.context().close();
  }, 40_000);

  it("counts a library whose index is damaged and offers to rebuild the index", async () => {
    const page = await openLibrary(
      { indexDamage: "stale block index, stale method_cards index" },
      /方法卡/,
    );
    const panel = page.locator(".sci-panel");
    const damage = panel.getByRole("group", { name: "知识库中的损坏" });
    await damage
      .getByText(
        "全局知识库：检索索引已损坏或与文件不一致，暂时不能搜索。文献、方法卡和雷达条目都还在，重建索引即可恢复。",
        { exact: true },
      )
      .waitFor();
    expect(
      (await panel.locator(".sci-kb-kpi-value").allTextContents()).slice(0, 3),
    ).toEqual(["1,234", "25,033", "13,339"]);
    await page.getByRole("tab", { name: "方法卡 (13,339)" }).waitFor();
    await page.getByText("Method 1", { exact: true }).waitFor();
    expect(await panel.getByText(/还没有方法卡/).count()).toBe(0);

    // A search that the kernel refuses says the same, not the kernel's words.
    await page.getByRole("tab", { name: "路由" }).click();
    await page.evaluate(() =>
      (window as unknown as { library: LibraryFixture }).library.refuse(
        "sciRoute",
        "catalog/index integrity failed; run verify/rebuild (stale block index, stale method_cards index)",
      ),
    );
    const query = panel.getByRole("textbox").first();
    await query.fill("Bessel beams");
    await query.press("Enter");
    await panel
      .getByRole("alert")
      .getByText(
        "检索索引已损坏或与文件不一致，暂时不能搜索。文献都还在：请在“内核”页重建索引",
        { exact: true },
      )
      .waitFor();

    await damage.getByRole("button", { name: "重建索引来修复" }).click();
    expect(await library(page).sent("sciRebuild")).toEqual([
      { projectId: "p1", scope: "global" },
    ]);
    await page.context().close();
  }, 40_000);

  it("says that the disk is too full for the index, not that the index is damaged", async () => {
    const page = await openLibrary({
      indexDamage:
        "Cannot write to the library folder /Volumes/Small/kb: No space left on device. Nothing of the library was lost",
    });
    await page
      .getByRole("group", { name: "知识库中的损坏" })
      .getByText(
        "全局知识库：检索索引没有写完，暂时不能搜索：知识库所在的磁盘已满，无法写入（/Volumes/Small/kb）。知识库已有的内容没有丢失，请腾出空间后再试。",
        { exact: true },
      )
      .waitFor();
    await page.context().close();
  }, 40_000);

  it("says which library folder is gone, in the words of the user", async () => {
    const page = await openLibrary({}, /文献/);
    const panel = page.locator(".sci-panel");
    await page.getByRole("tab", { name: "文献 (1,234)" }).waitFor();
    await page.evaluate(() =>
      (window as unknown as { library: LibraryFixture }).library.refuse(
        "sciKbStats",
        "MathSkillError: The library folder does not exist: /Volumes/Lab/library",
      ),
    );
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await panel
      .getByText(
        "知识库统计加载失败：找不到知识库文件夹：/Volumes/Lab/library。它可能被移动、改名或删除了，或者所在的磁盘没有连接。请把文件夹放回原处（或连接磁盘）后重试，也可以在设置中另选一个文件夹。",
      )
      .waitFor();
    await page.context().close();
  }, 30_000);

  it("says in the settings what is wrong with the kernel and the library folder", async () => {
    const page = await openLibrary();
    const gone = "/Volumes/Lab/library";
    const missing =
      "找不到知识库文件夹：/Volumes/Lab/library。它可能被移动、改名或删除了，或者所在的磁盘没有连接。请把文件夹放回原处（或连接磁盘）后重试，也可以在设置中另选一个文件夹。";
    await page.evaluate(
      ([folder]) => {
        const { library } = window as unknown as { library: LibraryFixture };
        library.answers.sciDoctor = {
          status: "success",
          sidecarReady: true,
          global_kb_root: folder,
          global_kb_error: `The library folder does not exist: ${folder}`,
        };
      },
      [gone] as const,
    );
    await page.getByRole("tab", { name: "内核" }).click();
    await page
      .locator(".sci-panel")
      .getByText(`知识库不能使用：${missing}`)
      .waitFor();

    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page.getByRole("tab", { name: "常规", exact: true }).click();
    const settings = page.locator(".sci-kernel-settings");
    const alert = settings.getByRole("alert");
    await expect
      .poll(() => alert.allInnerTexts())
      .toEqual([`知识库不能使用：${missing}`]);
    expect(await settings.getByText("就绪", { exact: true }).count()).toBe(1);

    await page.evaluate(() => {
      const { library } = window as unknown as { library: LibraryFixture };
      library.answers.setSetting = {};
      library.refuse(
        "setSetting",
        "Error: The library folder needs its complete path: library",
      );
    });
    await settings.getByRole("button", { name: "保存并重连内核" }).click();
    await expect
      .poll(() => alert.allInnerTexts())
      .toContain(
        "知识库文件夹需要写完整路径（例如 /Users/…/library），不能只写 library。",
      );
    await page.context().close();
  }, 30_000);

  it("says that the library has a paper instead of calling it imported again", async () => {
    const page = await openLibrary({}, /文献/);
    await page.evaluate(() => {
      (window as unknown as { library: LibraryFixture }).library.answers = {
        sciIngest: {
          document_id: "paper-0007",
          block_count: 20,
          cards_created: 0,
          kb_scope: "global",
          already_ingested: true,
        },
      };
    });
    await page.getByText("手动指定路径或自定义 document_id（高级）").click();
    await page
      .getByPlaceholder("本地绝对路径或项目相对路径（PDF/TeX/MD 文件或目录）")
      .fill("/Users/me/papers/copy of seven.pdf");
    await page.getByRole("button", { name: "入库 L1" }).click();
    await page
      .locator(".sci-notice-banner.ok")
      .getByText("全局知识库中已有这篇文献（paper-0007），没有重复入库。", {
        exact: true,
      })
      .waitFor();
    await page.context().close();
  }, 30_000);

  it("does not forget authorized folders that could not be loaded", async () => {
    const page = await openLibrary({ failing: ["sciExternalRoots"] }, /雷达/);
    await page.getByText(/已授权目录加载失败/).waitFor();
    expect(await page.getByText(/可授权本机 Zotero/).count()).toBe(0);
    // Adding a folder now would overwrite the others.
    expect(
      await page.getByRole("button", { name: "+ 授权目录" }).isDisabled(),
    ).toBe(true);
    await library(page).set({ failing: [] });
    await page.getByRole("button", { name: "重试" }).click();
    await page.getByText("/Users/me/Zotero").waitFor();
    expect(
      await page.getByRole("button", { name: "+ 授权目录" }).isDisabled(),
    ).toBe(false);
    await page.context().close();
  }, 30_000);

  it("shows what the chosen scope holds, and when that is nothing", async () => {
    const page = await openLibrary({}, /文献/);
    await page.getByRole("tab", { name: "文献 (1,234)" }).waitFor();
    await page.getByRole("button", { name: "仅当前项目" }).click();
    await page.getByRole("tab", { name: "文献 (0)" }).waitFor();
    await page.getByText(/知识库尚未录入文献/).waitFor();
    expect(await page.locator(".sci-panel").getByRole("alert").count()).toBe(0);
    await page.getByRole("button", { name: "仅全局库" }).click();
    await page.getByText("Paper 0050").waitFor();
    await page.context().close();
  }, 30_000);

  it("says that the folder of the project is gone instead of counting nothing", async () => {
    const page = await openLibrary({}, /文献/);
    await page.getByRole("tab", { name: "文献 (1,234)" }).waitFor();
    const gone =
      "找不到项目文件夹：/Volumes/Lab/QED。它可能被移动、改名或删除了，或者所在的磁盘没有连接。";
    await page.evaluate(
      (reason) =>
        (window as unknown as { library: LibraryFixture }).library.refuse(
          "sciKbStats",
          reason,
        ),
      gone,
    );
    await page.getByRole("button", { name: "仅当前项目" }).click();
    await page
      .locator(".sci-global-banner")
      .getByText(`知识库统计加载失败：${gone}`)
      .waitFor();
    expect((await library(page).sent("sciKbStats")).at(-1)).toEqual({
      projectId: "p1",
      scope: "project",
    });
    await page.getByRole("tab", { name: "文献", exact: true }).waitFor();
    await page.context().close();
  }, 30_000);

  it("breaks long paths instead of cutting them off", async () => {
    const page = await openLibrary({}, /内核/);
    const paths = page.locator(".sci-panel .sci-badge-mono");
    await paths.first().waitFor();
    const beyond = await paths.evaluateAll((items) => {
      const edge = document
        .querySelector(".sci-panel")!
        .getBoundingClientRect().right;
      return items
        .filter((item) => item.getBoundingClientRect().right > edge)
        .map((item) => item.textContent);
    });
    expect(beyond).toEqual([]);
    await page.context().close();
  }, 40_000);

  it("shows a source with a long path without getting wider than the panel", async () => {
    const page = await openLibrary({}, /方法卡/);
    await page.getByRole("button", { name: "查看锚点原文" }).first().click();
    await page.getByText("The probability of emission.").waitFor();
    const hidden = await page
      .locator(".sci-panel")
      .evaluate((panel) => panel.scrollWidth - panel.clientWidth);
    expect(hidden).toBeLessThanOrEqual(0);
    await page.context().close();
  }, 40_000);

  it("keeps the buttons of a route hit inside the panel when its title has no spaces", async () => {
    const page = await openLibrary();
    await page.getByPlaceholder(/具体问题查询/).fill("twisted photons");
    await page.getByRole("button", { name: "执行三通道路由" }).click();
    await page.getByRole("button", { name: "回查原文", exact: true }).waitFor();
    const beyond = await page.locator(".sci-panel").evaluate((panel) => {
      const edge = panel.getBoundingClientRect().left + panel.clientWidth;
      return [
        `the panel scrolls sideways by ${panel.scrollWidth - panel.clientWidth}`,
        ...[...panel.querySelectorAll(".sci-card-head .sci-row > *")]
          .filter((item) => item.getBoundingClientRect().right > edge)
          .map((item) => item.textContent),
      ];
    });
    expect(beyond).toEqual(["the panel scrolls sideways by 0"]);
    await capture(page, "route-long-title");
    await page.context().close();
  }, 40_000);

  it("says that a search found nothing, and which English words it looked for", async () => {
    const page = await openLibrary();
    const search = async (
      query: string,
      translated_terms: Array<{ source: string; target: string }>,
    ) => {
      await page.evaluate((terms) => {
        (
          window as unknown as { library: LibraryFixture }
        ).library.answers.sciRoute = {
          query_plan: { translated_terms: terms },
          channels: {
            channel_a_relevance: [],
            channel_m_framework: [],
            channel_b_inspiration: [],
          },
        };
      }, translated_terms);
      await page.getByPlaceholder(/具体问题查询/).fill(query);
      await page.getByRole("button", { name: "执行三通道路由" }).click();
    };
    const panel = page.locator(".sci-panel");
    await search("布莱特-惠勒过程的光子能量", [
      { source: "布莱特-惠勒", target: "Breit-Wheeler" },
      { source: "光子", target: "photon" },
    ]);
    await panel
      .getByText(
        "文献库中没有找到相关条目（已同时用英文检索：布莱特-惠勒 = Breit-Wheeler；光子 = photon）。可以换一个英文名称再检索。",
      )
      .waitFor();
    expect(await panel.getByText("(0)").count()).toBe(0);
    await capture(page, "route-nothing-found");

    await search("湍流", []);
    await panel
      .getByText("文献库中没有找到相关条目。可以换一个英文名称再检索。")
      .waitFor();
    await page.context().close();
  }, 40_000);

  it("does not ask for another folder when the folder dialog is cancelled", async () => {
    const page = await openLibrary({}, /文献/);
    await page.evaluate(() => {
      (window as unknown as { library: LibraryFixture }).library.pickedFolder =
        undefined;
      const api = window.tsunami as unknown as Record<string, unknown>;
      api.pickProject = async () => "/Users/me/elsewhere";
    });
    await page.getByRole("button", { name: "批量导入文件夹" }).click();
    await page.waitForTimeout(300);
    expect(await library(page).sent("sciBatchIngest")).toEqual([]);
    await page.context().close();
  }, 30_000);
});

describe("the other scientific panels", () => {
  it("never present failed requests as missing computations", async () => {
    const page = await openPanel("compute", {
      failing: ["sciRuns", "sciJobStatus"],
    });
    const panel = page.locator(".sci-panel");
    await panel
      .getByText("计算留档加载失败：The scientific kernel is not running。")
      .waitFor();
    await panel
      .getByText("后台作业加载失败：The scientific kernel is not running。")
      .waitFor();
    expect(await panel.getByText(/暂无计算留档/).count()).toBe(0);
    expect(
      await panel.getByRole("tab", { name: "计算留档", exact: true }).count(),
    ).toBe(1);

    await library(page).set({
      failing: [],
      runs: 50,
      jobs: [
        {
          job_id: "scijob_sweep",
          kind: "compute",
          project_root: "/Users/me/lab",
          title: "Parameter sweep",
          status: "running",
          started_at: "2026-12-17T08:00:00Z",
          elapsed_ms: 5000,
        },
      ],
    });
    await panel
      .getByRole("alert")
      .filter({ hasText: "计算留档加载失败" })
      .getByRole("button", { name: "重试" })
      .click();
    // The archive may hold more than the 50 runs that are listed.
    await panel.getByRole("tab", { name: "计算留档 (50+)" }).waitFor();
    await panel
      .getByRole("alert")
      .getByRole("button", { name: "重试" })
      .click();
    await panel.getByText("运行中").waitFor();
    expect(await panel.getByRole("alert").count()).toBe(0);

    // It ends without a message.
    await library(page).set({ runs: 49 });
    await library(page).updateJob("scijob_sweep", { status: "succeeded" });
    await panel.getByText("运行中").waitFor({ state: "detached" });
    await panel.getByRole("tab", { name: "计算留档 (49)" }).waitFor();

    await library(page).set({ runs: 0 });
    await panel.getByRole("button", { name: "刷新留档与作业" }).click();
    await panel.getByText(/暂无计算留档/).waitFor();
    await panel.getByRole("tab", { name: "计算留档 (0)" }).waitFor();
    await page.context().close();
  }, 40_000);

  it("say why a background computation failed", async () => {
    const page = await openPanel("compute");
    await library(page).set({
      jobs: [
        {
          job_id: "scijob_rate",
          kind: "run_script",
          project_root: "/Users/me/lab",
          title: "Emission rate",
          status: "failed",
          started_at: "2026-12-17T08:00:00Z",
          elapsed_ms: 2100,
          error: "RuntimeError: no convergence at chi = 10",
        },
      ],
    });
    const panel = page.locator(".sci-panel");
    await panel.getByRole("button", { name: "刷新留档与作业" }).click();
    const job = panel.locator(".sci-card", { hasText: "Emission rate" });
    await job.getByText("失败", { exact: true }).waitFor();
    await job.getByText("RuntimeError: no convergence at chi = 10").waitFor();
    await capture(page, "compute-failed-job");
    await page.context().close();
  }, 40_000);

  it("never present failed requests as nothing to review", async () => {
    const page = await openPanel("reviews", { failing: ["sciReviewList"] });
    const panel = page.locator(".sci-panel");
    await panel
      .getByText("核查记录加载失败：The scientific kernel is not running。")
      .waitFor();
    expect(await panel.getByText(/暂无待签核建议/).count()).toBe(0);
    expect(await panel.getByText(/\(0\)/).count()).toBe(0);
    await library(page).set({ failing: [] });
    await panel.getByRole("button", { name: "重试" }).click();
    await panel.getByText(/暂无待签核建议/).waitFor();
    await page.context().close();
  }, 40_000);

  it("name a review that cannot be read, in the list and at its block", async () => {
    const file = "catalog/reviews/0123abcd.json";
    const page = await openPanel("reviews");
    await page.evaluate((damaged) => {
      const { answers } = (window as unknown as { library: LibraryFixture })
        .library;
      const unreadable = {
        file: damaged,
        block_id: "blk-route",
        problem: "review_unreadable",
        message: "the review cannot be read and does not count",
        advice: "rebuild the index to drop it",
      };
      answers.sciReviewList = {
        reviews: [],
        proposals: [],
        unreadable: [unreadable],
      };
      answers.sciShow = {
        block_id: "blk-route",
        document_id: "paper-0001",
        relative_path: "sources/paper-0001/paper.pdf",
        origin_kind: "literature",
        transcription_status: "unreviewed_extraction",
        derivation_status: "unreviewed",
        text: "The probability of emission.",
        unreadable_reviews: [damaged],
      };
    }, file);
    const panel = page.locator(".sci-panel");
    await panel.getByRole("button", { name: "刷新" }).click();
    await panel.getByText("有 1 条核查记录无法读取，没有计入").click();
    await panel
      .getByText(
        "文本块 blk-route：核查记录无法读取，没有计入。重建索引会去掉它（原来的文件会留一份），之后请重新核查这个文本块。",
      )
      .waitFor();
    await panel.getByText(file).waitFor();
    await capture(page, "review-unreadable");

    await togglePanel(page);
    await page.getByPlaceholder(/具体问题查询/).fill("twisted photons");
    await page.getByRole("button", { name: "执行三通道路由" }).click();
    await page.getByRole("button", { name: "回查原文", exact: true }).click();
    await page.getByText("有核查记录无法读取").waitFor();
    await capture(page, "block-with-unreadable-review");
    await page.context().close();
  }, 40_000);
});

describe("the memory dashboard", () => {
  it("counts the library without loading it and says when that fails", async () => {
    const page = await openPanel("literature", {
      failing: ["sciKbStats", "sciRuns", "sciReviewList"],
    });
    await page
      .locator(".activity-bar")
      .getByRole("button", { name: /记忆/ })
      .click();
    const overview = page.locator(".sci-dash-kpi-bar");
    const values = () => overview.locator("strong").allTextContents();
    await page
      .getByText("科研数据加载失败：The scientific kernel is not running。")
      .waitFor();
    expect(await values()).toEqual(["—", "—", "—", "—", "—"]);
    expect(await overview.getByText("已清空").count()).toBe(0);

    await library(page).set({ failing: [], runs: 100 });
    await page.getByRole("button", { name: "重试" }).click();
    await expect
      .poll(values)
      .toEqual(["2,000", "1,234", "13,339", "100+", "0"]);
    expect(await page.getByText(/科研数据加载失败/).count()).toBe(0);
    await capture(page, "memory-dashboard-light");

    // Counts that are known stay while one of the requests fails.
    await library(page).set({ failing: ["sciRuns"] });
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await page.getByText(/科研数据加载失败/).waitFor();
    expect(await values()).toEqual(["2,000", "1,234", "13,339", "100+", "0"]);
    for (const method of ["sciDocuments", "sciRadarList", "sciCards"])
      expect(await library(page).sent(method)).toEqual([]);
    await page.context().close();
  }, 40_000);
});

describe("the @ menu of the composer", () => {
  const composer = (page: Page) =>
    page.locator(".conversation-column .composer textarea");
  const options = (page: Page) => page.locator(".mention-menu [role=option]");

  it("offers matches of the library together with files", async () => {
    const page = await openPanel("compute");
    const input = composer(page);
    await input.pressSequentially("Compare @bessel", { delay: 30 });
    await options(page).filter({ hasText: "Paper 0011" }).waitFor();
    // Asked once for what was typed, never for everything.
    expect(await library(page).sent("sciDocuments")).toEqual([
      { projectId: "p1", query: "bessel", limit: 20 },
    ]);
    expect(await library(page).sent("sciCards")).toEqual([
      { projectId: "p1", query: "bessel", limit: 20 },
    ]);
    expect(await options(page).first().textContent()).toBe("notes/bessel.tex");
    expect(await options(page).count()).toBe(20);
    expect(await options(page).nth(1).textContent()).toBe(
      "doc:paper-0001Paper 0001: Bessel beams",
    );
    await capture(page, "mention-menu-light");

    // The highlight stays in view while it is moved with the keyboard.
    for (let step = 0; step < 15; step++) await input.press("ArrowDown");
    const active = page.locator(".mention-menu [aria-selected=true]");
    expect(
      await active.evaluate((option) => {
        const menu = option.closest(".mention-menu")!.getBoundingClientRect();
        const box = option.getBoundingClientRect();
        return box.top >= menu.top && box.bottom <= menu.bottom;
      }),
    ).toBe(true);
    for (let step = 0; step < 14; step++) await input.press("ArrowUp");
    await input.press("Enter");
    expect(await input.inputValue()).toBe("Compare @doc:paper-0001 ");
    expect(await options(page).count()).toBe(0);
    await page.context().close();
  }, 40_000);

  it("searches one kind behind a namespace and ignores late answers", async () => {
    const page = await openPanel("compute");
    const input = composer(page);
    await page.evaluate(() => {
      (
        window as unknown as { library: LibraryFixture }
      ).library.slowQueries.plasma = 1500;
    });
    await input.fill("@doc:plasma");
    await expect
      .poll(async () => (await library(page).sent("sciDocuments")).length)
      .toBe(1);
    await input.fill("@doc:0011");
    await options(page).filter({ hasText: "Paper 0011" }).waitFor();
    await page.waitForTimeout(1600);
    expect(await options(page).allTextContents()).toEqual([
      "doc:paper-0011Paper 0011: Bessel beams",
    ]);
    expect(await library(page).sent("sciCards")).toEqual([]);

    await input.fill("@block:0011");
    await expect
      .poll(async () => (await options(page).allTextContents()).at(0))
      .toMatch(/^block:block-\d+Method \d+$/);
    await page.context().close();
  }, 40_000);

  it("says when the library cannot be searched and still offers files", async () => {
    const page = await openPanel("compute", { failing: ["sciDocuments"] });
    const input = composer(page);
    await input.fill("@bess");
    await page
      .locator(".mention-menu")
      .getByText("文献库搜索失败：The scientific kernel is not running")
      .waitFor();
    expect(await options(page).allTextContents()).toEqual(["notes/bessel.tex"]);

    // Without any match, Enter is not caught by the message and Escape closes it.
    await input.fill("@nothing-like-this");
    await expect.poll(() => options(page).count()).toBe(0);
    await page.locator(".mention-menu").waitFor();
    await input.press("Escape");
    await page.locator(".mention-menu").waitFor({ state: "detached" });
    await page.context().close();
  }, 40_000);
});
