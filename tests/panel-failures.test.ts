import type { AddressInfo } from "node:net";
import { type Browser, chromium, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppSnapshot, Language } from "../src/shared/contracts.js";
import type { SciSolveReport } from "../src/shared/sci-report-contracts.js";
import {
  installLibraryFixture,
  type LibraryFixture,
} from "./sci-library.fixture.js";

/** Failed requests as Electron hands them to the window. */
const REFUSED =
  'Error invoking remote method \'tsunami:request\': Error: Runtime Host is stopping\n[TSUNAMI_REQUEST:{"code":"REQUEST_FAILED","outcome":"failed","operationId":"op-1"}]';
const UNANSWERED =
  'Error invoking remote method \'tsunami:request\': HostRequestError: {"code":"REQUEST_TIMEOUT","outcome":"unknown","operationId":"op-1"}';
/** What the window says about them. */
const REASON: Record<Language, string> = {
  "zh-CN": "后台服务正在退出，请稍后再试。",
  "en-US": "Runtime Host is stopping",
};
const NO_ANSWER =
  "后台服务没有及时回应\n结果未知，必须先查询，操作不会自动重放。";

const session = {
  id: "s1",
  projectId: "p1",
  title: "Vortex beams",
  mode: "execute",
  contextMode: "native",
  status: "idle",
  createdAt: "2026-12-10T00:00:00.000Z",
  updatedAt: "2026-12-10T00:00:00.000Z",
};
const goal = {
  id: "g1",
  projectId: "p1",
  objective: "Derive the rate",
  acceptanceCriteria: ["The limit is right"],
  status: "draft",
  budget: { steps: 20, tokens: 200_000, timeMs: 900_000, concurrency: 2 },
  progress: "",
  evidence: [],
  blockers: [],
  continuationCount: 0,
  updatedAt: "2026-12-10T00:00:00.000Z",
  allowedActions: ["start", "configure_budget", "verify"],
  quality: {
    criteriaRevision: "r1",
    criteria: [{ id: "c1", text: "The limit is right" }],
    verifications: [],
    reviews: [],
  },
};

const plan = {
  id: "plan_s1",
  projectId: "p1",
  sessionId: "s1",
  version: 1,
  digest: "d1",
  text: "1. Take the limit",
  status: "proposed",
};
const report: SciSolveReport = {
  schemaVersion: 1,
  reportId: "rep_1",
  sessionId: "s1",
  projectId: "p1",
  mode: "solve",
  title: "The rate",
  status: "completed",
  createdAt: "2026-12-10T00:00:00.000Z",
  updatedAt: "2026-12-10T00:00:00.000Z",
  goal: {
    question: "What is the rate?",
    knownConditions: [],
    conventions: [],
    assumptionsAndScope: [],
  },
  knowledgeRoute: {
    status: "grounded",
    rawQuery: "",
    abstractQuery: "",
    channelA: [
      { blockId: "blk_1", documentId: "rate", title: "Rate", excerpt: "" },
    ],
    channelM: [],
    channelB: [],
  },
  steps: [
    {
      stepId: "step-001",
      title: "The limit",
      originKind: "ai_draft",
      derivationStatus: "not_assessed",
      methodChoiceReason: "",
      derivationMarkdown: "",
      equations: [],
      figures: [
        { figureId: "f1", title: "Rate", staticImagePath: "runs/rate.png" },
      ],
    },
  ],
  summary: {
    finalAnswerBullets: [],
    independentChecks: [],
    failedRoutes: [],
    openQuestions: [],
  },
};
const openReport = {
  dock: "report",
  answers: {
    sciReportsList: {
      reports: [{ ...report, stepCount: 1, figureCount: 1, kbHits: 0 }],
    },
    sciReportRead: { report },
    sciShow: {
      block: { block_id: "blk_1", relative_path: "sources/rate.pdf", text: "" },
    },
  },
};

