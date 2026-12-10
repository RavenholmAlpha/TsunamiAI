import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "esbuild";
import { type Browser, chromium, type Locator, type Page } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { Select } from "../src/renderer/ui/index.js";

const styles = readFileSync(
  resolve(process.cwd(), "src/renderer/styles.css"),
  "utf8",
);
let browser: Browser;
let page: Page;
let fixture: string;

beforeAll(async () => {
  const bundle = await build({
    entryPoints: ["tests/select.fixture.tsx"],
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
  await page.addStyleTag({ content: styles });
  await page.addScriptTag({ content: fixture });
  await page.getByRole("button", { name: "Before", exact: true }).waitFor();
});

afterEach(async () => {
  await page?.context().close();
});

afterAll(async () => {
  await browser?.close();
});

const trigger = (name: string): Locator =>
  page.getByRole("combobox", { name, exact: true });
const listboxCount = () => page.getByRole("listbox").count();
const text = (testId: string) => page.getByTestId(testId).textContent();

async function expectListbox(open: boolean) {
  await expect.poll(listboxCount, { timeout: 1_000 }).toBe(open ? 1 : 0);
}

async function highlightedText() {
  const id = await page
    .getByRole("combobox", { expanded: true })
    .getAttribute("aria-activedescendant");
  return page.locator(`[id="${id}"]`).textContent();
}

describe("themed Select", () => {
  it("renders a combobox trigger with a hidden form value and no native select", () => {
    const html = renderToStaticMarkup(
      <Select aria-label="Mode" name="mode" value="b" onChange={() => {}}>
        <option value="a">Alpha</option>
        <option value="b">Beta</option>
      </Select>,
    );
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Beta");
    expect(html).not.toContain("Alpha");
    expect(html).toContain('type="hidden"');
    expect(html).toContain('name="mode"');
    expect(html).toContain('value="b"');
    expect(html).not.toContain("<select");
    expect(html).not.toContain('role="listbox"');
  });

  it("opens on click, marks the current value, and commits a clicked option once", async () => {
    await trigger("Mode").click();
    await expectListbox(true);
    expect(await page.getByRole("option").allTextContents()).toEqual([
      "Plan",
      "Execute",
      "Locked",
      "Goal",
    ]);
    expect(
      await page
        .getByRole("option", { name: "Execute" })
        .getAttribute("aria-selected"),
    ).toBe("true");

    await page.getByRole("option", { name: "Goal" }).click();

    await expectListbox(false);
    expect(await text("mode")).toBe("goal");
    expect(await text("changes")).toBe("1");
    expect(
      await page.evaluate(() =>
        document.activeElement?.getAttribute("aria-label"),
      ),
    ).toBe("Mode");
  });

  it("does not report a change when the current option is chosen again", async () => {
    await trigger("Mode").click();
    await page.getByRole("option", { name: "Execute" }).click();
    await expectListbox(false);
    expect(await text("changes")).toBe("0");
  });

  it("moves with arrow keys, skips disabled options, and commits with Enter", async () => {
    await trigger("Mode").focus();
    await page.keyboard.press("ArrowDown");
    await expectListbox(true);
    expect(await highlightedText()).toBe("Execute");

    await page.keyboard.press("ArrowDown");
    expect(await highlightedText()).toBe("Goal");
    await page.keyboard.press("ArrowDown");
    expect(await highlightedText()).toBe("Plan");

    await page.keyboard.press("End");
    expect(await highlightedText()).toBe("Goal");
    await page.keyboard.press("Enter");

    await expectListbox(false);
    expect(await text("mode")).toBe("goal");
    expect(await text("changes")).toBe("1");
  });

  it("closes on Escape without changing the value and keeps focus on the trigger", async () => {
    await trigger("Mode").focus();
    await page.keyboard.press("Enter");
    await expectListbox(true);
    await page.keyboard.press("ArrowUp");
    expect(await highlightedText()).toBe("Plan");

    await page.keyboard.press("Escape");

    await expectListbox(false);
    expect(await text("mode")).toBe("execute");
    expect(await text("changes")).toBe("0");
    expect(
      await page.evaluate(() =>
        document.activeElement?.getAttribute("aria-label"),
      ),
    ).toBe("Mode");
  });

  it("jumps to the next enabled match when typing while closed", async () => {
    await trigger("Mode").focus();
    await page.keyboard.press("g");
    await expectListbox(true);
    expect(await highlightedText()).toBe("Goal");
    await page.keyboard.press("Enter");
    expect(await text("mode")).toBe("goal");
  });

  it("closes when the pointer goes down outside the list", async () => {
    await trigger("Mode").click();
    await expectListbox(true);
    await page.getByRole("button", { name: "Before", exact: true }).click();
    await expectListbox(false);
    expect(await text("changes")).toBe("0");
  });

  it("stays closed when disabled", async () => {
    expect(await trigger("Off").isDisabled()).toBe(true);
    await trigger("Off").click({ force: true });
    await expectListbox(false);
  });

  it("closes only the list on the first Escape inside a modal dialog", async () => {
    await page
      .getByRole("button", { name: "Open dialog", exact: true })
      .click();
    await expect
      .poll(() => page.getByRole("dialog").count(), { timeout: 1_000 })
      .toBe(1);
    expect(
      await page.evaluate(() =>
        document.activeElement?.getAttribute("aria-label"),
      ),
    ).toBe("Result");

    await page.keyboard.press("Enter");
    await expectListbox(true);
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expectListbox(false);
    expect(await text("dialog-value")).toBe("not_run");

    await page.keyboard.press("Enter");
    await expectListbox(true);
    await page.keyboard.press("Escape");
    await expectListbox(false);
    expect(await page.getByRole("dialog").count()).toBe(1);

    await page.keyboard.press("Escape");
    await expect
      .poll(() => page.getByRole("dialog").count(), { timeout: 1_000 })
      .toBe(0);
  });

  it("lets the pointer pick an option from the body-level list while a modal dialog is open", async () => {
    await page
      .getByRole("button", { name: "Open dialog", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("combobox", { name: "Result", exact: true }).click();
    await expectListbox(true);

    await page.getByRole("option", { name: "Fail", exact: true }).click();

    await expectListbox(false);
    expect(await text("dialog-value")).toBe("fail");
    expect(await page.getByRole("dialog").count()).toBe(1);
  });

  it("opens upward and stays inside the viewport near the bottom edge", async () => {
    await trigger("Bottom").click();
    await expectListbox(true);
    const box = await page.evaluate(() => {
      const list = document.querySelector('[role="listbox"]')!;
      const button = document.querySelector('[aria-label="Bottom"]')!;
      const a = list.getBoundingClientRect();
      const b = button.getBoundingClientRect();
      return {
        listTop: a.top,
        listBottom: a.bottom,
        buttonTop: b.top,
        height: window.innerHeight,
      };
    });
    expect(box.listBottom).toBeLessThanOrEqual(box.buttonTop);
    expect(box.listTop).toBeGreaterThanOrEqual(0);
    expect(box.listBottom).toBeLessThanOrEqual(box.height);
  });
});
