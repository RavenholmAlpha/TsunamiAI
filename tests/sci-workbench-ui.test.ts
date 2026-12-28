import type { AddressInfo } from "node:net";
import { type Browser, chromium, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppSnapshot } from "../src/shared/contracts.js";

function installSciUiFixture(config: {
  theme: "light" | "dark";
  withLongHistory: boolean;
  withInlineSciTurn: boolean;
  withApproval: boolean;
}) {
  const listeners = new Set<(event: unknown) => void>();
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  const plotSpec = {
    title: "Bessel J0(x) Convergence",
    chartType: "line",
    xAxis: { label: "x", scale: "value" },
    yAxis: { label: "J0(x)", scale: "value" },
    series: [
      {
        name: "J0(x)",
        data: [
          [0, 1.0],
          [1, 0.7652],
          [2, 0.2239],
          [3, -0.2601],
          [4, -0.3971],
        ],
      },
    ],
  };

  const messages: AppSnapshot["messages"] = [];
  if (config.withLongHistory) {
    for (let i = 1; i <= 26; i++) {
      messages.push({
        id: `m-u-${i}`,
        sessionId: "s1",
        role: "user",
        text: `Research question #${i}: Derive the asymptotic expansion and check boundary layer behavior.`,
        createdAt: `2026-12-10T00:${String(i).padStart(2, "0")}:00.000Z`,
      });
      messages.push({
        id: `m-a-${i}`,
        sessionId: "s1",
        role: "assistant",
        text: `Step #${i} verified via symbolic computation. All conservation laws hold within numerical tolerance $\\epsilon < 10^{-8}$.\n\nDetailed derivation notes for step ${i} covering domain validity and unit consistency.`,
        createdAt: `2026-12-10T00:${String(i).padStart(2, "0")}:30.000Z`,
      });
    }
  }
  if (config.withInlineSciTurn) {
    messages.push({
      id: "m-sci-u",
      sessionId: "s1",
      role: "user",
      text: "绘制 J0(x) 曲线并核验公式",
      createdAt: "2026-12-10T01:00:00.000Z",
    });
    messages.push({
      id: "m-sci-call",
      sessionId: "s1",
      role: "assistant",
      text: 'sci_plot {"title":"Bessel J0(x) Convergence"}',
      toolName: "sci_plot",
      toolState: "prepared",
      createdAt: "2026-12-10T01:00:01.000Z",
    });
    messages.push({
      id: "m-sci-res",
      sessionId: "s1",
      role: "tool",
      toolName: "sci_plot",
      toolState: "succeeded",
      text: JSON.stringify({
        run_id: "run_bessel_live",
        status: "success",
        scientific_status: "computed_not_independently_validated",
        result: {
          result_latex:
            "J_0(x) = \\sum_{k=0}^{\\infty} \\frac{(-1)^k}{(k!)^2} \\left(\\frac{x}{2}\\right)^{2k}",
          plot_spec: plotSpec,
        },
      }),
      createdAt: "2026-12-10T01:00:02.000Z",
    });
    messages.push({
      id: "m-sci-a",
      sessionId: "s1",
      role: "assistant",
      text: "已完成贝塞尔函数绘图并留档。",
      createdAt: "2026-12-10T01:00:03.000Z",
    });
  }

  const snapshot: AppSnapshot = {
    schemaVersion: 2,
    hostEpoch: "sci-ui-test-epoch",
    snapshotSequence: 5,
    pendingApprovals: config.withApproval
      ? [
          {
            id: "appr-sci-1",
            revision: 1,
            projectId: "p1",
            sessionId: "s1",
            runId: "r1",
            agentId: "main",
            cwd: "C:/sci-lab/research",
            scope: "once",
            tool: "sci_run_script",
            args: {
              title: "Monte Carlo integration",
              code: "import numpy as np\nprint(np.pi)",
            },
            risk: "high",
            status: "pending",
            createdAt: "2026-12-10T01:01:00.000Z",
          },
        ]
      : [],
    activeRuns: [],
    host: { status: "ready", endpoint: "synthetic", version: "test" },
    projects: [
      {
        id: "p1",
        name: "Quantum Fluid Lab",
        rootPath: "C:/sci-lab/research",
        permissionMode: "ask",
        createdAt: "2026-12-10T00:00:00.000Z",
        updatedAt: "2026-12-10T00:00:00.000Z",
      },
    ],
    sessions: [
      {
        id: "s1",
        projectId: "p1",
        title: "Bessel Analysis",
        mode: "execute",
        contextMode: "native",
        status: "idle",
        createdAt: "2026-12-10T00:00:00.000Z",
        updatedAt: "2026-12-10T00:00:00.000Z",
      },
    ],
    providers: [
      {
        id: "prov-1",
        name: "Sci Model",
        protocol: "openai-responses",
        baseUrl: "http://127.0.0.1:9",
        modelId: "sci-model-1",
        contextWindow: 128000,
        enabled: true,
        hasCredential: true,
        capabilities: {
          tools: true,
          images: true,
          reasoning: true,
          parallelTools: true,
        },
        updatedAt: "2026-12-10T00:00:00.000Z",
      },
    ],
    messages,
    runs: [],
    queuedMessages: [],
    goals: [],
    schedules: [],
    memories: [],
    skills: [],
    mcpServers: [],
    plugins: [],
    events: [],
    settings: {
      language: "zh-CN",
      theme: config.theme,
      permissionMode: "ask",
      lastProjectId: "p1",
      lastSessionId: "s1",
      lastProviderId: "prov-1",
    },
  };

  const runs = [
    {
      run_id: "run_bessel_live",
      run_path: "runs/run_bessel_live",
      started_at: "2026-12-10T01:00:01.000Z",
      operation: "param_sweep",
      domain: "special_functions",
      status: "success",
      scientific_status: "computed_not_independently_validated",
      result_latex: "J_0(x)",
      has_plot: true,
    },
  ];
  const proposals = [
    {
      id: "revp_live_1",
      projectId: "p1",
      blockId: "blk_wave_001",
      kind: "derivation",
      proposedStatus: "partially_checked",
      proposer: "agent:r1",
      scope: "Verify boundary condition at x=0",
      evidence: "Symbolic check matches J0(0)=1",
      status: "pending",
      createdAt: "2026-12-10T01:02:00.000Z",
    },
  ];

  Object.assign(window, {
    sciUiProbe: {
      requests,
      emit: (event: unknown) => {
        for (const listener of listeners) listener(event);
      },
    },
    tsunami: {
      platform: "win32",
      request: async (method: string, params: Record<string, unknown> = {}) => {
        requests.push({ method, params });
        if (method === "snapshot") return structuredClone(snapshot);
        if (method === "listSessionMessages") {
          return {
            items: structuredClone(messages),
            hasMore: false,
            nextCursor: undefined,
          };
        }
        if (method === "listInteractions") return { questions: [], plan: null };
        if (method === "getContextReport")
          return { measured: false, totalTokens: 0, categories: [] };
        if (method === "oauthStatus")
          return { available: false, authorized: false, state: "unavailable" };
        if (method === "sciRuns") return { runs };
        if (method === "sciJobStatus") return { jobs: [] };
        if (method === "sciReadRun") {
          return {
            ...runs[0],
            task: {
              operation: "param_sweep",
              title: "Bessel J0(x) Convergence",
            },
            result: {
              result: {
                result_latex: "J_0(x)",
                plot_spec: plotSpec,
              },
            },
            evidence: [],
            environment: { python: "3.12" },
          };
        }
        if (method === "sciReviewList") return { reviews: [], proposals };
        if (method === "sciShow")
          return {
            block_id: String(params.blockId ?? "blk_wave_001"),
            document_id: "doc-wave",
            file_id: "f1",
            file_sha256: "abc",
            relative_path: "papers/wave.pdf",
            origin_kind: "literature",
            text: "Boundary condition at x = 0: J_0(0) = 1.",
            page_index_1based: 3,
            transcription_status: "raw",
            derivation_status: "unchecked",
            source_locator_status: "exact",
          };
        if (method === "sciDocuments") return { documents: [], total: 0 };
        if (method === "sciRadarList") return { entries: [], total: 0 };
        if (method === "sciCards") return { cards: [], total: 0 };
        if (method === "sciProfiles") return { profiles: [] };
        if (method === "sciExternalRoots") return { roots: [] };
        if (method === "sciDoctor") return { status: "ok", sidecarReady: true };
        if (method === "browserAction")
          return { ok: false, error: "No browser session" };
        return {};
      },
      onEvent: (listener: (event: unknown) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      openExternal: async () => true,
      pickProject: async () => undefined,
      isWindowMaximized: async () => false,
      onWindowStateChange: () => () => {},
    },
  });
}

let server: ViteDevServer;
let browser: Browser;
let url = "";

beforeAll(async () => {
  server = await createServer({
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0, strictPort: false },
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

async function openSciPage(
  config: Parameters<typeof installSciUiFixture>[0],
  viewport = { width: 1440, height: 900 },
): Promise<{ page: Page; errors: string[] }> {
  const page = await browser.newPage({ viewport });
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.setDefaultTimeout(6000);
  await page.addInitScript(installSciUiFixture, config);
  await page.goto(url, { timeout: 25_000 });
  await page.locator(".composer textarea").first().waitFor();
  return { page, errors };
}

describe(
  "TSUNAMI Sci UI overhaul — docking, auto-reveal & inline scientific cards",
  { timeout: 35_000 },
  () => {
    it("keeps ApprovalCenter permanently docked above Composer even when scrolled to the bottom of a long conversation", async () => {
      const { page, errors } = await openSciPage({
        theme: "dark",
        withLongHistory: true,
        withInlineSciTurn: false,
        withApproval: true,
      });
      try {
        await page
          .getByRole("button", { name: "允许一次", exact: true })
          .waitFor();
        // Scroll conversation all the way to the bottom
        const metrics = await page.evaluate(() => {
          const scroll = document.querySelector<HTMLElement>(
            ".conversation-scroll",
          )!;
          scroll.scrollTop = scroll.scrollHeight;
          const dock = document.querySelector<HTMLElement>(".approval-dock")!;
          const composer =
            document.querySelector<HTMLElement>(".composer-wrap")!;
          const scrollRect = scroll.getBoundingClientRect();
          const dockRect = dock.getBoundingClientRect();
          const composerRect = composer.getBoundingClientRect();
          return {
            scrollTop: scroll.scrollTop,
            scrollHeight: scroll.scrollHeight,
            dockTop: dockRect.top,
            dockBottom: dockRect.bottom,
            dockHeight: dockRect.height,
            composerTop: composerRect.top,
            scrollBottom: scrollRect.bottom,
            viewportHeight: window.innerHeight,
            overflowX: document.documentElement.scrollWidth - window.innerWidth,
          };
        });
        expect(metrics.scrollTop).toBeGreaterThan(200);
        expect(metrics.dockHeight).toBeGreaterThan(60);
        expect(metrics.dockBottom).toBeLessThanOrEqual(metrics.composerTop + 4);
        expect(metrics.dockTop).toBeGreaterThanOrEqual(
          metrics.scrollBottom - 4,
        );
        expect(metrics.dockBottom).toBeLessThanOrEqual(metrics.viewportHeight);
        expect(metrics.overflowX).toBeLessThanOrEqual(1);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });

    it("auto-opens Browser, Compute/Plot, and Reviews panels when the agent invokes tools, and respects Pause auto-open", async () => {
      const { page, errors } = await openSciPage({
        theme: "light",
        withLongHistory: false,
        withInlineSciTurn: false,
        withApproval: false,
      });
      try {
        // Empty session scientific launchpad should render with workbench pills
        await page.locator(".empty-workbench-pills").waitFor();

        // 1. Agent calls browser tool -> Browser panel auto-opens + toast displays
        await page.evaluate(() => {
          (window as any).sciUiProbe.emit({
            eventId: "e-browser-1",
            sequence: 101,
            timestamp: "2026-12-10T01:05:00.000Z",
            schemaVersion: 1,
            projectId: "p1",
            sessionId: "s1",
            runId: "r1",
            type: "tool.running",
            payload: {
              tool: "browser_open",
              args: { url: "https://arxiv.org/abs/2401.00001" },
            },
          });
        });
        await page.locator('.right-dock-panel[aria-label="浏览器"]').waitFor();
        await page.locator(".dock-reveal-toast").waitFor();

        // 2. Agent completes sci_plot -> Compute & Plot panel auto-opens and loads run chart
        await page.evaluate(() => {
          (window as any).sciUiProbe.emit({
            eventId: "e-plot-1",
            sequence: 102,
            timestamp: "2026-12-10T01:05:05.000Z",
            schemaVersion: 1,
            projectId: "p1",
            sessionId: "s1",
            runId: "r1",
            type: "sci.plot.completed",
            payload: { runId: "run_bessel_live" },
          });
        });
        await page
          .locator('.right-dock-panel[aria-label="计算与绘图"]')
          .waitFor();
        await page.locator(".right-dock-panel .sci-chart-card").waitFor();

        // 3. Agent proposes a review -> Reviews panel auto-opens + badge updates
        await page.evaluate(() => {
          (window as any).sciUiProbe.emit({
            eventId: "e-review-1",
            sequence: 103,
            timestamp: "2026-12-10T01:05:10.000Z",
            schemaVersion: 1,
            projectId: "p1",
            sessionId: "s1",
            runId: "r1",
            type: "sci.review.proposed",
            payload: { proposalId: "revp_live_1", blockId: "blk_wave_001" },
          });
        });
        await page
          .locator('.right-dock-panel[aria-label="核查签核"]')
          .waitFor();
        await page.locator(".right-dock-count-badge").waitFor();

        // 4. Pause auto-follow via header toggle -> subsequent browser tool should NOT hijack Reviews panel
        const followBtn = page.locator(".right-dock-follow-toggle");
        expect(await followBtn.getAttribute("aria-pressed")).toBe("true");
        await followBtn.click();
        expect(await followBtn.getAttribute("aria-pressed")).toBe("false");

        await page.evaluate(() => {
          (window as any).sciUiProbe.emit({
            eventId: "e-browser-2",
            sequence: 104,
            timestamp: "2026-12-10T01:05:15.000Z",
            schemaVersion: 1,
            projectId: "p1",
            sessionId: "s1",
            runId: "r1",
            type: "browser.activity",
            payload: { action: "open", url: "https://scipy.org" },
          });
        });
        // Still on Reviews panel, but Browser rail icon lights up with an activity dot!
        expect(
          await page
            .locator('.right-dock-panel[aria-label="核查签核"]')
            .isVisible(),
        ).toBe(true);
        expect(
          await page
            .locator(
              '.right-dock-button[aria-label="浏览器"] .right-dock-activity-dot',
            )
            .count(),
        ).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });

    it("renders rich inline scientific charts & KaTeX directly in chat and deep-links to Compute panel in Dark Mode at 1024x768", async () => {
      const { page, errors } = await openSciPage(
        {
          theme: "dark",
          withLongHistory: false,
          withInlineSciTurn: true,
          withApproval: false,
        },
        { width: 1024, height: 768 },
      );
      try {
        const card = page.locator(".inline-sci-card").first();
        await card.waitFor();
        await card.locator(".katex").first().waitFor();
        await card.locator(".sci-chart-card").waitFor();
        await card.getByRole("button", { name: "在绘图台展开" }).click();
        await page
          .locator('.right-dock-panel[aria-label="计算与绘图"]')
          .waitFor();
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflow).toBeLessThanOrEqual(1);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
  },
);
