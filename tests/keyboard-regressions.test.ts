import { build } from "esbuild";
import { type Browser, chromium, type Locator, type Page } from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

let browser: Browser;
let page: Page;
let fixture: string;

beforeAll(async () => {
  const bundle = await build({
    entryPoints: ["tests/keyboard-regressions.fixture.tsx"],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  fixture = bundle.outputFiles[0]!.text;
  // This browser is owned by the test, never attached to a running UI session.
  browser = await chromium.launch({
    executablePath: chromium.executablePath(),
    headless: true,
  });
}, 30_000);

beforeEach(async () => {
  page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.evaluate(() => {
    const probe = { escape: 0, shortcut: 0 };
    Object.assign(window, { keyboardProbe: probe });
    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape") probe.escape += 1;
      if (event.ctrlKey && event.key === "k") probe.shortcut += 1;
    });
  });
  await page.addScriptTag({ content: fixture });
  await page
    .getByRole("button", { name: "Open confirm", exact: true })
    .waitFor();
});

afterEach(async () => {
  await page?.context().close();
});

afterAll(async () => {
  await browser?.close();
});

async function focusName() {
  return page.evaluate(() => document.activeElement?.textContent?.trim());
}

async function waitForFocus(locator: Locator) {
  await expect
    .poll(
      () => locator.evaluate((element) => element === document.activeElement),
      { timeout: 1_000 },
    )
    .toBe(true);
}

async function expectDialogCount(count: number) {
  await expect
    .poll(() => page.getByRole("dialog").count(), { timeout: 1_000 })
    .toBe(count);
}

async function probeCounts() {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          keyboardProbe: { escape: number; shortcut: number };
        }
      ).keyboardProbe,
  );
}

describe("confirm dialog keyboard regressions", () => {
  it("cancels once on Escape without closing a background panel and restores the opener", async () => {
    await page
      .getByRole("button", { name: "Open confirm", exact: true })
      .click();
    expect(await focusName()).toBe("Cancel");

    await page.keyboard.press("Escape");

    await expectDialogCount(0);
    expect(await page.getByTestId("cancelled").textContent()).toBe("1");
    expect(await page.getByTestId("confirmed").textContent()).toBe("0");
    expect(await focusName()).toBe("Open confirm");
    expect((await probeCounts()).escape).toBe(0);
  });

  it("wraps Tab and Shift+Tab between the cancel and confirm buttons", async () => {
    await page
      .getByRole("button", { name: "Open confirm", exact: true })
      .click();
    await page.keyboard.press("Shift+Tab");
    expect(await focusName()).toBe("Confirm");
    await page.keyboard.press("Tab");
    expect(await focusName()).toBe("Cancel");
    await page.keyboard.press("Tab");
    expect(await focusName()).toBe("Confirm");
    await page.keyboard.press("Shift+Tab");
    expect(await focusName()).toBe("Cancel");
  });

  it("blocks background focus and activation while open, then releases it", async () => {
    await page
      .getByRole("button", { name: "Open confirm", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Background action", includeHidden: true })
      .evaluate((button) => button.focus());
    expect(await focusName()).toBe("Cancel");
    await page.keyboard.press("Enter");
    expect(await page.getByTestId("background-actions").textContent()).toBe(
      "0",
    );
    expect(await page.getByRole("dialog").count()).toBe(0);
    await page.getByRole("button", { name: "Background action" }).focus();
    await page.keyboard.press("Enter");
    expect(await page.getByTestId("background-actions").textContent()).toBe(
      "1",
    );
  });

  it("installs keyboard behavior after an initially closed render and every reopen", async () => {
    for (let count = 1; count <= 2; count += 1) {
      await page
        .getByRole("button", { name: "Open confirm", exact: true })
        .click();
      await page.keyboard.press("Escape");
      await expectDialogCount(0);
      expect(await page.getByTestId("cancelled").textContent()).toBe(
        String(count),
      );
      expect(await focusName()).toBe("Open confirm");
    }
  });

  it("restores the opener after confirming by keyboard", async () => {
    await page
      .getByRole("button", { name: "Open confirm", exact: true })
      .click();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    expect(await page.getByTestId("confirmed").textContent()).toBe("1");
    expect(await focusName()).toBe("Open confirm");
  });
});

describe("command palette keyboard regressions", () => {
  it("keeps both Tab directions in the combobox and prevents background focus", async () => {
    await page
      .getByRole("button", { name: "Open palette", exact: true })
      .click();
    const input = page.getByRole("combobox");
    await waitForFocus(input);
    await page.keyboard.press("Tab");
    expect(
      await input.evaluate((element) => element === document.activeElement),
    ).toBe(true);
    await page.keyboard.press("Shift+Tab");
    expect(
      await input.evaluate((element) => element === document.activeElement),
    ).toBe(true);
    await page
      .getByRole("button", { name: "Background action", includeHidden: true })
      .evaluate((button) => button.focus());
    expect(
      await input.evaluate((element) => element === document.activeElement),
    ).toBe(true);
  });

  it("consumes Escape once and restores focus on close and reopen", async () => {
    for (let count = 0; count < 2; count += 1) {
      await page
        .getByRole("button", { name: "Open palette", exact: true })
        .click();
      await waitForFocus(page.getByRole("combobox"));
      await page.keyboard.press("Escape");
      await expectDialogCount(0);
      expect(await focusName()).toBe("Open palette");
    }
    expect((await probeCounts()).escape).toBe(0);
  });

  it("preserves wrapped arrow selection, Enter picking and global shortcuts", async () => {
    await page
      .getByRole("button", { name: "Open palette", exact: true })
      .click();
    const input = page.getByRole("combobox");
    await waitForFocus(input);
    await page.keyboard.press("ArrowUp");
    expect(await input.getAttribute("aria-activedescendant")).toBe(
      "palette-session:host",
    );
    await page.keyboard.press("ArrowDown");
    expect(await input.getAttribute("aria-activedescendant")).toBe(
      "palette-new-session",
    );
    await page.keyboard.press("ArrowUp");
    expect(await input.getAttribute("aria-activedescendant")).toBe(
      "palette-session:host",
    );
    await page.keyboard.press("Control+k");
    expect((await probeCounts()).shortcut).toBe(1);
    await page.keyboard.press("Enter");
    expect(await page.getByTestId("picked").textContent()).toBe("session:host");
    expect(await focusName()).toBe("Open palette");
  });

  it("does not pick on an IME composing Enter and resets the query on reopen", async () => {
    await page
      .getByRole("button", { name: "Open palette", exact: true })
      .click();
    const input = page.getByRole("combobox");
    await input.fill("host");
    await input.dispatchEvent("keydown", {
      key: "Enter",
      code: "Enter",
      isComposing: true,
    });
    expect(await page.getByTestId("picked").textContent()).toBe("");
    expect(await page.getByRole("dialog").count()).toBe(1);
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: "Open palette", exact: true })
      .click();
    expect(await input.inputValue()).toBe("");
    expect(await input.getAttribute("aria-activedescendant")).toBe(
      "palette-new-session",
    );
  });
});

