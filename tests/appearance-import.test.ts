import { createServer, type Server } from "node:http";
import { build } from "esbuild";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let server: Server;
let browser: Browser;
let origin: string;

beforeAll(async () => {
  const bundle = await build({
    entryPoints: ["tests/appearance-import.fixture.tsx"],
    bundle: true,
    write: false,
    format: "esm",
    outfile: "appearance-browser.js",
    jsx: "automatic",
    logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const javascript = bundle.outputFiles.find((file) =>
    file.path.endsWith(".js"),
  )!.text;
  const css = bundle.outputFiles.find((file) =>
    file.path.endsWith(".css"),
  )!.text;
  server = createServer((request, response) => {
    const path = request.url?.split("?")[0];
    response.setHeader(
      "Content-Type",
      path === "/test.js"
        ? "text/javascript"
        : path === "/test.css"
          ? "text/css"
          : "text/html",
    );
    response.end(
      path === "/test.js"
        ? javascript
        : path === "/test.css"
          ? css
          : '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/test.css"></head><body><div id="root"></div><script type="module" src="/test.js"></script></body></html>',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing test server port");
  origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ headless: true });
}, 30_000);

afterAll(async () => {
  await browser?.close();
  if (server)
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
});

async function openImport(page: Page, query = "?language=en-US") {
  page.setDefaultTimeout(2_000);
  await page.goto(`${origin}/${query}`);
  await page
    .getByRole("button", {
      name: query.includes("en-US") ? "Import" : "\u5bfc\u5165",
      exact: true,
    })
    .click();
  await page.getByRole("dialog").waitFor({ timeout: 2_000 });
  return page.getByRole("textbox", { name: "JSON", exact: true });
}

async function result(page: Page) {
  return JSON.parse(await page.locator("#appearance-result").innerText());
}

describe("appearance JSON import dialog", () => {
  it("keeps invalid JSON editable and closes only after a valid config is saved", async () => {
    const page = await browser.newPage();
    try {
      const input = await openImport(page);
      expect(
        await input.evaluate((element) => element === document.activeElement),
      ).toBe(true);
      await input.fill("{");
      await page
        .getByRole("button", { name: "Import theme", exact: true })
        .click();
      await page.getByRole("alert").waitFor();
      expect(await input.inputValue()).toBe("{");
      expect((await result(page)).writes).toBe(0);

      await input.fill('{"theme":"auto","config":{"density":"compact"}}');
      await page
        .getByRole("button", { name: "Import theme", exact: true })
        .click();
      expect(await page.getByRole("alert").innerText()).toContain("theme");
      expect((await result(page)).theme).toBe("dark");

      await input.fill('{"theme":"light","config":{"density":"broken"}}');
      await page
        .getByRole("button", { name: "Import theme", exact: true })
        .click();
      expect(await page.getByRole("alert").innerText()).toContain("density");
      expect((await result(page)).writes).toBe(0);

      await input.fill(
        '{"theme":"light","config":{"density":"compact","bgLight":"#123456"}}',
      );
      await page
        .getByRole("button", { name: "Import theme", exact: true })
        .click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      expect(await result(page)).toMatchObject({
        writes: 1,
        theme: "light",
        config: { density: "compact", bgLight: "#123456" },
      });
      expect(
        await page
          .getByRole("button", { name: "Import", exact: true })
          .evaluate((element) => element === document.activeElement),
      ).toBe(true);
    } finally {
      await page.close();
    }
  }, 20_000);

  it("shows a save error without closing the dialog or switching theme", async () => {
    const page = await browser.newPage();
    try {
      const input = await openImport(page, "?language=en-US&saveFailure=1");
      await input.fill('{"theme":"light","config":{"density":"compact"}}');
      await page
        .getByRole("button", { name: "Import theme", exact: true })
        .click();
      await page.getByRole("alert").waitFor();
      expect(await page.getByRole("alert").innerText()).toContain(
        "Storage unavailable",
      );
      expect(await page.getByRole("dialog").count()).toBe(1);
      expect((await result(page)).theme).toBe("dark");
      expect((await result(page)).writes).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("traps keyboard focus and cancels with Escape without importing", async () => {
    const page = await browser.newPage();
    try {
      await openImport(page);
      const submit = page.getByRole("button", {
        name: "Import theme",
        exact: true,
      });
      const input = page.getByRole("textbox", { name: "JSON", exact: true });
      await input.fill('{"density":"compact"}');
      await submit.focus();
      await page.keyboard.press("Tab");
      expect(
        await page
          .getByRole("button", { name: "Close", exact: true })
          .evaluate((element) => element === document.activeElement),
      ).toBe(true);
      await page.keyboard.press("Shift+Tab");
      expect(
        await submit.evaluate((element) => element === document.activeElement),
      ).toBe(true);
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      expect((await result(page)).writes).toBe(0);
    } finally {
      await page.close();
    }
  });

  it.each([false, true])(
    "waits for asynchronous saves before closing (failure: %s)",
    async (saveFailure) => {
      const page = await browser.newPage();
      try {
        const input = await openImport(
          page,
          `?language=en-US&asyncSave=1${saveFailure ? "&saveFailure=1" : ""}`,
        );
        await input.fill('{"theme":"light","config":{"density":"compact"}}');
        await page
          .getByRole("button", { name: "Import theme", exact: true })
          .click();
        expect(await page.getByRole("dialog").getAttribute("aria-busy")).toBe(
          "true",
        );
        expect(
          await page
            .getByRole("button", { name: "Cancel", exact: true })
            .isDisabled(),
        ).toBe(true);
        expect((await result(page)).writes).toBe(0);
        await page.keyboard.press("Escape");
        expect(await page.getByRole("dialog").count()).toBe(1);
        await page.evaluate(() =>
          window.dispatchEvent(new Event("appearance-finish-import")),
        );
        if (saveFailure) {
          await page.getByRole("alert").waitFor();
          expect(await input.inputValue()).toContain("compact");
          expect(await input.isEditable()).toBe(true);
          expect(await result(page)).toMatchObject({
            writes: 0,
            theme: "dark",
          });
        } else {
          await page.getByRole("dialog").waitFor({ state: "detached" });
          expect(await result(page)).toMatchObject({
            writes: 1,
            theme: "light",
          });
        }
      } finally {
        await page.close();
      }
    },
  );

  it("recovers a corrupt saved theme before rendering or applying it", async () => {
    const page = await browser.newPage();
    try {
      page.setDefaultTimeout(2_000);
      await page.addInitScript(() => {
        localStorage.setItem(
          "tsunami_saved_themes",
          JSON.stringify({
            Broken: {
              density: "unknown",
              cornerRadius: [],
              uiLineHeight: [],
              codeFontSize: "huge",
              bgDark: "#123456",
            },
          }),
        );
      });
      await page.goto(`${origin}/`);
      await page
        .getByText("\u5df2\u4fdd\u5b58\u4e3b\u9898", { exact: true })
        .click();
      await page.getByRole("button", { name: "Broken", exact: true }).click();
      expect(await result(page)).toMatchObject({
        writes: 1,
        config: {
          density: "comfortable",
          cornerRadius: "medium",
          uiLineHeight: 1.45,
          codeFontSize: 13,
          bgDark: "#123456",
        },
      });
      expect(
        await page.evaluate(() =>
          document.documentElement.style.getPropertyValue("--space-3"),
        ),
      ).toBe("12px");
    } finally {
      await page.close();
    }
  });

  it("uses Chinese labels by default and allows a bare config import", async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    try {
      const input = await openImport(page, "");
      expect(await page.getByRole("dialog").getAttribute("aria-modal")).toBe(
        "true",
      );
      await input.fill('{"density":"spacious"}');
      await page
        .getByRole("button", { name: "\u5bfc\u5165\u4e3b\u9898", exact: true })
        .click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      expect(await result(page)).toMatchObject({
        writes: 1,
        theme: "dark",
        config: { density: "spacious" },
      });
    } finally {
      await page.close();
    }
  });
});
