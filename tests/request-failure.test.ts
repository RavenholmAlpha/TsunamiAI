import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  describeFailure,
  failureReason,
} from "../src/renderer/ui/TechnicalErrorDetails.js";
import {
  installLibraryFixture,
  type LibraryFixture,
  type LibraryFixtureOptions,
} from "./sci-library.fixture.js";

const fromMain = (message: string) =>
  new Error(`Error invoking remote method 'tsunami:request': ${message}`);
const metadata = (outcome: string, code = "REQUEST_FAILED") =>
  JSON.stringify({ code, outcome, operationId: "op-1" });

describe("the reason of a failed request", () => {
  it("is what the Host said, without transport details", () => {
    const refused = fromMain(
      `Error: At least one file or folder path is required\n[TSUNAMI_REQUEST:${metadata("not_started")}]`,
    );
    expect(failureReason(refused)).toBe(
      "At least one file or folder path is required",
    );
    expect(failureReason(refused.message)).toBe(
      "At least one file or folder path is required",
    );
    expect(describeFailure(refused, "zh-CN")).toBe(
      "At least one file or folder path is required",
    );
    expect(failureReason(new Error("Fixture Host is unavailable"))).toBe(
      "Fixture Host is unavailable",
    );
    expect(failureReason(`Could not stop the run: ${refused}`)).toBe(
      "Could not stop the run: At least one file or folder path is required",
    );
    // The kind of a kernel error often says more than its text.
    expect(failureReason(fromMain("Error: KeyError: 'work_id'"))).toBe(
      "KeyError: 'work_id'",
    );
  });

  it("is missing when the request got no answer, and is then explained", () => {
    const timeout = fromMain(
      `HostRequestError: ${metadata("unknown", "REQUEST_TIMEOUT")}`,
    );
    expect(failureReason(timeout)).toBeUndefined();
    expect(describeFailure(timeout, "zh-CN")).toBe("后台服务没有及时回应");
    const disconnected = fromMain(
      `HostRequestError: Runtime Host disconnected: ${metadata("unknown", "REQUEST_DISCONNECTED")}`,
    );
    expect(failureReason(disconnected)).toBeUndefined();
    expect(describeFailure(disconnected, "en-US")).toBe(
      "The connection to the background service was lost",
    );
    for (const message of [
      "Error: connect ENOENT /Users/me/Library/Application Support/TSUNAMI Sci/host.sock",
      "Error: connect ECONNREFUSED /Users/me/Library/Application Support/TSUNAMI Sci/host.sock",
      "Error: Runtime Host is not connected",
    ]) {
      expect(failureReason(fromMain(message))).toBeUndefined();
      expect(describeFailure(fromMain(message), "zh-CN")).toBe(
        "连接不上后台服务",
      );
    }
    // The window itself says why the service does not run.
    const gaveUp = fromMain(
      `Error: Runtime Host is not available: ended by SIGKILL\n[TSUNAMI_REQUEST:${metadata("not_started", "HOST_UNAVAILABLE")}]`,
    );
    expect(failureReason(gaveUp)).toBeUndefined();
    expect(describeFailure(gaveUp, "zh-CN")).toBe("后台服务没有运行");
    expect(describeFailure(gaveUp, "en-US")).toBe(
      "The background service is not running",
    );
    expect(failureReason("")).toBeUndefined();
    expect(failureReason(undefined)).toBeUndefined();
  });

  it("never shows credentials and stays short", () => {
    const leaking = failureReason(
      fromMain(
        `Error: provider refused; apiKey=SYNTHETIC_SECRET; retry later\n[TSUNAMI_REQUEST:${metadata("failed")}]`,
      ),
    );
    expect(leaking).toContain("provider refused");
    expect(leaking).not.toContain("SYNTHETIC_SECRET");
    expect(
      new TextEncoder().encode(failureReason(new Error("x".repeat(5000))))
        .length,
    ).toBeLessThanOrEqual(600);
  });
});