interface Place {
  /** Where the reason is read. */
  where: string;
  language?: Language;
  /** The requests that the Host refuses, as often as they are sent. */
  refused: string[];
  /** The Host does not refuse them but never answers. */
  unanswered?: boolean;
  /** The panel beside the conversation. */
  dock?: string;
  snapshot?: Record<string, unknown>;
  answers?: Record<string, unknown>;
  /** What the user does until it is shown. */
  steps?: (page: Page) => Promise<unknown>;
  selector: string;
  /** What is read there; * stands for the reason. */
  says?: string;
}

const view = (page: Page, title: string) =>
  page.locator(`.activity-bar-btn[title="${title}"]`).click();
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).first().click();
const settings = async (page: Page, tab: string) => {
  await view(page, "设置");
  await page.locator(".topbar-tabs-segment").getByText(tab).click();
};
const management = async (page: Page, name: string) => {
  await settings(page, "常规");
  await page
    .locator(".settings-management-links button", { hasText: name })
    .click();
};
const goals = { snapshot: { goals: [goal] } };
const openGoals = (page: Page) => management(page, "长期目标");
const openMemory = async (page: Page, card: string) => {
  await view(page, "记忆");
  await button(page, `展开 ${card}`);
};
const library = (
  page: Page,
  change: (fixture: LibraryFixture) => void,
): Promise<void> =>
  page.evaluate(`(${change.toString()})(window.library)`) as Promise<void>;
const allowOnce = async (page: Page) => {
  await library(page, (fixture) => fixture.askApproval("shell", {}));
  await button(page, "允许一次");
};

