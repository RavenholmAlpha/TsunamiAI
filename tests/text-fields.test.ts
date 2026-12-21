import type { AddressInfo } from "node:net";
import {
  type Browser,
  type CDPSession,
  chromium,
  type Locator,
  type Page,
} from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  installMaturityFixture,
  maturitySnapshot,
} from "./maturity-workspace.fixture";

let server: ViteDevServer;
let browser: Browser;
let url = "";
beforeAll(async () => {
  server = await createServer({
    logLevel: "error",
    server: { host: "127.0.0.1", port: 5343, strictPort: false },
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

async function open() {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  page.setDefaultTimeout(5000);
  page.setDefaultNavigationTimeout(20000);
  await page.addInitScript(installMaturityFixture, maturitySnapshot);
  await page.addInitScript(() => {
    const api = (window as any).tsunami;
    const answer = api.request;
    const methods: string[] = [];
    Object.assign(window, { requestedMethods: methods });
    const answers: Record<string, unknown> = {
      gitStatus: "## main...origin/main\n M notes.tex\n",
      gitBranches: { branches: [{ name: "main", current: true }] },
      sciRoute: { candidates: [] },
      sciDocuments: { documents: [] },
      sciRadarList: { entries: [] },
      sciCards: { cards: [] },
      sciProfiles: { profiles: [] },
      sciExternalRoots: { roots: [] },
      sciJobStatus: { jobs: [] },
      sciDoctor: { status: "ok", sidecarReady: true },
    };
    api.request = async (method: string, params: unknown) => {
      methods.push(method);
      return answers[method] ?? answer(method, params);
    };
  });
  await page.goto(url);
  await page.getByRole("button", { name: "允许一次", exact: true }).waitFor();
  return page;
}

const requested = (page: Page, method: string) =>
  page.evaluate(
    (name) =>
      (
        window as unknown as { requestedMethods: string[] }
      ).requestedMethods.filter((item) => item === name).length,
    method,
  );

/** What Chromium reports while a Chinese input method is choosing a word. */
async function compose(page: Page): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", {
    text: "zhong wen",
    selectionStart: 9,
    selectionEnd: 9,
  });
  for (const key of ["ArrowDown", "Enter", "Escape"])
    await cdp.send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key,
      code: key,
      windowsVirtualKeyCode: 229,
    });
  return cdp;
}

async function composeIn(field: Locator) {
  await field.focus();
  const cdp = await compose(field.page());
  await field.page().waitForTimeout(150);
  expect(await field.count(), "the field stays open").toBe(1);
  await cdp.send("Input.insertText", { text: "中文" });
  expect(await field.inputValue()).toMatch(/中文$/);
}

it("takes typing in the branch menu every time it opens", async () => {
  const page = await open();
  try {
    await page.getByTitle("源代码管理", { exact: true }).click();
    for (const opening of ["first", "second"]) {
      await page.locator(".sc-branch-btn").click();
      const filter = page.getByPlaceholder("搜索分支…");
      await filter.waitFor();
      await page.waitForTimeout(150);
      await page.keyboard.type("ma");
      expect(await filter.inputValue(), opening).toBe("ma");
      await filter.fill("");
      await page.keyboard.press("Escape");
      await expect.poll(() => filter.count()).toBe(0);
    }
  } finally {
    await page.close();
  }
}, 30000);

describe("typing Chinese with an input method", { timeout: 30000 }, () => {
  it("does not search the literature or close the dock before the word is chosen", async () => {
    const page = await open();
    try {
      await page
        .getByRole("button", { name: "文献与路由", exact: true })
        .click();
      const query = page.getByPlaceholder("具体问题查询", { exact: false });
      await query.waitFor();
      await composeIn(query);
      expect(await requested(page, "sciRoute")).toBe(0);
      await page.keyboard.press("Enter");
      await expect.poll(() => requested(page, "sciRoute")).toBe(1);
    } finally {
      await page.close();
    }
  });

  it("does not send the message or close the dock from the composer", async () => {
    const page = await open();
    try {
      await page
        .getByRole("button", { name: "文献与路由", exact: true })
        .click();
      const panel = page.locator(".right-dock.open .right-dock-panel");
      await panel.waitFor();
      await composeIn(page.locator(".composer textarea").first());
      expect(await requested(page, "sendMessage")).toBe(0);
      expect(await panel.count()).toBe(1);
    } finally {
      await page.close();
    }
  });

  it("does not create a branch or close its menu", async () => {
    const page = await open();
    try {
      await page.getByTitle("源代码管理", { exact: true }).click();
      await page.locator(".sc-branch-btn").click();
      await page.getByRole("button", { name: "创建并切换新分支…" }).click();
      const name = page.locator(".sc-branch-create-input");
      await name.waitFor();
      await composeIn(name);
      expect(await requested(page, "gitCreateBranch")).toBe(0);
      await page.keyboard.press("Enter");
      await expect.poll(() => requested(page, "gitCreateBranch")).toBe(1);
    } finally {
      await page.close();
    }
  });

  it("does not stash changes or close the stash form", async () => {
    const page = await open();
    try {
      await page.getByTitle("源代码管理", { exact: true }).click();
      await page.getByTitle("新建储藏", { exact: true }).click();
      const note = page.getByPlaceholder("储藏备注（可选）…");
      await note.waitFor();
      await composeIn(note);
      expect(await requested(page, "gitStashPush")).toBe(0);
      await page.keyboard.press("Enter");
      await expect.poll(() => requested(page, "gitStashPush")).toBe(1);
    } finally {
      await page.close();
    }
  });

  it("does not close a dialog with text fields", async () => {
    const page = await open();
    try {
      await page.getByTitle("自动化", { exact: true }).click();
      await page.getByRole("button", { name: "编辑", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      await composeIn(
        dialog.locator("input[type=text],input:not([type])").first(),
      );
      await page.keyboard.press("Escape");
      await expect.poll(() => dialog.count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("does not pick a command or close the command palette", async () => {
    const page = await open();
    try {
      await page.locator(".titlebar-command-trigger").click();
      const search = page.getByRole("dialog").getByRole("combobox");
      await search.waitFor();
      await composeIn(search);
    } finally {
      await page.close();
    }
  });
});
