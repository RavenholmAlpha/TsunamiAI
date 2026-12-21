import type { AddressInfo } from "node:net";
import { type Browser, chromium, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STICK_THRESHOLD_PX } from "../src/renderer/approvalQueue.js";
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

async function open(
  options: LibraryFixtureOptions = {},
  viewport = { width: 1380, height: 900 },
): Promise<Page> {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  await page.addInitScript(installLibraryFixture, options);
  // The first page waits until the development server has compiled everything.
  await page.goto(url, { timeout: 30_000 });
  await composer(page).waitFor({ timeout: 30_000 });
  return page;
}

const currentMode = (page: Page) =>
  page.locator(".mode-segment [aria-pressed=true]").innerText();

const composer = (page: Page) =>
  page.locator(".conversation-column .composer textarea");

describe("a command and its prompt in one line", () => {
  const question = "谐振子基态的能量是多少？以及它的波函数，写成归一化的形式";
  const enter = async (page: Page, text: string) => {
    await composer(page).fill(text);
    await composer(page).press("Enter");
  };
  const sent = (page: Page) =>
    page.evaluate(() =>
      (window as unknown as { library: LibraryFixture }).library.requests
        .filter((request) => request.method === "enqueueMessage")
        .map(({ params }) => ({ mode: params.mode, prompt: params.prompt })),
    );

  it("sends the question to the mode that was named", async () => {
    const page = await open();
    expect(await currentMode(page)).toBe("执行");
    await enter(page, `/solve ${question}`);
    await expect
      .poll(() => sent(page))
      .toEqual([{ mode: "solve", prompt: question }]);
    expect(await currentMode(page)).toBe("解题报告");
    await expect.poll(() => composer(page).inputValue()).toBe("");
    // The line comes back as it was typed.
    await composer(page).press("ArrowUp");
    expect(await composer(page).inputValue()).toBe(`/solve ${question}`);
    await page.context().close();
  });

  it("keeps the question and the mode if the message is refused", async () => {
    const page = await open();
    await page.evaluate(() =>
      (window as unknown as { library: LibraryFixture }).library.refuse(
        "enqueueMessage",
        `Error: the disk is full\n[TSUNAMI_REQUEST:${JSON.stringify({ code: "REQUEST_FAILED", outcome: "not_started" })}]`,
      ),
    );
    await enter(page, `/solve ${question}`);
    await page.getByText("文字仍在输入框中，可以再次发送。").waitFor();
    expect(await composer(page).inputValue()).toBe(question);
    expect(await currentMode(page)).toBe("解题报告");
    await composer(page).press("Enter");
    await expect
      .poll(() => sent(page))
      .toEqual([
        { mode: "solve", prompt: question },
        { mode: "solve", prompt: question },
      ]);
    await page.context().close();
  });

  it("offers the text as a new goal, and leaves the goal mode the same way", async () => {
    const page = await open();
    await enter(page, "/goal ship the report");
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await expect
      .poll(() => dialog.locator("textarea").first().inputValue())
      .toBe("ship the report");
    expect(await sent(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });

    await page.locator(".mode-segment").getByText("目标").click();
    await enter(page, "/execute run the tests");
    await expect
      .poll(() => sent(page))
      .toEqual([{ mode: "execute", prompt: "run the tests" }]);
    expect(await currentMode(page)).toBe("执行");
    await page.context().close();
  });
});

it("keeps following the conversation while a question waits for an answer", async () => {
  const page = await open({ messages: 40 });
  const transcript = page.locator(".conversation-scroll");
  const belowView = () =>
    transcript.evaluate(
      (view) => view.scrollHeight - view.scrollTop - view.clientHeight,
    );
  await page.getByText("Answer 40").waitFor();
  expect(await belowView()).toBeLessThanOrEqual(STICK_THRESHOLD_PX);
  await page.evaluate(() =>
    (window as unknown as { library: LibraryFixture }).library.askApproval(
      "sci_run_script",
      { title: "Monte Carlo integration", code: "print(1)" },
    ),
  );
  await page.getByRole("button", { name: "允许一次", exact: true }).waitFor();
  // Scrolling would be smooth and take a moment.
  await page.waitForTimeout(800);
  expect(await belowView()).toBeLessThanOrEqual(STICK_THRESHOLD_PX);
  await page.context().close();
});