const places: Place[] = [
  {
    where: "the history of the conversation",
    refused: ["listSessionMessages"],
    selector: ".history-status",
  },
  {
    where: "the side chat",
    language: "en-US",
    dock: "chat",
    refused: ["listSessionMessages"],
    selector: ".dock-chat-status",
  },
  {
    where: "a message that is too long for its page",
    refused: ["readMessageContent"],
    answers: {
      listSessionMessages: {
        items: [
          {
            id: "m1",
            sessionId: "s1",
            role: "assistant",
            text: "…",
            createdAt: "2026-12-10T00:00:00.000Z",
            content: {
              state: "partial",
              utf8Bytes: 900,
              sha256: "0".repeat(64),
              readMethod: "readMessageContent",
              chunkByteLimit: 65_536,
            },
          },
        ],
        hasMore: false,
      },
    },
    steps: (page) => button(page, "读取完整消息（900 字节）"),
    selector: ".message-content-reader [role=alert]",
    says: "无法读取完整消息：*",
  },
  {
    where: "the review of a plan",
    refused: ["decidePlan"],
    answers: { getPlan: plan },
    steps: (page) => button(page, "批准此版本"),
    selector: ".collaboration-panel [role=alert]",
  },
  {
    where: "the review of a plan that was perhaps approved",
    refused: ["decidePlan"],
    unanswered: true,
    answers: { getPlan: plan },
    steps: (page) => button(page, "批准此版本"),
    selector: ".collaboration-panel [role=alert]",
    says: NO_ANSWER,
  },
  {
    where: "an approval",
    refused: ["resolveApproval"],
    steps: allowOnce,
    selector: ".approval-feedback",
  },
  {
    where: "an approval that was perhaps given",
    refused: ["resolveApproval"],
    unanswered: true,
    steps: allowOnce,
    selector: ".approval-feedback",
    says: NO_ANSWER,
  },
  {
    where: "an approval whose run does not stop",
    refused: ["abortRun"],
    steps: async (page) => {
      await library(page, (fixture) => fixture.askApproval("shell", {}));
      await button(page, "终止来源任务");
    },
    selector: ".approval-feedback[role=alert]",
    says: "无法确认来源任务已停止：*",
  },
  {
    where: "the execution policy",
    refused: ["executionCapabilities"],
    steps: (page) =>
      page.locator(".policy-capability-details > summary").first().click(),
    selector: ".policy-error",
    says: "读取隔离能力失败：*",
  },
  {
    where: "a message that was perhaps sent",
    refused: ["cancelQueuedMessage"],
    steps: async (page) => {
      await library(page, (fixture) => {
        fixture.operation = { outcome: "pending" };
        fixture.refuse(
          "enqueueMessage",
          '[TSUNAMI_REQUEST:{"code":"REQUEST_TIMEOUT","outcome":"unknown"}]',
        );
      });
      await page
        .locator(".conversation-column .composer textarea")
        .fill("Derive the rate");
      await page.locator(".conversation-column .send-button").click();
      await button(page, "取消发送");
    },
    selector: ".unconfirmed-submission-panel [role=alert]",
  },
  {
    where: "the list of artifacts",
    dock: "artifacts",
    refused: ["listAttachments"],
    selector: ".artifact-panel .inline-error",
    says: "附件与工件: *",
  },
  {
    where: "the preview of an artifact",
    dock: "artifacts",
    refused: ["readAttachment"],
    answers: { listAttachments: [{ id: "a1", name: "rate.csv" }] },
    steps: (page) => page.locator(".dock-artifact-main").click(),
    selector: ".dock-artifact-preview [role=alert]",
    says: "无法读取文件内容：*",
  },
  {
    where: "the sub-agents beside the conversation",
    dock: "agents",
    refused: ["mergeAgent"],
    snapshot: {
      sessions: [session, { ...session, id: "s2", parentSessionId: "s1" }],
      runs: [
        {
          id: "r2",
          sessionId: "s2",
          status: "succeeded",
          startedAt: "2026-12-10T00:00:00.000Z",
        },
      ],
    },
    steps: (page) => button(page, "合并"),
    selector: ".multi-agent-error",
  },
  {
    where: "the browser",
    refused: [],
    steps: async (page) => {
      await page.evaluate((error) => {
        Object.assign(window.tsunami, {
          browserSurface: {
            onState: () => () => undefined,
            state: async () => {
              throw new Error(error);
            },
            setBounds: async () => undefined,
            setVisible: async () => undefined,
          },
        });
      }, REFUSED);
      await view(page, "内置浏览器");
    },
    selector: ".browser-native-error",
  },
  {
    where: "the browser of the agent",
    language: "en-US",
    dock: "browser",
    refused: ["browserOpen"],
    steps: async (page) => {
      await page.locator(".browser-panel-address input").fill("example.org");
      await page.locator(".browser-panel-address button").click();
    },
    selector: ".browser-panel-body > .inline-error",
    says: "Browser: *",
  },
  {
    where: "the live view of that browser",
    dock: "browser",
    refused: ["browserAction"],
    steps: (page) => button(page, "实时视图"),
    selector: ".browser-live .inline-error",
  },
  {
    where: "the terminal",
    dock: "terminal",
    refused: ["terminalStart"],
    selector: ".terminal-ended",
    says: "无法打开终端：*",
  },
  {
    where: "the files",
    dock: "files",
    refused: ["listProjectTree"],
    selector: ".file-explorer-error",
  },
  {
    where: "the changes",
    dock: "changes",
    refused: ["gitDiff"],
    selector: ".right-dock-panel",
  },
  {
    where: "the pull requests",
    dock: "pull-requests",
    refused: ["listPullRequests"],
    selector: ".pr-alert",
  },
  {
    where: "a figure of a report",
    ...openReport,
    refused: ["sciReadSourceFile"],
    selector: ".sci-fig-static",
    says: "无法载入 runs/rate.png：*",
  },
  {
    where: "an excerpt beside a report",
    ...openReport,
    refused: ["sciShow"],
    steps: (page) => button(page, "宽屏阅读"),
    selector: ".sci-report-inspector",
    says: "无法载入 blk_1：*",
  },
  {
    where: "a page of a paper beside a report",
    ...openReport,
    refused: ["sciReadSourceFile"],
    steps: (page) => button(page, "宽屏阅读"),
    selector: ".sci-report-inspector",
    says: "无法载入 sources/rate.pdf：*",
  },
  {
    where: "the source control",
    refused: ["gitInit"],
    answers: { gitStatus: "fatal: not a git repository" },
    steps: async (page) => {
      await view(page, "源代码管理");
      await button(page, "初始化 Git 仓库");
    },
    selector: ".sc-banner-notice",
  },
  {
    where: "the draft of a commit message",
    refused: ["generateCommitMessage"],
    snapshot: {
      settings: {
        language: "zh-CN",
        permissionMode: "auto",
        lastProjectId: "p1",
        lastSessionId: "s1",
        aiCommitMessages: "1",
      },
    },
    answers: { gitStatus: "## main\n M rate.py" },
    steps: async (page) => {
      await view(page, "源代码管理");
      await button(page, "生成说明");
    },
    selector: ".sc-banner-notice",
    says: "AI 生成失败，已使用本地草稿：*",
  },
  {
    where: "the goals",
    ...goals,
    refused: ["startGoal"],
    steps: async (page) => {
      await openGoals(page);
      await button(page, "开始");
    },
    selector: ".goal-panel-alert",
  },
  {
    where: "the budget of a goal",
    ...goals,
    refused: ["getGoalBudget"],
    steps: openGoals,
    selector: ".goal-quality-error",
  },
  {
    where: "the form for the budget of a goal",
    ...goals,
    refused: ["updateGoal"],
    steps: async (page) => {
      await openGoals(page);
      await button(page, "配置预算");
      await page.getByRole("dialog").locator("[type=submit]").click();
    },
    selector: "[role=dialog] [role=alert]",
  },
  {
    where: "the verification of a goal",
    ...goals,
    refused: ["getRun"],
    steps: async (page) => {
      await openGoals(page);
      await button(page, "登记验证");
      await page.getByLabel("Run ID").fill("r1");
      await page.getByLabel("命令结束事件 ID").fill("e1");
      await button(page, "读取权威执行证据");
    },
    selector: "[role=dialog] [role=alert]",
  },
  {
    where: "the launch of parallel tasks",
    refused: ["runMultiAgent"],
    steps: async (page) => {
      await openGoals(page);
      await page.getByLabel("Multi-agent tasks").fill("Check the limit");
      await button(page, "启动代理");
    },
    selector: ".goal-output",
  },
  {
    where: "the sub-agents of the goals",
    refused: ["mergeAgent"],
    steps: async (page) => {
      await openGoals(page);
      await library(page, (fixture) => {
        const agent = { agentId: "a1", role: "Checker" };
        fixture.emit("multi_agent.dispatched", {
          ...agent,
          parentSessionId: "s1",
          worktreePath: "/Users/me/lab-a1",
        });
        fixture.emit("multi_agent.completed", agent);
      });
      await page.locator(".goal-subagent-actions button").first().click();
    },
    selector: ".goal-subagents [role=alert]",
  },
  {
    where: "a new goal",
    refused: ["createGoal"],
    steps: async (page) => {
      await page
        .locator(".conversation-column .composer textarea")
        .fill("/goal Derive the rate");
      await page.locator(".conversation-column .send-button").click();
      const dialog = page.getByRole("dialog");
      await dialog.locator("[name=criteria]").fill("The limit is right");
      await dialog.locator("[type=submit]").click();
    },
    selector: "[role=dialog] [role=alert]",
  },
  {
    where: "the MCP servers",
    refused: ["configureMcp"],
    steps: async (page) => {
      await management(page, "MCP 服务");
      await page.getByLabel("MCP 服务名称").fill("notes");
      await page.getByLabel("MCP 命令或 URL").fill("notes-server");
      await button(page, "添加");
    },
    selector: ".mcp-settings .inline-error",
    says: "MCP: *",
  },
  {
    where: "the cards of the memory",
    refused: [
      "workstationBoard",
      "vaultProjectGraph",
      "searchMemory",
      "listWorktrees",
    ],
    steps: (page) => view(page, "记忆"),
    selector: ".memdash-card .inline-error",
  },
  {
    where: "the workstations",
    refused: ["workstationBoard"],
    steps: (page) => openMemory(page, "活跃代理"),
    selector: ".workstations-error",
  },
  {
    where: "the graph of the collaboration",
    refused: ["vaultProjectGraph"],
    steps: (page) => openMemory(page, "协作图谱"),
    selector: ".vault-graph-error",
  },
  {
    where: "the memories",
    refused: ["searchMemory"],
    steps: async (page) => {
      await openMemory(page, "最近记忆");
      await page.locator(".memory-panel .product-panel-head button").click();
    },
    selector: ".memory-panel .inline-error",
    says: "Memory: *",
  },
  {
    where: "the worktrees",
    refused: ["listWorktrees"],
    steps: (page) => openMemory(page, "工作树"),
    selector: ".worktree-error",
  },
  {
    where: "updates and diagnostics",
    refused: ["updateStatus"],
    steps: (page) => settings(page, "常规"),
    selector: ".maintenance-alert",
  },
  {
    where: "the test of a model",
    refused: ["testProvider"],
    steps: async (page) => {
      await settings(page, "模型管理");
      await page.locator('[title="测试连通性"]').click();
    },
    selector: ".card-test-notice",
  },
  {
    where: "the models of a provider",
    refused: ["listModels"],
    steps: async (page) => {
      await settings(page, "模型管理");
      await button(page, "+ 添加模型");
      await button(page, "从上游获取");
    },
    selector: ".model-discovery-error",
  },
  {
    where: "the statistics",
    refused: ["runtimeStats"],
    steps: (page) => management(page, "配额与统计"),
    selector: ".stats-view [role=alert]",
    says: "统计不可用: *",
  },
  {
    where: "a new automation",
    refused: ["createSchedule"],
    steps: async (page) => {
      await view(page, "自动化");
      await page.locator(".automation-form input").first().fill("Read arXiv");
      await page.locator(".automation-form button").click();
    },
    selector: ".automation-form .field-error",
  },
];