describe("the banner for a failed request", () => {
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

  async function open(options: LibraryFixtureOptions = {}): Promise<Page> {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      colorScheme: options.theme ?? "light",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    await page.addInitScript(installLibraryFixture, options);
    // The first page waits until the development server has compiled everything.
    await page.goto(url, { timeout: 30_000 });
    await composer(page).waitFor({ timeout: 30_000 });
    return page;
  }

  async function capture(page: Page, name: string) {
    const directory = process.env.TSUNAMI_UI_SCREENSHOT_DIR;
    if (!directory) return;
    fs.mkdirSync(directory, { recursive: true });
    await page.screenshot({ path: path.join(directory, `${name}.png`) });
  }

  const composer = (page: Page) =>
    page.locator(".conversation-column .composer textarea");
  const banner = (page: Page) => page.locator(".main-area > [role=alert]");
  const unconfirmed = (page: Page) =>
    page.getByRole("region", { name: "发送结果待确认" });
  const send = async (page: Page, text: string) => {
    await composer(page).fill(text);
    await page.locator(".conversation-column .send-button").click();
  };
  const newSession = (page: Page) =>
    page.getByRole("button", { name: "新会话" }).first().click();
  const query = (page: Page) =>
    banner(page).getByRole("button", { name: "查询操作状态" });
  /** The next requests of this method fail with these errors. */
  const refuse = (page: Page, method: string, ...errors: Error[]) =>
    page.evaluate(
      ([name, messages]) =>
        (window as unknown as { library: LibraryFixture }).library.refuse(
          name as string,
          ...(messages as string[]),
        ),
      [method, errors.map((error) => error.message)] as const,
    );
  const ledger = (page: Page, operation: LibraryFixture["operation"]) =>
    page.evaluate((entry) => {
      (window as unknown as { library: LibraryFixture }).library.operation =
        entry;
    }, operation);
  const sent = (page: Page, method: string) =>
    page.evaluate(
      (name) =>
        (window as unknown as { library: LibraryFixture }).library.requests
          .filter((request) => request.method === name)
          .map((request) => request.params),
      method,
    );
  /** The app looks at the Host again, as it does every 15 seconds. */
  const refreshInBackground = async (page: Page) => {
    const before = (await sent(page, "snapshot")).length;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect
      .poll(async () => (await sent(page, "snapshot")).length)
      .toBeGreaterThan(before);
    await page.waitForTimeout(200);
  };
  const answered = (message: string, outcome: string) =>
    fromMain(`Error: ${message}\n[TSUNAMI_REQUEST:${metadata(outcome)}]`);
  const unanswered = (code: string) =>
    fromMain(`HostRequestError: ${metadata("unknown", code)}`);

  it("says why a message was refused and lets the corrected text be sent", async () => {
    const page = await open();
    await refuse(
      page,
      "enqueueMessage",
      answered("Invalid parameter: mode", "not_started"),
    );
    await send(page, "Derive the spectrum");
    await banner(page).getByText("请求失败：Invalid parameter: mode").waitFor();
    await banner(page)
      .getByText("没有执行任何操作。文字仍在输入框中，可以再次发送。")
      .waitFor();
    expect(await query(page).count()).toBe(0);
    expect(await composer(page).inputValue()).toBe("Derive the spectrum");
    expect(await unconfirmed(page).count()).toBe(0);
    await capture(page, "request-refused-light");

    await send(page, "Derive the spectrum of a twisted photon");
    await expect.poll(() => composer(page).inputValue()).toBe("");
    expect(await banner(page).count()).toBe(0);
    const messages = await sent(page, "enqueueMessage");
    expect(messages.map((message) => message.prompt)).toEqual([
      "Derive the spectrum",
      "Derive the spectrum of a twisted photon",
    ]);
    expect(messages[1]?.id).not.toBe(messages[0]?.id);
    await page.context().close();
  }, 40_000);

  it("knows that a message is not waiting anywhere if the Host could not take it", async () => {
    const page = await open({ language: "en-US" });
    await refuse(
      page,
      "enqueueMessage",
      answered("Select an enabled model before sending a message", "unknown"),
    );
    await send(page, "Derive the spectrum");
    await banner(page)
      .getByText(
        "Request failed: Select an enabled model before sending a message",
      )
      .waitFor();
    await banner(page)
      .getByText(
        "Nothing was executed. The text is still in the composer and can be sent again.",
      )
      .waitFor();
    expect(
      await page
        .getByRole("region", { name: "Unconfirmed submission" })
        .count(),
    ).toBe(0);
    await page.context().close();
  }, 40_000);

  it("keeps the reason while it finds out what became of a message", async () => {
    const page = await open();
    await refuse(page, "enqueueMessage", unanswered("REQUEST_TIMEOUT"));
    await send(page, "Derive the spectrum");
    const reason = banner(page).getByText("请求失败：后台服务没有及时回应");
    await reason.waitFor();
    await banner(page).getByText("还不知道操作是否已经执行").waitFor();
    await unconfirmed(page).waitFor();
    await capture(page, "request-unanswered-light");

    await ledger(page, { outcome: "pending" });
    await query(page).click();
    await banner(page).getByText("操作仍在进行").waitFor();
    expect(await reason.isVisible()).toBe(true);

    await refuse(
      page,
      "getOperation",
      answered("database is locked", "failed"),
    );
    await query(page).click();
    await banner(page)
      .getByText("无法查询操作状态：database is locked")
      .waitFor();
    expect(await reason.isVisible()).toBe(true);

    await ledger(page, { outcome: "not_started" });
    await query(page).click();
    await banner(page)
      .getByText("没有执行任何操作。文字仍在输入框中，可以再次发送。")
      .waitFor();
    expect(await reason.isVisible()).toBe(true);
    expect(await query(page).count()).toBe(0);
    expect(await unconfirmed(page).count()).toBe(0);
    expect(
      new Set(
        (await sent(page, "getOperation")).map((params) => params.operationId),
      ),
    ).toEqual(new Set(["op-1"]));
    await page.context().close();
  }, 40_000);

  it("says when an operation had worked after all and shows its result", async () => {
    const page = await open();
    await refuse(page, "createSession", unanswered("REQUEST_DISCONNECTED"));
    await newSession(page);
    await banner(page).getByText("请求失败：与后台服务的连接中断").waitFor();
    await ledger(page, { outcome: "succeeded" });
    const before = (await sent(page, "snapshot")).length;
    await query(page).click();
    await banner(page).getByText("操作已经完成，不需要重试。").waitFor();
    await expect
      .poll(async () => (await sent(page, "snapshot")).length)
      .toBeGreaterThan(before);
    expect(await query(page).count()).toBe(0);
    await page.context().close();
  }, 40_000);

  it("explains an operation that broke off", async () => {
    const page = await open();
    const advice = "可能已经完成了一部分。请先检查结果，再决定是否重试。";
    await refuse(
      page,
      "createSession",
      answered("database or disk is full", "unknown"),
      unanswered("REQUEST_DISCONNECTED"),
    );
    await newSession(page);
    await banner(page)
      .getByText("请求失败：database or disk is full")
      .waitFor();
    expect(await banner(page).textContent()).toContain(
      `操作中途出错，${advice}`,
    );
    expect(await query(page).count()).toBe(0);

    await newSession(page);
    await banner(page).getByText("与后台服务的连接中断").waitFor();
    await ledger(page, { outcome: "unknown", error: "disk is full" });
    await query(page).click();
    await banner(page)
      .getByText(`操作中途出错（disk is full），${advice}`)
      .waitFor();
    await page.context().close();
  }, 40_000);

  it("stays until it is dismissed or something else has worked", async () => {
    const page = await open();
    await refuse(
      page,
      "createSession",
      answered("Invalid parameter: title", "not_started"),
      answered("Invalid parameter: title", "not_started"),
    );
    await newSession(page);
    const reason = banner(page).getByText("请求失败：Invalid parameter: title");
    await reason.waitFor();
    await refreshInBackground(page);
    expect(await reason.isVisible()).toBe(true);

    // A lost connection is told separately and does not replace the reason.
    const connection = page.locator(".main-area > [role=status]");
    await page.evaluate(() =>
      (window as unknown as { library: LibraryFixture }).library.set({
        failing: ["snapshot"],
      }),
    );
    await refreshInBackground(page);
    await connection.getByText("运行时连接不可用").waitFor();
    expect(await reason.isVisible()).toBe(true);
    await page.evaluate(() =>
      (window as unknown as { library: LibraryFixture }).library.set({
        failing: [],
      }),
    );
    await refreshInBackground(page);
    expect(await connection.count()).toBe(0);
    expect(await reason.isVisible()).toBe(true);

    await banner(page).getByRole("button", { name: "关闭提示" }).click();
    expect(await banner(page).count()).toBe(0);

    await newSession(page);
    await reason.waitFor();
    await newSession(page);
    await reason.waitFor({ state: "detached" });
    await page.context().close();
  }, 40_000);

  it("shows what the app itself has to say", async () => {
    const page = await open();
    await page.evaluate(() =>
      (window as unknown as { library: LibraryFixture }).library.emit(
        "oauth.auth_url",
        { url: "https://example.test/login" },
      ),
    );
    await banner(page).getByText("已打开系统浏览器，等待授权").waitFor();
    expect(await banner(page).textContent()).not.toContain("请求失败");
    await page.context().close();
  }, 40_000);
});
