import type { AddressInfo } from "node:net";
import { type Browser, chromium, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  readMessageSubmissions,
  SUBMISSION_LOCK_PREFIX,
} from "../src/renderer/messageSubmissions.js";
import type { AppSnapshot } from "../src/shared/contracts.js";
import {
  prepareRound3Evidence,
  round3EvidencePath,
} from "./repair-round3-evidence";

let server: ViteDevServer;
let browser: Browser;
let baseUrl: string;

async function capture(page: Page, name: string) {
  await page.screenshot({ path: round3EvidencePath(name), fullPage: true });
}

const fixture: AppSnapshot = {
  schemaVersion: 2,
  hostEpoch: "release-fixture",
  snapshotSequence: 0,
  pendingApprovals: [],
  activeRuns: [],
  host: { status: "ready", endpoint: "fixture", version: "0.1.0" },
  projects: [
    {
      id: "a",
      name: "Project A",
      rootPath: "C:\\fixture\\a",
      permissionMode: "ask",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    },
    {
      id: "b",
      name: "Project B",
      rootPath: "C:\\fixture\\b",
      permissionMode: "ask",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    },
  ],
  sessions: [
    {
      id: "sb",
      projectId: "b",
      title: "Session B",
      mode: "execute",
      contextMode: "native",
      status: "idle",
      createdAt: "2026-01-02T00:00:00Z",
      updatedAt: "2026-01-02T00:00:00Z",
    },
    {
      id: "sa",
      projectId: "a",
      title: "Session A",
      mode: "execute",
      contextMode: "native",
      status: "idle",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    },
  ],
  providers: [
    {
      id: "fixture",
      name: "Fixture",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:9/v1",
      modelId: "fixture",
      enabled: true,
      hasCredential: false,
      capabilities: {
        tools: true,
        images: true,
        reasoning: false,
        parallelTools: true,
      },
      updatedAt: "2026-01-01T00:00:00Z",
    },
  ],
  messages: [],
  runs: [],
  goals: [],
  schedules: [],
  memories: [],
  skills: [],
  mcpServers: [],
  plugins: [],
  events: [],
  settings: {
    language: "zh-CN",
    theme: "light",
    permissionMode: "ask",
    lastProjectId: "a",
  },
};