describe("a panel whose request was refused", () => {
  let server: ViteDevServer;
  let browser: Browser;
  let url: string;

  beforeAll(async () => {
    server = await createServer({
      server: { host: "127.0.0.1", port: 5344, strictPort: false },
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

  it.each(places)(
    "says why in $where",
    async (place) => {
      const language = place.language ?? "zh-CN";
      const context = await browser.newContext({
        viewport: { width: 1380, height: 900 },
      });
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      await page.addInitScript(installLibraryFixture, { language });
      await page.addInitScript(
        ({ refused, error, dock, answers, snapshot }) => {
          if (dock) localStorage.setItem("tsunami_right_dock_panel", dock);
          const { library, tsunami } = window as unknown as {
            library: LibraryFixture;
            tsunami: Window["tsunami"];
          };
          for (const method of refused)
            library.refuse(method, ...Array<string>(200).fill(error));
          Object.assign(library.answers, answers);
          const request = tsunami.request;
          tsunami.request = async (method, params) => {
            // The Host never answers within the task that asked.
            await new Promise((resolve) => setTimeout(resolve));
            const value = await request(method, params);
            return method === "snapshot"
              ? { ...(value as AppSnapshot), ...snapshot }
              : value;
          };
        },
        {
          refused: place.refused,
          error: place.unanswered ? UNANSWERED : REFUSED,
          dock: place.dock,
          answers: place.answers ?? {},
          snapshot: place.snapshot ?? {},
        },
      );
      await page.goto(url, { timeout: 30_000 });
      await page
        .locator(".conversation-column .composer textarea")
        .waitFor({ timeout: 30_000 });
      await place.steps?.(page);
      await expect
        .poll(() => page.locator(place.selector).first().innerText())
        .toContain((place.says ?? "*").replace("*", REASON[language]));
      expect(await page.locator("body").innerText()).not.toMatch(
        /tsunami:|REQUEST_|Error:/,
      );
      await context.close();
    },
    40_000,
  );
});