it("keeps the end of the conversation in view when it gets less room", async () => {
  const page = await open({ messages: 40 }, { width: 1280, height: 900 });
  const transcript = page.locator(".conversation-scroll");
  const belowView = () =>
    transcript.evaluate(
      (view) => view.scrollHeight - view.scrollTop - view.clientHeight,
    );
  await page.getByText("Answer 40").waitFor();
  await expect.poll(belowView).toBeLessThanOrEqual(STICK_THRESHOLD_PX);
  await page.setViewportSize({ width: 1280, height: 640 });
  await page.waitForTimeout(300);
  expect(await belowView()).toBeLessThanOrEqual(STICK_THRESHOLD_PX);
  // Who reads further up is not pulled down.
  await transcript.evaluate((view) => view.scrollBy(0, -600));
  await page.waitForTimeout(100);
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.waitForTimeout(300);
  expect(await belowView()).toBeGreaterThan(400);
  await page.context().close();
});

it.each([
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 1024, height: 768 },
  { width: 1024, height: 640 },
])(
  "keeps the decision about a tool in view beside the report, at $width × $height",
  async (viewport) => {
    const page = await open({ running: true, messages: 4 }, viewport);
    await page.locator(".mode-segment").getByText("解题报告").click();
    await page.locator(".right-dock-follow-toggle").waitFor();
    await page.evaluate(() =>
      (window as unknown as { library: LibraryFixture }).library.askApproval(
        "sci_run_script",
        {
          title: "Monte Carlo integration",
          code: Array.from({ length: 60 }, (_, n) => `x_${n} = ${n}`).join(
            "\n",
          ),
        },
      ),
    );
    for (const name of ["允许一次", "拒绝此操作"]) {
      const button = page.getByRole("button", { name, exact: true });
      await button.waitFor();
      expect(
        await button.evaluate((node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return node.contains(
            document.elementFromPoint(x + width / 2, y + height / 2),
          );
        }),
        name,
      ).toBe(true);
    }
    expect(
      await page.locator(".approval-banner-args").evaluate((node) => {
        const { x, y } = node.getBoundingClientRect();
        return document.elementFromPoint(x + 12, y + 12) === node;
      }),
      "the first line of the code",
    ).toBe(true);
    await page.context().close();
  },
);

it("names the files that a rewind changes, and can undo it", async () => {
  const page = await open();
  const requests = () =>
    page.evaluate(() =>
      (window as unknown as { library: LibraryFixture }).library.requests
        .filter(({ method }) => method === "rewindRun")
        .map(({ params }) => params),
    );
  const happened = (type: string, payload = {}) =>
    page.evaluate(
      ([type, payload]) =>
        (window as unknown as { library: LibraryFixture }).library.emit(
          type,
          payload,
          { sessionId: "s1", runId: "r1" },
        ),
      [type, payload] as const,
    );
  await happened("checkpoint.created", { ref: "run-r1" });
  await page.getByRole("button", { name: "回退文件" }).click();
  const dialog = page.getByRole("dialog");
  const text = await dialog.innerText();
  for (const part of [
    "删除 9 个文件：笔记 1.md、笔记 2.md",
    "等",
    "恢复 1 个文件",
    "论文.tex",
    "可以撤销",
  ])
    expect(text).toContain(part);
  expect(text).not.toContain("笔记 9.md");
  expect(await requests()).toEqual([{ runId: "r1", preview: true }]);
  await dialog.getByRole("button", { name: "回退", exact: true }).click();
  await expect
    .poll(requests)
    .toEqual([{ runId: "r1", preview: true }, { runId: "r1" }]);

  await happened("checkpoint.restored", { undo: false, backup: "saved-1" });
  await page.getByRole("button", { name: "撤销回退" }).click();
  await dialog.getByRole("button", { name: "撤销回退" }).click();
  await expect
    .poll(async () => (await requests()).slice(2))
    .toEqual([
      { runId: "r1", undo: "saved-1", preview: true },
      { runId: "r1", undo: "saved-1" },
    ]);
  await happened("checkpoint.restored", { undo: true, backup: "saved-2" });
  await page.getByText("已撤销回退").waitFor();
  await page.context().close();
});