beforeAll(async () => {
  server = await createServer({
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen();
  const port = (server.httpServer?.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;
  browser = await chromium.launch({ headless: true });
  await prepareRound3Evidence();
}, 30_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

async function openFixture(
  options: {
    enqueueFailure?: boolean;
    loseAckOnce?: boolean;
    holdAck?: boolean;
  } = {},
): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await context.addInitScript(
    ({ snapshot, enqueueFailure, loseAckOnce, holdAck }) => {
      const stored = localStorage.getItem("release.fixture.settings");
      if (stored) Object.assign(snapshot.settings, JSON.parse(stored));
      snapshot.queuedMessages = JSON.parse(
        localStorage.getItem("release.fixture.queue") ?? "[]",
      );
      window.tsunami = {
        request: async (method, params = {}) => {
          if (method === "snapshot") return structuredClone(snapshot);
          if (method === "listSessionMessages")
            return {
              items: snapshot.messages.filter(
                (item) => item.sessionId === params.sessionId,
              ),
              hasMore: false,
            };
          if (method === "listInteractions") return [];
          if (method === "getPlan") return null;
          if (method === "executionCapabilities")
            return {
              backend: "none",
              isolated: { available: false, reason: "Fixture: no OS backend" },
            };
          if (method === "setSetting") {
            Object.assign(snapshot.settings, {
              [String(params.key)]: params.value,
            });
            localStorage.setItem(
              "release.fixture.settings",
              JSON.stringify(snapshot.settings),
            );
            return { ok: true };
          }
          if (method === "oauthStatus")
            return { available: true, authorized: false };
          if (method === "listPullRequests")
            return [
              {
                number: 7,
                title: "Fixture review",
                url: "https://example.test/pull/7",
                headRefName: "fixture-review",
                isDraft: false,
                reviewDecision: "REVIEW_REQUIRED",
                checks: { passed: 1, failed: 0, pending: 0 },
                checkDetails: [
                  {
                    name: "unit tests",
                    state: "passed",
                    conclusion: "SUCCESS",
                  },
                ],
              },
            ];
          if (method === "sessionContext") return undefined;
          if (method === "listProjectFiles") return ["README.md", "src/app.ts"];
          if (method === "gitStatus") return "## main...origin/main";
          if (method === "gitLog") return "";
          if (method === "enqueueMessage") {
            if (enqueueFailure)
              throw new Error(
                "Error invoking remote method 'tsunami:request': Error: Fixture Host is unavailable",
              );
            const queue = snapshot.queuedMessages ?? [];
            const existing = queue.find((message) => message.id === params.id);
            if (existing) return existing;
            const session = snapshot.sessions.find(
              (item) => item.id === params.sessionId,
            );
            if (!session || session.projectId !== params.projectId)
              throw new Error("Fixture project/session mismatch");
            const message = {
              ...params,
              projectId: session.projectId,
              status: "queued",
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            } as NonNullable<AppSnapshot["queuedMessages"]>[number];
            queue.push(message);
            snapshot.queuedMessages = queue;
            localStorage.setItem(
              "release.fixture.queue",
              JSON.stringify(queue),
            );
            if (
              loseAckOnce &&
              !localStorage.getItem("release.fixture.ackLost")
            ) {
              localStorage.setItem("release.fixture.ackLost", "1");
              throw new Error(
                "The Host accepted the message but the acknowledgement was lost",
              );
            }
            if (holdAck) return new Promise(() => undefined);
            return message;
          }
          if (method === "getQueuedMessage")
            return snapshot.queuedMessages?.find(
              (message) => message.id === params.id,
            );
          if (method === "cancelQueuedMessage") {
            snapshot.queuedMessages = (snapshot.queuedMessages ?? []).filter(
              (message) => message.id !== params.id,
            );
            localStorage.setItem(
              "release.fixture.queue",
              JSON.stringify(snapshot.queuedMessages),
            );
            return { ok: true };
          }
          throw new Error(`Unexpected fixture request: ${method}`);
        },
        onEvent: () => () => undefined,
        pickProject: async () => undefined,
        pickFile: async () => undefined,
        revealProjectFile: async () => undefined,
        openExternal: async () => undefined,
        openProjectIn: async () => undefined,
        openSessionWindow: async () => undefined,
        closeWindow: async () => undefined,
        quitUi: async () => undefined,
      };
    },
    { snapshot: fixture, ...options },
  );
  await page.goto(baseUrl, { timeout: 25_000 });
  await page.locator(".conversation-column .composer textarea").waitFor();
  return page;
}

describe("release workspace interactions", () => {
  it("restores matching project and session after opening the app", async () => {
    const page = await openFixture();
    try {
      await expect
        .poll(() => page.locator(".breadcrumbs").innerText())
        .toContain("Session A");
      expect(await page.locator(".breadcrumbs").innerText()).not.toContain(
        "Session B",
      );
    } finally {
      await page.context().close();
    }
  }, 35_000);

  it("isolates drafts across projects and restores them after reload", async () => {
    const page = await openFixture();
    try {
      const input = page.locator(".conversation-column .composer textarea");
      await page
        .locator(".sidebar")
        .getByRole("button", { name: /Project A/ })
        .click();
      await input.fill("Only edit project A");
      await page
        .locator(".sidebar")
        .getByRole("button", { name: /Project B/ })
        .click();
      expect(await input.inputValue()).toBe("");
      await input.fill("Only edit project B");
      await page
        .locator(".sidebar")
        .getByRole("button", { name: /Project A/ })
        .click();
      expect(await input.inputValue()).toBe("Only edit project A");
      await page.reload();
      await input.waitFor();
      expect(await input.inputValue()).toBe("Only edit project A");
    } finally {
      await page.context().close();
    }
  }, 35_000);

  it("opens PR and CI directly from source control without replacing the conversation", async () => {
    const page = await openFixture();
    try {
      await page.getByTitle("源代码管理", { exact: true }).click();
      await page
        .getByRole("button", { name: "拉取请求与 CI", exact: true })
        .click();
      await page.locator(".right-dock-content .pr-panel").waitFor();
      await page
        .getByRole("button", { name: "#7 Fixture review", exact: true })
        .waitFor();
      expect(
        await page.locator(".right-dock-content [role=alert]").count(),
      ).toBe(0);
      expect(
        await page
          .locator(".conversation-column .composer textarea")
          .isVisible(),
      ).toBe(true);
      expect(
        await page
          .locator(".right-dock-rail")
          .getByRole("button", { name: "拉取请求", exact: true })
          .getAttribute("aria-pressed"),
      ).toBe("true");
      await capture(page, "source-control-pr-dock.png");
    } finally {
      await page.context().close();
    }
  }, 35_000);

  it("opens the file mention picker from the visible Files action", async () => {
    const page = await openFixture();
    try {
      await page.getByRole("button", { name: /高级选项/ }).click();
      await page.getByRole("button", { name: "@ 文件", exact: true }).click();
      await expect.poll(() => page.locator(".mention-menu").count()).toBe(1);
      await page
        .getByRole("option", { name: "README.md", exact: true })
        .click();
      expect(
        await page
          .locator(".conversation-column .composer textarea")
          .inputValue(),
      ).toContain("@README.md");
    } finally {
      await page.context().close();
    }
  }, 35_000);

  it("restores the Host queue after reload and lets the user cancel a pending task", async () => {
    const page = await openFixture();
    try {
      const input = page.locator(".conversation-column .composer textarea");
      await input.fill("Persist this queued task");
      await page.locator(".conversation-column .send-button").click();
      await expect.poll(() => input.inputValue()).toBe("");
      expect(await page.locator(".message-queue-panel").innerText()).toContain(
        "Persist this queued task",
      );
      await capture(page, "persistent-queue.png");
      await page.reload();
      await page.locator(".message-queue-panel").waitFor();
      expect(await page.locator(".message-queue-panel").innerText()).toContain(
        "Persist this queued task",
      );
      await page
        .locator(".message-queue-panel")
        .getByRole("button", {
          name: "取消",
          exact: true,
        })
        .click();
      await expect
        .poll(() => page.locator(".message-queue-panel").count())
        .toBe(0);
    } finally {
      await page.context().close();
    }
  }, 35_000);

  it("keeps the draft and exposes the error if the Host cannot accept a task", async () => {
    const page = await openFixture({ enqueueFailure: true });
    try {
      const input = page.locator(".conversation-column .composer textarea");
      await input.fill("Do not lose this draft");
      await page.locator(".conversation-column .send-button").click();
      await page.locator(".error-banner").waitFor();
      expect(await input.inputValue()).toBe("Do not lose this draft");
      const banner = page.locator(".error-banner");
      expect(await banner.innerText()).toContain(
        "请求失败：Fixture Host is unavailable",
      );
      const technical = banner.locator(".technical-error-details");
      const summary = technical.locator("summary");
      await summary.focus();
      await page.keyboard.press("Enter");
      expect(await technical.locator("pre").innerText()).toContain(
        "Fixture Host is unavailable",
      );
      expect(await page.locator(".message-queue-panel").count()).toBe(0);
      await capture(page, "unconfirmed-submission.png");
    } finally {
      await page.context().close();
    }
  }, 35_000);

  it("recovers a malformed saved appearance without an error screen", async () => {
    const page = await openFixture();
    try {
      await page.evaluate(() => {
        localStorage.setItem(
          "tsunami_appearance_config",
          JSON.stringify({ density: "invalid", cornerRadius: "invalid" }),
        );
      });
      await page.reload();
      await page.locator(".conversation-column .composer textarea").waitFor();
      expect(await page.locator(".error-boundary").count()).toBe(0);
      expect(
        await page.evaluate(() => document.documentElement.dataset.density),
      ).toBe("comfortable");
    } finally {
      await page.context().close();
    }
  }, 35_000);

  it("does not overwrite another window's draft when editing a different session", async () => {
    const page = await openFixture();
    try {
      const input = page.locator(".conversation-column .composer textarea");
      await input.fill("Draft A");
      const other = await page.context().newPage();
      await other.goto(baseUrl, { timeout: 25_000 });
      await other.locator(".conversation-column .composer textarea").waitFor();
      await other
        .locator(".sidebar")
        .getByRole("button", { name: /Project B/ })
        .click();
      await other
        .locator(".conversation-column .composer textarea")
        .fill("Draft B");
      await input.fill("Draft A updated");
      await other.reload();
      await other.locator(".conversation-column .composer textarea").waitFor();
      expect(
        await other
          .locator(".conversation-column .composer textarea")
          .inputValue(),
      ).toBe("Draft B");
    } finally {
      await page.context().close();
    }
  }, 35_000);

  it("does not enqueue the same task twice after a lost acknowledgement and reload", async () => {
    const page = await openFixture({ loseAckOnce: true });
    try {
      const input = page.locator(".conversation-column .composer textarea");
      await input.fill("Exactly one task");
      await page.locator(".conversation-column .send-button").click();
      await page.locator(".error-banner").waitFor();
      await page.reload();
      await input.waitFor();
      if (await input.inputValue())
        await page.locator(".conversation-column .send-button").click();
      await page.locator(".message-queue-panel").waitFor();
      const queue = await page.evaluate(() =>
        JSON.parse(localStorage.getItem("release.fixture.queue") ?? "[]"),
      );
      expect(queue).toHaveLength(1);
      expect(queue[0].prompt).toBe("Exactly one task");
    } finally {
      await page.context().close();
    }
  }, 35_000);

  it("keeps a rejected theme import editable inside the application dialog", async () => {
    const page = await openFixture();
    try {
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("tab", { name: "主题编辑器", exact: true }).click();
      await page.getByRole("button", { name: "导入", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog
        .getByLabel("JSON", { exact: true })
        .fill('{"density":"invalid"}');
      await dialog
        .getByRole("button", { name: "导入主题", exact: true })
        .click();
      await dialog.getByRole("alert").waitFor();
      expect(
        await dialog.getByLabel("JSON", { exact: true }).inputValue(),
      ).toBe('{"density":"invalid"}');
      await capture(page, "theme-import-validation.png");
      await page.keyboard.press("Escape");
      await page
        .getByRole("dialog")
        .waitFor({ state: "detached", timeout: 2_000 });
      expect(await page.getByRole("dialog").count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 35_000);

  it("coordinates the same pending intent across two windows with a real browser lock", async () => {
    const page = await openFixture({ holdAck: true });
    try {
      const other = await page.context().newPage();
      await other.goto(baseUrl, { timeout: 25_000 });
      await other.locator(".conversation-column .composer textarea").waitFor();
      await page
        .locator(".conversation-column .composer textarea")
        .fill("One shared intent");
      await other
        .locator(".conversation-column .composer textarea")
        .fill("One shared intent");
      await page.evaluate(async (name) => {
        const state = window as Window & {
          __releaseSubmissionLock?: () => void;
        };
        let acquired: () => void = () => undefined;
        const ready = new Promise<void>((resolve) => {
          acquired = resolve;
        });
        const gate = new Promise<void>((resolve) => {
          state.__releaseSubmissionLock = resolve;
        });
        void navigator.locks.request(name, async () => {
          acquired();
          await gate;
        });
        await ready;
      }, `${SUBMISSION_LOCK_PREFIX}sa`);
      await Promise.all([
        page.locator(".conversation-column .send-button").click(),
        other.locator(".conversation-column .send-button").click(),
      ]);
      const intents = async () => {
        const entries = await page.evaluate(() => Object.entries(localStorage));
        const values = new Map(entries);
        return Object.values(
          readMessageSubmissions({
            getItem: (key) => values.get(key) ?? null,
            key: (index) => [...values.keys()][index] ?? null,
            length: values.size,
          }),
        );
      };
      expect(await intents()).toHaveLength(0);
      await page.evaluate(() =>
        (
          window as Window & { __releaseSubmissionLock?: () => void }
        ).__releaseSubmissionLock?.(),
      );
      await expect.poll(async () => (await intents()).length).toBe(1);
    } finally {
      await page.context().close();
    }
  }, 35_000);
});