describe("model picker keyboard regressions", () => {
  it.each([
    { isComposing: true, keyCode: 13 },
    { isComposing: false, keyCode: 229 },
  ])("does not select an IME Enter with %j", async (nativeEvent) => {
    await page
      .getByRole("button", { name: "Select model", exact: true })
      .click();
    const input = page.getByRole("combobox");
    await page.keyboard.press("ArrowDown");
    await input.dispatchEvent("keydown", {
      key: "Enter",
      code: "Enter",
      ...nativeEvent,
    });
    expect(await page.getByTestId("model").textContent()).toBe("first");
    expect(await input.count()).toBe(1);
    await page.keyboard.press("Enter");
    expect(await page.getByTestId("model").textContent()).toBe("second");
    expect(await input.count()).toBe(0);
  });

  it("ignores Enter throughout composition even when the native composing flag is absent", async () => {
    await page
      .getByRole("button", { name: "Select model", exact: true })
      .click();
    const input = page.getByRole("combobox");
    await page.keyboard.press("ArrowDown");
    await input.dispatchEvent("compositionstart", { data: "" });
    await input.dispatchEvent("keydown", { key: "Enter", isComposing: false });
    expect(await page.getByTestId("model").textContent()).toBe("first");
    expect(await input.count()).toBe(1);
    await input.dispatchEvent("compositionend", { data: "model" });
    await page.keyboard.press("Enter");
    expect(await page.getByTestId("model").textContent()).toBe("second");
  });

  it.each(["search", "trigger"] as const)(
    "consumes Escape from the %s without closing a background panel",
    async (target) => {
      const trigger = page.getByRole("button", {
        name: "Select model",
        exact: true,
      });
      await trigger.click();
      if (target === "trigger") await trigger.focus();
      await page.keyboard.press("Escape");
      expect(await page.getByRole("combobox").count()).toBe(0);
      expect((await probeCounts()).escape).toBe(0);
    },
  );

  it("consumes Escape before an enclosing modal's native handler", async () => {
    await page
      .getByRole("button", { name: "Open nested picker", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Nested model", exact: true })
      .click();
    await page.keyboard.press("Escape");
    expect(await page.getByRole("combobox").count()).toBe(0);
    expect(
      await page.getByRole("dialog", { name: "Parent dialog" }).count(),
    ).toBe(1);
    expect((await probeCounts()).escape).toBe(0);
  });
});