it("says that the model is asked again after an error", async () => {
  const page = await open({ running: true });
  const working = page.locator(".working-row");
  await working.getByText("执行中").waitFor();
  const emit = (type: string, payload: Record<string, unknown>) =>
    page.evaluate(
      ([name, data]) =>
        (window as unknown as { library: LibraryFixture }).library.emit(
          name as string,
          data as Record<string, unknown>,
          { sessionId: "s1", runId: "r1" },
        ),
      [type, payload],
    );
  await emit("run.retrying", {
    attempt: 2,
    maxAttempts: 3,
    error: "503: Service Unavailable",
  });
  await working
    .getByText("模型服务暂时出错或过载。正在重新请求…", { exact: true })
    .waitFor();
  expect(
    await working.locator("[title]").first().getAttribute("title"),
  ).toContain("503: Service Unavailable");
  await emit("assistant.delta", { text: "The phase" });
  await working.getByText("执行中").waitFor();
  expect(await working.innerText()).not.toContain("重新请求");
  await page.context().close();
});

it("opens a session in the mode it was last used in", async () => {
  const page = await open({ otherSession: "solve" });
  const session = (title: string) =>
    page.locator(".sidebar").getByText(title).first();
  expect(await currentMode(page)).toBe("执行");
  await session("Radiation reaction").click();
  await expect.poll(() => currentMode(page)).toBe("解题报告");
  await session("Vortex beams").click();
  await expect.poll(() => currentMode(page)).toBe("执行");
  await page.context().close();
});

it("offers a session in a project that has none", async () => {
  const page = await open({ withoutSession: true });
  const conversation = page.locator(".conversation-content");
  expect(await conversation.innerText()).not.toContain("正在加载");
  await conversation.getByRole("button", { name: "新会话" }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { library: LibraryFixture }).library.requests
          .filter((request) => request.method === "createSession")
          .map(({ params }) => params.projectId),
      ),
    )
    .toEqual(["p1"]);
  await page.context().close();
});

it("leads from a refused message to the plan that has to be decided first", async () => {
  const page = await open({ messages: 12 });
  await page.evaluate(() => {
    const { library } = window as unknown as { library: LibraryFixture };
    library.set({
      plan: {
        id: "plan_s1",
        projectId: "p1",
        sessionId: "s1",
        version: 1,
        text: "Derive the amplitude, then integrate.",
        digest: "d1",
        status: "approved",
      },
      messages: [
        {
          id: "m1",
          projectId: "p1",
          sessionId: "s1",
          prompt: "Solve it",
          mode: "solve",
          status: "failed",
          error:
            "PLAN_APPROVAL_REQUIRED: execute the current approved plan by version and digest",
          createdAt: "2026-12-17T08:00:00.000Z",
        },
      ],
    });
    library.emit("plan.decided", {}, { sessionId: "s1", runId: "r1" });
    library.emit("message.queue.updated", { id: "m1", status: "failed" });
  });
  const queue = page.locator(".message-queue-panel");
  await queue.getByText(/这个会话里有一份计划还没有处理/).waitFor();
  const withdraw = page.getByRole("button", { name: "撤回批准" });
  await queue.getByRole("button", { name: "查看计划" }).click();
  // It stands above a long conversation.
  await expect
    .poll(() =>
      withdraw.evaluate((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return (
          document.elementFromPoint(x + width / 2, y + height / 2) === button
        );
      }),
    )
    .toBe(true);
  await withdraw.click();
  await page.locator(".collaboration-plan[data-status=rejected]").waitFor();
  await page.context().close();
});
