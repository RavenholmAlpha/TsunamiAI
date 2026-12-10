import { build } from "esbuild";
import { type Browser, chromium, type Page } from "playwright";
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
let fixtureScript: string;

beforeAll(async () => {
  const result = await build({
    entryPoints: ["tests/goal-schedule-dialogs.fixture.tsx"],
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"test"' },
  });
  fixtureScript = result.outputFiles[0]!.text;
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser?.close();
});
beforeEach(async () => {
  page = await browser.newPage();
  page.setDefaultTimeout(2_000);
  // Native dialogs are dismissed so the regression fails rather than hanging.
  page.on("dialog", (dialog) => void dialog.dismiss());
  await page.setContent('<main id="root"></main>');
  await page.addScriptTag({ content: fixtureScript });
});
afterEach(async () => {
  await page?.close();
});

async function mount(panel: "goal" | "schedule") {
  await page.evaluate((value) => window.panelFixture.mount(value), panel);
  await page
    .getByRole("heading", {
      name: panel === "goal" ? "Persistent goals" : "Automations",
    })
    .waitFor();
}
async function requests() {
  return page.evaluate(() => window.panelFixture.requests);
}

describe("Goal panel form dialogs", () => {
  it.each([
    ["Add evidence", "Evidence", "goalEvidence", "evidence"],
    ["Attach run", "Run ID", "attachGoalRun", "runId"],
  ])(
    "validates, submits and closes %s without a native prompt",
    async (action, label, method, field) => {
      await mount("goal");
      const opener = page.getByRole("button", { name: action, exact: true });
      await opener.focus();
      await opener.click();
      const dialog = page.getByRole("dialog", { name: action, exact: true });
      await dialog.waitFor();
      const input = dialog.getByLabel(label, { exact: true });
      expect(
        await input.evaluate((element) => document.activeElement === element),
      ).toBe(true);
      const save = dialog.getByRole("button", { name: action, exact: true });
      expect(await save.isDisabled()).toBe(true);
      await input.fill("   ");
      expect(await save.isDisabled()).toBe(true);
      expect(await requests()).toEqual([]);
      await input.fill("  new result  ");
      await input.press("Enter");
      await dialog.waitFor({ state: "detached" });
      expect(await requests()).toEqual([
        {
          method,
          params: { goalId: "goal_1", [field]: "new result" },
        },
      ]);
      expect(await page.evaluate(() => window.panelFixture.changes)).toBe(1);
      expect(
        await opener.evaluate((element) => document.activeElement === element),
      ).toBe(true);
    },
  );

  it("cancels progress edits without sending either field", async () => {
    await mount("goal");
    const opener = page.getByRole("button", {
      name: "Record progress",
      exact: true,
    });
    await opener.click();
    const dialog = page.getByRole("dialog", {
      name: "Record progress",
      exact: true,
    });
    await dialog.waitFor();
    expect(
      await dialog.getByLabel("Run ID", { exact: true }).inputValue(),
    ).toBe("run_1");
    await dialog.getByLabel("Progress", { exact: true }).fill("do not save");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    expect(await requests()).toEqual([]);
    await opener.click();
    await dialog.waitFor();
    await dialog.getByLabel("Run ID", { exact: true }).press("Escape");
    await dialog.waitFor({ state: "detached" });
    expect(await requests()).toEqual([]);
  });

  it("retains failed progress input, prevents duplicate saves and sends no run status or metrics", async () => {
    await mount("goal");
    await page
      .getByRole("button", { name: "Record progress", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Record progress",
      exact: true,
    });
    await dialog.waitFor();
    const runId = dialog.getByLabel("Run ID", { exact: true });
    const progress = dialog.getByLabel("Progress", { exact: true });
    const save = dialog.getByRole("button", {
      name: "Record progress",
      exact: true,
    });
    await runId.fill("   ");
    await progress.fill("manual review");
    expect(await save.isDisabled()).toBe(true);
    await runId.fill("  run_1  ");
    await page.evaluate(() => {
      window.panelFixture.pending = true;
      window.panelFixture.error = "Save failed";
    });
    await save.click();
    expect(await save.isDisabled()).toBe(true);
    expect(
      await dialog
        .getByRole("button", { name: "Cancel", exact: true })
        .isDisabled(),
    ).toBe(true);
    expect(
      await page.evaluate(() =>
        Boolean(document.activeElement?.closest('[role="dialog"]')),
      ),
    ).toBe(true);
    await page.keyboard.press("Escape");
    expect(await dialog.count()).toBe(1);
    await dialog.locator("form").evaluate((form) => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(await requests()).toHaveLength(1);
    await page.evaluate(() => window.panelFixture.resolve?.());
    await dialog.getByRole("alert").waitFor();
    expect(await dialog.getByRole("alert").textContent()).toContain(
      "Save failed",
    );
    expect(await runId.inputValue()).toBe("  run_1  ");
    expect(await progress.inputValue()).toBe("manual review");
    expect(await save.isEnabled()).toBe(true);
    await page.evaluate(() => {
      window.panelFixture.pending = false;
      window.panelFixture.error = undefined;
    });
    await save.click();
    await dialog.waitFor({ state: "detached" });
    expect(await requests()).toEqual([
      {
        method: "recordGoalRunProgress",
        params: { goalId: "goal_1", runId: "run_1", progress: "manual review" },
      },
      {
        method: "recordGoalRunProgress",
        params: { goalId: "goal_1", runId: "run_1", progress: "manual review" },
      },
    ]);
  });
});

describe("Schedule panel edit dialog", () => {
  it("prefills both fields and cancels without an update", async () => {
    await mount("schedule");
    const opener = page.getByRole("button", {
      name: "Edit schedule",
      exact: true,
    });
    await opener.click();
    const dialog = page.getByRole("dialog", {
      name: "Edit schedule",
      exact: true,
    });
    await dialog.waitFor();
    expect(
      await dialog.getByLabel("Schedule name", { exact: true }).inputValue(),
    ).toBe("Daily review");
    expect(
      await dialog.getByLabel("Template", { exact: true }).inputValue(),
    ).toBe("Review the changes");
    await dialog.getByLabel("Template", { exact: true }).fill("do not save");
    await dialog.getByLabel("Template", { exact: true }).press("Escape");
    await dialog.waitFor({ state: "detached" });
    expect(await requests()).toEqual([]);
  });

  it("validates, keeps failed edits, and closes only after saving and refreshing", async () => {
    await mount("schedule");
    await page
      .getByRole("button", { name: "Edit schedule", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Edit schedule",
      exact: true,
    });
    await dialog.waitFor();
    const name = dialog.getByLabel("Schedule name", { exact: true });
    const template = dialog.getByLabel("Template", { exact: true });
    const save = dialog.getByRole("button", {
      name: "Edit schedule",
      exact: true,
    });
    await name.fill(" ");
    expect(await save.isDisabled()).toBe(true);
    await name.fill("  Weekly review  ");
    await template.fill("   ");
    expect(await save.isDisabled()).toBe(true);
    await template.fill("  Review tests  ");
    await page.evaluate(() => {
      window.panelFixture.error = "Update failed";
    });
    await save.click();
    await dialog.getByRole("alert").waitFor();
    expect(await name.inputValue()).toBe("  Weekly review  ");
    expect(await template.inputValue()).toBe("  Review tests  ");
    await page.evaluate(() => {
      window.panelFixture.error = undefined;
      window.panelFixture.pending = true;
      window.panelFixture.refreshPending = true;
    });
    await save.click();
    expect(await save.isDisabled()).toBe(true);
    expect(
      await page.evaluate(() =>
        Boolean(document.activeElement?.closest('[role="dialog"]')),
      ),
    ).toBe(true);
    await page.keyboard.press("Escape");
    expect(await dialog.count()).toBe(1);
    await page.evaluate(() => window.panelFixture.resolve?.());
    await page.waitForFunction(() =>
      Boolean(window.panelFixture.resolveRefresh),
    );
    expect(await dialog.count()).toBe(1);
    expect(await save.isDisabled()).toBe(true);
    await page.evaluate(() => window.panelFixture.resolveRefresh?.());
    await dialog.waitFor({ state: "detached" });
    expect(await requests()).toEqual([
      {
        method: "updateSchedule",
        params: {
          scheduleId: "schedule_1",
          name: "Weekly review",
          template: "Review tests",
          intervalMs: 60_000,
          permissionMode: "ask",
          executionMode: "trusted_local",
          // The fixture schedule is enabled; editing must not stop it.
          enabled: true,
          limits: { steps: 20, tokens: 100000, timeMs: 900000, concurrency: 2 },
        },
      },
      {
        method: "updateSchedule",
        params: {
          scheduleId: "schedule_1",
          name: "Weekly review",
          template: "Review tests",
          intervalMs: 60_000,
          permissionMode: "ask",
          executionMode: "trusted_local",
          enabled: true,
          limits: { steps: 20, tokens: 100000, timeMs: 900000, concurrency: 2 },
        },
      },
    ]);
    expect(await page.evaluate(() => window.panelFixture.changes)).toBe(1);
  });
});
