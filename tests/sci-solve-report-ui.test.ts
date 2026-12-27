import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contrastRatio } from "../src/renderer/AppearanceSettings.js";
import { compileSolveReportToHtml } from "../src/runtime/sci/sci-report-compiler.js";
import type { AppSnapshot, Language } from "../src/shared/contracts.js";
import type { SciSolveReport } from "../src/shared/sci-report-contracts.js";

function installSolveModeFixture(config: {
  theme: "light" | "dark";
  language?: Language;
  report?: Partial<SciSolveReport>;
  /** A tool call of the conversation and its answer. */
  tool?: { name: string; state: "succeeded" | "failed"; text: string };
  /** Requests that fail. */
  failing?: string[];
  /**
   * Further reports of the project, all written again after the one of the open conversation:
   * [id, status, steps, conversation, time of creation]. By default they belong to another
   * conversation and are older.
   */
  otherReports?: Array<
    [string, SciSolveReport["status"], number, string?, string?]
  >;
  /** The archived computations of the project. */
  runs?: Array<{ run_id: string; status: string; scientific_status: string }>;
}) {
  const listeners = new Set<(event: unknown) => void>();
  const connectionListeners = new Set<(state: unknown) => void>();
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];

  let report: SciSolveReport = {
    schemaVersion: 1,
    reportId: "rep_solve_demo_01",
    sessionId: "s1",
    projectId: "p1",
    mode: "solve",
    title: "圆偏振单色场双涡旋非线性康普顿散射速率求解",
    status: "completed",
    createdAt: "2026-12-10T10:00:00.000Z",
    updatedAt: "2026-12-10T10:05:00.000Z",
    goal: {
      question:
        "结合知识库推导双微分散射速率 $d\\dot{W}/(d\\omega_\\gamma d\\theta_\\gamma)$，消去角向积分中的 $1/\\Delta$ 可积奇点，并在相对论参数下完成数值积分。",
      targetExpression: "\\frac{d\\dot{W}}{d\\omega_\\gamma d\\theta_\\gamma}",
      knownConditions: ["p_{z0} = 20 m_e", "xi = 0.8", "omega_L = 0.005 m_e"],
      conventions: [
        { name: "单位制", value: "自然单位制 ħ = c = m_e = 1" },
        { name: "光前动量", value: "p± = E ± p_z, k_- = 2ω_L" },
      ],
      assumptionsAndScope: ["紧包络近似 1/σ_⊥ ≪ κ'"],
    },
    knowledgeRoute: {
      status: "grounded",
      rawQuery: "双涡旋非线性康普顿散射 方位角积分 1/Delta",
      abstractQuery: "integrable singularity removal coordinate transform",
      durationMs: 340,
      channelA: [
        {
          blockId: "blk_vortex_01",
          documentId: "vortex-ncs-2026",
          title: "Plane-Wave Matrix Element & Azimuthal Integral",
          page: 3,
          excerpt:
            "Azimuthal integral J = 1/(2 Delta) sum_{varsigma=+-} F(phi, phi - varsigma delta', phi + varsigma delta_gamma).",
        },
      ],
      channelM: [
        {
          cardId: "mc_m_01",
          blockId: "blk_vortex_01",
          documentId: "vortex-ncs-2026",
          title: "Light-Front Normalization & Rate Dimension",
          validityRegime:
            "Monochromatic laser yields dimensionless rate per unit L_+.",
          conventions: "delta(0) = L_+/(4pi)",
          page: 5,
        },
      ],
      channelB: [
        {
          cardId: "mc_b_04",
          title: "余弦角代换消去 1/Delta 边界奇点",
          mathematicalForm:
            "Radial integral with 1/Delta(p_perp, kappa', kappa_gamma)",
          coreObstacle: "Square-root integrable endpoint singularity",
          transformationEffect:
            "p_perp^2 = kappa'^2 + kappa_gamma^2 - 2 kappa' kappa_gamma cos(chi) yields p_perp dp_perp / Delta = 2 dchi",
          validityRegime:
            "Strict triangle inequality with kappa', kappa_gamma > 0",
          anchorBlockIds: ["blk_vortex_01"],
        },
      ],
    },
    steps: [
      {
        stepId: "step-001",
        title: "余弦角代换正则化与双重 Gauss-Legendre 数值求解",
        originKind: "ai_draft",
        derivationStatus: "supported_under_assumptions",
        inputPremise: "二维横向动量守恒方位角积分与紧包络近似。",
        methodChoiceReason:
          "采纳 Channel B 四元方法卡，在取模平方前消去 $1/\\Delta$ 奇点，避免在 $|S|^2$ 中产生不可积的 $1/\\Delta^2$ 发散。",
        derivationMarkdown:
          "作变量代换 $p_\\perp^2 = \\kappa'^2 + \\kappa_\\gamma^2 - 2\\kappa'\\kappa_\\gamma\\cos\\chi$，雅可比与三角形面积 $\\Delta$ 精确抵消。",
        equations: [
          {
            label: "(1)",
            latex:
              "\\frac{p_\\perp\\,dp_\\perp}{\\Delta} = 2\\,d\\chi,\\qquad \\frac{d\\dot{W}}{d\\omega_\\gamma d\\theta_\\gamma} = \\frac{\\alpha}{32\\pi^2}\\int \\frac{dp_z}{Ep_+\\kappa'}|f(p_z)|^2\\sum_{n=1}^{\\infty}|\\tilde{\\mathcal{F}}_n|^2",
          },
        ],
        newAssumptions: "紧包络近似固定 κ' 处 p_⊥ = 0。",
        checksPerformed:
          "SymPy 证明雅可比恒为 2；GL(96×192)→(192×384) 相对误差 1.55×10⁻¹⁴。",
        sourceBlockIds: ["blk_vortex_01"],
        runIds: ["run_gl_192"],
        hydratedRuns: [
          {
            runId: "run_gl_192",
            title: "Gauss-Legendre Spectrum",
            operation: "run_scientific_script",
            status: "success",
            code: "from numpy.polynomial.legendre import leggauss\n# GL(192, 384) double quadrature\nprint('rel.err = 1.55e-14')\n",
            stdout: "n=1 peak 1.0136e-06 at omega=3.03; rel.err = 1.55e-14",
          },
        ],
        figures: [
          {
            figureId: "fig-spectrum-1",
            title: "相对论双涡旋谐波谱",
            caption: "自然单位制 m_e = 1 下 n = 1, 2 谐波双微分速率分布。",
            runId: "run_gl_192",
            plotSpec: {
              title: "Harmonic Spectrum",
              chartType: "line",
              xAxis: { label: "ωγ", unit: "m_e", scale: "value" },
              yAxis: { label: "dW/(dω dθ)", scale: "log" },
              series: [
                {
                  name: "n=1 (lγ=0, l'=0)",
                  data: [
                    [0.5, 1.8e-10],
                    [1.5, 1.2e-8],
                    [2.5, 2.8e-7],
                    [3.03, 1.01e-6],
                    [3.4, 3.8e-9],
                  ],
                },
                {
                  name: "n=2 (lγ=0, l'=1)",
                  data: [
                    [0.5, 1.9e-17],
                    [1.5, 5.1e-14],
                    [2.5, 4.2e-11],
                    [3.03, 1.8e-10],
                    [3.4, 9.2e-10],
                  ],
                },
              ],
            },
          },
        ],
      },
    ],
    summary: {
      finalAnswerBullets: [
        "通过余弦角代换消去 1/Delta 奇点，得到光滑无奇点双重积分表达式。",
        "n = 1 康普顿边位于 3.124 m_e，峰值 1.014×10⁻⁶（@ 3.03 m_e），收敛误差 1.55×10⁻¹⁴。",
      ],
      finalFormulaLatex: "\\frac{p_\\perp\\,dp_\\perp}{\\Delta} = 2\\,d\\chi",
      independentChecks: [
        {
          kind: "SymPy 符号雅可比",
          status: "pass",
          detail: "p_perp * (dp_perp/dchi) / Delta ≡ 2",
          runId: "run_gl_192",
        },
        {
          kind: "GL 节点倍增收敛",
          status: "pass",
          detail: "(96,192) -> (192,384) rel.err = 1.55e-14",
          runId: "run_gl_192",
        },
      ],
      failedRoutes: [
        "在 |S|^2 后直接对 p_perp 积分会出现不可积的 1/Delta^2 端点发散。",
      ],
      openQuestions: ["宽动量展宽波包下需放宽紧包络假设并改用三维数值积分。"],
      candidateMethodCard: {
        mathematicalForm: "含三角形面积倒数 1/Delta 的有界径向积分",
        coreObstacle: "积分端点处存在平方根可积奇点",
        transformationEffect: "余弦角代换精确消去 Delta，实现 GL 谱收敛",
        validityRegime: "满足严格三角不等式且 kappa', kappa_gamma > 0",
        techniques: ["cosine-substitution", "gauss-legendre"],
      },
    },
    ...config.report,
  };

  const failing = new Set(config.failing);
  const exportTo = (method: string, path: string) => async () => {
    if (failing.has(method))
      throw new Error(
        `Error invoking remote method '${method}': Error: ENOSPC: no space left on device, write`,
      );
    return { ok: true, path };
  };
  const otherReports = [...(config.otherReports ?? [])];
  const listItems = () => [
    ...otherReports.map(
      ([
        reportId,
        status,
        stepCount,
        sessionId = "s-other",
        createdAt = "2026-12-10T09:00:00.000Z",
      ]) => ({
        reportId,
        sessionId,
        projectId: "p1",
        title: `报告 ${reportId}`,
        mode: "solve",
        status,
        stepCount,
        figureCount: 0,
        kbHits: 0,
        createdAt,
        updatedAt: "2026-12-10T11:00:00.000Z",
      }),
    ),
    {
      reportId: report.reportId,
      sessionId: report.sessionId,
      projectId: report.projectId,
      title: report.title,
      mode: report.mode,
      status: report.status,
      stepCount: report.steps.length,
      figureCount: 1,
      kbHits: 3,
      createdAt: report.createdAt,
      updatedAt: report.updatedAt,
    },
  ];

  const messages: AppSnapshot["messages"] = [
    {
      id: "m1",
      sessionId: "s1",
      role: "user",
      text: "推导圆偏振单色场双涡旋散射速率并绘出谐波谱。",
      createdAt: "2026-12-10T10:00:00.000Z",
    },
    {
      id: "m2",
      sessionId: "s1",
      role: "assistant",
      text: "已完成推导与 Gauss-Legendre 双重积分计算，完整报告与交互曲线已同步至右侧解题报告面板。",
      createdAt: "2026-12-10T10:05:00.000Z",
    },
  ];

  if (config.tool)
    messages.splice(
      1,
      0,
      {
        id: "t1",
        sessionId: "s1",
        role: "assistant",
        text: `${config.tool.name} {}`,
        toolName: config.tool.name,
        toolState: "prepared",
        createdAt: "2026-12-10T10:01:00.000Z",
      },
      {
        id: "t2",
        sessionId: "s1",
        role: "tool",
        text: config.tool.text,
        toolName: config.tool.name,
        toolState: config.tool.state,
        createdAt: "2026-12-10T10:02:00.000Z",
      },
    );

  const snapshot: AppSnapshot = {
    schemaVersion: 2,
    hostEpoch: "solve-ui-epoch",
    snapshotSequence: 3,
    pendingApprovals: [],
    activeRuns: [],
    host: { status: "ready", endpoint: "synthetic", version: "test" },
    projects: [
      {
        id: "p1",
        name: "Vortex NCS Research",
        rootPath: "D:/antiproject/research",
        permissionMode: "ask",
        createdAt: "2026-12-10T00:00:00.000Z",
        updatedAt: "2026-12-10T00:00:00.000Z",
      },
    ],
    sessions: [
      ["s1", "双涡旋 NCS 散射谱求解"] as const,
      ["s-other", "另一个对话"] as const,
      ["s-empty", "没有报告的对话"] as const,
    ].map(([id, title]) => ({
      id,
      projectId: "p1",
      title,
      mode: "execute",
      contextMode: "native",
      status: "idle",
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T00:00:00.000Z",
    })),
    providers: [
      {
        id: "prov-1",
        name: "OpenCode Go (Local)",
        protocol: "openai-chat",
        baseUrl: "http://127.0.0.1:3425/v1",
        modelId: "opencode-go/deepseek-v4.1-flash",
        contextWindow: 1000000,
        enabled: true,
        hasCredential: true,
        capabilities: {
          tools: true,
          images: true,
          reasoning: false,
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
      language: config.language ?? "zh-CN",
      theme: config.theme,
      permissionMode: "ask",
      lastProjectId: "p1",
      lastSessionId: "s1",
      lastProviderId: "prov-1",
    },
  };

  Object.assign(window, {
    solveUiProbe: {
      requests,
      failing,
      otherReports,
      emit: (event: unknown) => {
        for (const l of listeners) l(event);
      },
      connection: (state: string) => {
        for (const l of connectionListeners) l({ state });
      },
      rewrite: (patch: Partial<SciSolveReport>) => {
        report = { ...report, ...patch };
      },
    },
    tsunami: {
      platform: "win32",
      request: async (method: string, params: Record<string, unknown> = {}) => {
        requests.push({ method, params });
        if (failing.has(method))
          throw new Error(
            method === "sciReadSourceFile"
              ? `Source file not found: ${params.relativePath}`
              : `${method} failed`,
          );
        if (method === "snapshot") return structuredClone(snapshot);
        if (method === "listSessionMessages")
          return { items: structuredClone(messages), hasMore: false };
        if (method === "listInteractions") return { questions: [], plan: null };
        if (method === "getContextReport")
          return { measured: false, totalTokens: 0, categories: [] };
        if (method === "oauthStatus")
          return { available: false, authorized: false, state: "unavailable" };
        if (method === "sciReportsList") return { reports: listItems() };
        if (method === "sciReportRead") {
          const other = otherReports.find(([id]) => id === params.reportId);
          return {
            report: {
              ...structuredClone(report),
              ...(other && {
                reportId: other[0],
                title: `报告 ${other[0]}`,
                knowledgeRoute: {
                  ...report.knowledgeRoute,
                  status: "empty",
                  channelA: [],
                },
              }),
            },
          };
        }
        if (method === "sciReportFigure")
          return {
            figure: {
              figureId: params.figureId,
              title: "Large",
              plotSpec: {
                title: "Large",
                chartType: "line",
                xAxis: { label: "x" },
                yAxis: { label: "y" },
                series: [
                  {
                    name: "W",
                    type: "line",
                    data: [
                      [0, 1],
                      [1, 2],
                    ],
                  },
                ],
              },
            },
          };
        if (method === "sciReportExportHtml") {
          return {
            ok: true,
            reportId: report.reportId,
            format: "html",
            absolutePath:
              "D:/antiproject/research/runs/reports/rep_solve_demo_01/vortex.html",
            relativePath: "runs/reports/rep_solve_demo_01/vortex.html",
            bytes: 320000,
          };
        }
        if (method === "sciReportPromoteCard") {
          report = {
            ...report,
            summary: { ...report.summary, promotedCardId: "mc_promoted_01" },
          };
          return { ok: true, cardId: "mc_promoted_01" };
        }
        if (method === "sciShow") {
          return {
            block: {
              block_id: "blk_vortex_01",
              document_id: "vortex-ncs-2026",
              title: "Two-Vortex NCS Derivation",
              relative_path: "sources/vortex-ncs-2026/vortex_ncs_derivation.md",
              origin_kind: "user_derivation",
              page_index_1based: 3,
              text: "Azimuthal integral J = 1/(2 Delta) sum F(phi, phi - varsigma delta', phi + varsigma delta_gamma).",
              transcription_status: "not_applicable",
              derivation_status: "not_assessed",
              source_locator_status: "available",
            },
          };
        }
        if (method === "sciDocuments") return { documents: [], total: 0 };
        if (method === "sciCards") return { cards: [], total: 0 };
        if (method === "sciRadarList") return { entries: [], total: 0 };
        if (method === "sciRuns") return { runs: config.runs ?? [] };
        if (method === "sciReadRun")
          return {
            ...config.runs?.find((run) => run.run_id === params.runId),
            task: {},
            result: {},
            evidence: [],
            environment: {},
          };
        if (method === "sciReviewList") return { reviews: [], proposals: [] };
        if (method === "sciProfiles") return { profiles: [] };
        if (method === "sciExternalRoots") return { roots: [] };
        if (method === "listAttachments") return [];
        if (method === "listProjectFiles") return [];
        if (method === "gitStatus") return { isRepo: false };
        return {};
      },
      onEvent: (listener: (event: unknown) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      hostConnection: {
        state: async () => ({ state: "connected" }),
        onState: (listener: (state: unknown) => void) => {
          connectionListeners.add(listener);
          return () => connectionListeners.delete(listener);
        },
      },
      exportReportHtmlDialog: exportTo(
        "exportReportHtmlDialog",
        "D:/antiproject/research/vortex_ncs_solution.html",
      ),
      exportReportPdf: exportTo(
        "exportReportPdf",
        "D:/antiproject/research/vortex_ncs_solution.pdf",
      ),
      pickProject: async () => undefined,
      pickFile: async () => undefined,
      revealProjectFile: async () => undefined,
      openExternal: async () => undefined,
      openProjectIn: async () => undefined,
      openSessionWindow: async () => undefined,
      closeWindow: async () => undefined,
      quitUi: async () => undefined,
    },
  });
}

describe("TSUNAMI Sci Solve Mode — Standalone Report UI & Closed Loop", () => {
  let server: ViteDevServer;
  let browser: Browser;
  let baseUrl: string;

  beforeAll(async () => {
    server = await createServer({
      configFile: "vite.config.ts",
      server: { host: "127.0.0.1", port: 0, strictPort: false },
      logLevel: "silent",
    });
    await server.listen();
    const addr = server.httpServer?.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    browser = await chromium.launch({ headless: true });
  }, 45_000);

  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  async function openPage(
    theme: "light" | "dark",
    options: Omit<Parameters<typeof installSolveModeFixture>[0], "theme"> = {},
    viewport = { width: 1440, height: 900 },
  ): Promise<{ page: Page; errors: string[] }> {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.addInitScript(installSolveModeFixture, {
      theme,
      ...options,
    });
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.waitForSelector(".conversation-header", { timeout: 15_000 });
    return { page, errors };
  }

  it("switches into standalone Solve Mode UI, renders academic report with KaTeX + boxed ECharts, promotes MethodCard, and supports wide reading mode", async () => {
    const { page, errors } = await openPage("light");

    // 1. Standalone Solve Mode option exists in header mode switcher
    const solveModeBtn = page
      .locator(".conversation-header-modes button", { hasText: "解题报告" })
      .first();
    await solveModeBtn.waitFor({ state: "visible", timeout: 10_000 });
    await solveModeBtn.click();

    // 2. Switching to Solve Mode immediately opens the serious academic Report Panel and shows composer status strip
    const reportPanel = page.getByTestId("sci-report-panel");
    await reportPanel.waitFor({ state: "visible", timeout: 10_000 });
    await page.locator(".sci-solve-mode-strip").waitFor({ state: "visible" });
    await page
      .getByTestId("inline-solve-report-card")
      .waitFor({ state: "visible" });

    // 3. Verify academic monograph structure: §0, §1 KB table, §2 numbered equation + ECharts SVG, §3 summary + MethodCard
    await reportPanel.locator(".katex").first().waitFor({ state: "visible" });
    await reportPanel
      .locator(".sci-chart-canvas svg")
      .first()
      .waitFor({ state: "visible" });
    const panelText = (await reportPanel.textContent()) ?? "";
    expect(panelText).toContain("圆偏振单色场双涡旋非线性康普顿散射速率求解");
    expect(panelText).toContain("Channel A");
    expect(panelText).toContain("Channel B");
    expect(panelText).toContain("失败路线与适用边界");
    expect(panelText).toContain("最终解答摘要");
    expect(panelText).not.toMatch(
      /FAILED ROUTES|EXECUTIVE SOLUTION|METHODCARD/,
    );

    if (process.env.CAPTURE_SOLVE_SCREENSHOTS) {
      await page.screenshot({
        path: `${process.env.CAPTURE_SOLVE_SCREENSHOTS}/live_solve_light.png`,
      });
    }

    // 4. Promote 4-tuple candidate MethodCard to knowledge base
    const card = reportPanel.locator(".sci-mc-panel");
    await card.getByText("候选四元方法卡（尚未写入知识库）").waitFor();
    const promoteBtn = reportPanel.getByRole("button", {
      name: /沉淀四元方法卡/,
    });
    await promoteBtn.click();
    await reportPanel
      .locator(".sci-meta-tag", { hasText: "已写入知识库 · mc_promoted_01" })
      .waitFor({ state: "visible", timeout: 10_000 });
    expect(await card.innerText()).not.toContain("候选");

    // 5. Enter Wide Reading Monograph Mode (3-column TOC + Body + Verbatim Anchor Inspector)
    await reportPanel.getByRole("button", { name: /宽屏阅读/ }).click();
    await reportPanel.locator(".sci-report-toc").waitFor({ state: "visible" });
    // The outline no longer offers to store a card that is stored.
    expect(
      await reportPanel.locator(".sci-report-toc").innerText(),
    ).not.toMatch(/候选|入库/);
    await reportPanel
      .locator(".sci-report-inspector")
      .waitFor({ state: "visible" });
    await reportPanel
      .locator(".sci-insp-excerpt", { hasText: "Azimuthal integral J" })
      .waitFor({ state: "visible", timeout: 10_000 });
    expect(
      await reportPanel.locator(".sci-report-inspector").innerText(),
    ).toMatch(/数学形式：[\s\S]*核心卡点：[\s\S]*化简效果：/);
    expect((await reportPanel.getAttribute("class")) ?? "").toContain(
      "is-expanded",
    );

    if (process.env.CAPTURE_SOLVE_SCREENSHOTS) {
      await page.screenshot({
        path: `${process.env.CAPTURE_SOLVE_SCREENSHOTS}/live_solve_expanded.png`,
      });
    }

    // 6. Return to split dock view and test HTML export button
    await reportPanel.getByRole("button", { name: /返回分栏/ }).click();
    expect((await reportPanel.getAttribute("class")) ?? "").not.toContain(
      "is-expanded",
    );
    await reportPanel.getByRole("button", { name: /导出 HTML/ }).click();
    await reportPanel
      .locator(".sci-rep-notice", { hasText: "vortex_ncs_solution.html" })
      .waitFor({ state: "visible", timeout: 10_000 });

    // 7. Click Channel A anchor in split view -> deep-links to Literature panel
    await reportPanel.locator(".sci-anchor-link").first().click();
    await page
      .locator(".right-dock-header-title", { hasText: "文献与路由" })
      .waitFor({ state: "visible", timeout: 10_000 });

    expect(errors).toEqual([]);
    await page.context().close();
  }, 30_000);

  it("renders cleanly in TSUNAMI Dark Theme with zero runtime errors", async () => {
    const { page, errors } = await openPage("dark");
    await page
      .locator(".conversation-header-modes button", { hasText: "解题报告" })
      .first()
      .click();
    const reportPanel = page.getByTestId("sci-report-panel");
    await reportPanel.waitFor({ state: "visible", timeout: 10_000 });
    expect(await page.locator("html").getAttribute("data-theme")).toBe("dark");
    await reportPanel.locator(".katex").first().waitFor({ state: "visible" });
    await reportPanel
      .locator(".sci-chart-canvas svg")
      .first()
      .waitFor({ state: "visible" });
    if (process.env.CAPTURE_SOLVE_SCREENSHOTS) {
      await page.screenshot({
        path: `${process.env.CAPTURE_SOLVE_SCREENSHOTS}/live_solve_dark.png`,
      });
    }
    expect(errors).toEqual([]);
    await page.context().close();
  }, 30_000);

  async function openReport(
    language: Language,
    report: Partial<SciSolveReport>,
    failing: string[] = [],
    otherReports: Parameters<
      typeof installSolveModeFixture
    >[0]["otherReports"] = [],
  ) {
    const { page, errors } = await openPage("light", {
      language,
      report,
      failing,
      otherReports,
    });
    const card = page.getByTestId("inline-solve-report-card");
    await card
      .getByRole("button", { name: language === "zh-CN" ? "查看报告" : "Open" })
      .click();
    const panel = page.getByTestId("sci-report-panel");
    await panel.locator(".sci-doc-title").waitFor({ state: "visible" });
    return { page, errors, card, panel };
  }

  it.each([
    {
      language: "zh-CN" as const,
      card: ["1 个步骤 · 1 张图", "模型未定稿"],
      panel: [
        "模型未定稿",
        "1 个步骤",
        "假设下成立",
        "通过",
        "有命中",
        "追问",
        "W(5) = 2",
        "失败路线与适用边界",
        "最终解答摘要",
        "候选四元方法卡（尚未写入知识库）",
        "数学形式：",
        "核心卡点：",
        "化简效果：",
        "适用范围：",
      ],
    },
    {
      language: "en-US" as const,
      card: ["Steps: 1 · Figures: 1", "Not finalized"],
      panel: [
        "Not finalized",
        "Steps: 1",
        "Passed",
        "Sources found",
        "Follow-up",
        "FAILED ROUTES & VALIDITY BOUNDARIES",
        "EXECUTIVE SOLUTION SUMMARY",
        "CANDIDATE 4-TUPLE METHODCARD",
        "Mathematical Form:",
        "Core Obstacle:",
        "Transformation Effect:",
        "Validity Regime:",
      ],
    },
  ])(
    "names the status of a report in $language",
    async (expected) => {
      const { page, errors, card, panel } = await openReport(
        expected.language,
        {
          status: "unfinished",
          followUps: [{ question: "xi = 5?", answer: "W(5) = 2" }],
        },
      );
      const texts = [await card.innerText(), await panel.innerText()];
      for (const text of expected.card) expect(texts[0]).toContain(text);
      for (const text of expected.panel) expect(texts[1]).toContain(text);
      expect(texts.join()).not.toMatch(
        /UNFINISHED|GROUNDED|SUPPORTED_UNDER|\bSTEPS\b|\bFIGS\b|\bPASS\b/,
      );
      expect(errors).toEqual([]);
      await page.context().close();
    },
    30_000,
  );

  it("renders the formulas of every field that the model wrote and keeps its HTML as text", async () => {
    const html = `<img src=x onerror="window.pwned=1">`;
    const { page, errors, card, panel } = await openReport("zh-CN", {
      title: `圆偏振场中 $\\xi\\sim1$ 的辐射概率${html}`,
      goal: {
        question: "求 $W_n$。",
        knownConditions: ["强度参数 $\\xi = eE/(m\\omega)$"],
        conventions: [{ name: "单位制", value: "$\\hbar=c=1$" }],
        assumptionsAndScope: ["单色近似 $\\tau\\to\\infty$"],
      },
      knowledgeRoute: {
        status: "grounded",
        rawQuery: "",
        abstractQuery: "",
        channelA: [
          {
            blockId: "b1",
            documentId: "d1",
            title: `$\\gamma$ 射线${html}`,
            excerpt: "",
          },
        ],
        channelM: [
          {
            title: "规范 $A^-=0$",
            validityRegime: `$\\eta\\ll1$${html}`,
            conventions: "度规 $(+,-,-,-)$",
          },
        ],
        channelB: [
          {
            cardId: "c1",
            title: "鞍点 $s_*$",
            mathematicalForm: "$\\int e^{if(s)}ds$",
            coreObstacle: `$f''\\to0$${html}`,
            transformationEffect: `换成 $K_{1/3}$${html}`,
          },
        ],
      },
      steps: [
        {
          stepId: "step-001",
          title: `Volkov 态与 $S$ 矩阵元${html}`,
          originKind: "ai_draft",
          derivationStatus: "not_assessed",
          methodChoiceReason: "",
          derivationMarkdown: "见下表。",
          equations: [
            {
              label: `(1) $n\\ge1$${html}`,
              latex: "S_{fi}=\\sum_n M_n",
              note: `$a_0\\gg1$ 时成立${html}`,
            },
          ],
          tables: [
            {
              title: "谐波 $n$ 的概率",
              headers: ["$n$", "$W_n$", "eV"],
              rows: [["1", "$3.4\\times10^{-1}$", `2*x*y${html}`]],
            },
          ],
          figures: [
            {
              figureId: "f1",
              title: "谱 $dW/d\\omega$",
              caption: "取 $\\xi=1$",
            },
          ],
          reviewDiff: {
            label: "式 $(3)$",
            originalLatex: "a",
            correctedLatex: "b",
            note: "漏了因子 $1/2$",
          },
        },
      ],
      summary: {
        finalAnswerBullets: ["$W_1=0.34$"],
        independentChecks: [
          {
            kind: "极限 $\\xi\\to0$",
            status: "pass",
            detail: "回到 $\\sigma_T$",
          },
        ],
        failedRoutes: [`直接鞍点法在 $\\xi\\sim1$ 失效${html}`],
        openQuestions: ["$n\\gg1$ 的渐近式"],
        candidateMethodCard: {
          mathematicalForm: "含 $J_n(z)$ 的求和",
          coreObstacle: "$z\\to n$ 处收敛慢",
          transformationEffect: "换成 $\\mathrm{Ai}$",
          validityRegime: "$n\\gg1$",
        },
      },
    });
    const step = panel.locator("article");
    for (const [where, formulas] of [
      [page.locator(".sidebar-report-title").first(), 1],
      [card.locator("strong"), 1],
      [panel.locator(".sci-doc-title"), 1],
      [panel.locator(".sci-doc-kicker"), 1],
      [panel.locator(".sci-field-table").first(), 3],
      [panel.locator(".sci-kb-table"), 6],
      [step.locator(".sci-step-title"), 1],
      [step.locator(".sci-eq-num"), 1],
      [step.locator(".sci-eq-note"), 1],
      [step.locator(".sci-diff-label").first(), 1],
      [step.locator(".sci-data-table th"), 2],
      [step.locator(".sci-data-table td"), 1],
      [step.locator(".sci-fig-title"), 1],
      [step.locator(".sci-fig-cap"), 1],
      [panel.locator("#sec-audit .sci-data-table"), 2],
      [panel.locator(".sci-box-warn"), 2],
      [panel.locator(".sci-mc-panel"), 4],
    ] as const)
      await expect
        .poll(() => where.locator(".katex").count(), { message: `${where}` })
        .toBe(formulas);
    // The list of reports above it is a native menu and keeps the title as written.
    const body = panel.locator(".sci-report-body");
    expect(await body.innerText()).not.toContain("$");
    // A head "$n$" must not become "N", nor "eV" "EV".
    const heads = step.locator(".sci-data-table th");
    expect(await heads.nth(0).locator(".katex-html").innerText()).toBe("n");
    expect(await heads.nth(2).innerText()).toBe("eV");
    await step.locator("td", { hasText: `2*x*y${html}` }).waitFor();
    // The wide view has the method cards of the library beside the report.
    await panel.getByRole("button", { name: /宽屏阅读/ }).click();
    const cards = page.locator(".sci-insp-card", { hasText: "四元方法卡" });
    await expect.poll(() => cards.locator(".katex").count()).toBe(4);
    expect(await cards.innerText()).not.toContain("$");
    expect(await page.locator('img[src="x"]').count()).toBe(0);
    expect(await page.evaluate("window.pwned")).toBeUndefined();
    if (process.env.CAPTURE_SOLVE_SCREENSHOTS) {
      await page.screenshot({
        path: `${process.env.CAPTURE_SOLVE_SCREENSHOTS}/live_solve_formulas.png`,
        fullPage: true,
      });
    }
    expect(errors).toEqual([]);
    await page.context().close();
  }, 30_000);

  it.each([
    { language: "zh-CN" as const, cancelled: "已取消", failed: "失败" },
    { language: "en-US" as const, cancelled: "Cancelled", failed: "Failed" },
  ])(
    "calls a cancelled and a failed computation so in $language",
    async ({ language, cancelled, failed }) => {
      const run = (
        run_id: string,
        status: string,
        scientific_status: string,
      ) => ({
        run_id,
        run_path: `runs/${run_id}.json`,
        started_at: "2026-12-10T10:01:00.000Z",
        operation: "run_scientific_script",
        status,
        scientific_status,
      });
      const { page, errors } = await openPage("light", {
        language,
        tool: {
          name: "sci_run_script",
          state: "failed",
          text: JSON.stringify(run("run-stopped", "cancelled", "cancelled")),
        },
        runs: [
          run("run-stopped", "cancelled", "cancelled"),
          run("run-broken", "error", "failed"),
        ],
      });
      const inline = page.locator(".inline-sci-card");
      expect(await inline.locator(".sci-pill").allInnerTexts()).toEqual([
        cancelled,
      ]);
      await inline.locator(".inline-sci-open-btn").click();
      const compute = page.locator(".right-dock-panel .sci-panel");
      await expect
        .poll(() => compute.locator(".sci-card .sci-pill").allInnerTexts())
        .toEqual([cancelled, failed]);
      await compute
        .locator(".sci-verbatim-box")
        .getByText(
          language === "zh-CN" ? `状态：${cancelled}` : `Status: ${cancelled}`,
        )
        .waitFor();
      expect(errors).toEqual([]);
      await page.context().close();
    },
    30_000,
  );

  it("copies the formulas of the report as LaTeX", async () => {
    const { page, panel } = await openReport("zh-CN", {
      goal: {
        question: "求 $W_n$。",
        targetExpression: "W_n = \\sum_s |M_n|^2",
        knownConditions: ["强度参数 $\\xi = eE/(m\\omega)$"],
        conventions: [],
        assumptionsAndScope: [],
      },
    });
    await panel.locator(".katex").first().waitFor();
    // A synthetic event: the real clipboard stays as it is.
    const text = await panel.evaluate((element) => {
      document.getSelection()!.selectAllChildren(element);
      const clipboardData = new DataTransfer();
      element.dispatchEvent(
        new ClipboardEvent("copy", { clipboardData, bubbles: true }),
      );
      return clipboardData.getData("text/plain");
    });
    expect(text).toContain("求 $W_n$。");
    expect(text).toContain("$$W_n = \\sum_s |M_n|^2$$");
    expect(text).toContain("强度参数 $\\xi = eE/(m\\omega)$");
    // The page of a source belongs to the text, the buttons of the report do not.
    expect(text).toContain("p.3 ↗");
    for (const button of await panel.locator(".sci-rep-btn").all())
      expect(text).not.toContain((await button.innerText()) || "never");
    await page.context().close();
  });

  it("lists the reports of the project with the state of each, also one that another conversation just ended", async () => {
    const { page, errors } = await openPage("light", {
      otherReports: [
        ["rep_open", "unfinished", 2],
        ["rep_live", "deriving", 1],
      ],
    });
    const rows = page.locator(".sidebar-report-item");
    const marks = () =>
      rows.evaluateAll((items) =>
        items.map((item) =>
          [
            item.querySelector(".sidebar-report-dot")?.className.split(" ")[1],
            item.querySelector(".sidebar-report-meta")?.textContent,
          ].join(" "),
        ),
      );
    await expect
      .poll(marks)
      .toEqual(["open 模型未定稿", "live 推导中", "done 1 步"]);

    // A run in another conversation of the project ends as failed.
    await page.evaluate(() => {
      const probe = (window as any).solveUiProbe;
      probe.otherReports.unshift(["rep_failed", "failed", 0]);
      probe.emit({
        eventId: "e-report-1",
        sequence: 101,
        timestamp: "2026-12-10T11:05:00.000Z",
        schemaVersion: 1,
        projectId: "p1",
        sessionId: "s-other",
        runId: "r-other",
        type: "sci.report.updated",
        payload: { reportId: "rep_failed", status: "failed" },
      });
    });
    await expect
      .poll(marks)
      .toEqual([
        "failed 运行失败",
        "open 模型未定稿",
        "live 推导中",
        "done 1 步",
      ]);
    expect(await page.locator(".sidebar-reports-label small").innerText()).toBe(
      "4",
    );
    expect(errors).toEqual([]);
    await page.context().close();
  }, 30_000);

  /** A run of a conversation writes its report. */
  const reportUpdated = (page: Page, reportId: string, sessionId: string) =>
    page.evaluate(
      ([id, session]) =>
        (window as any).solveUiProbe.emit({
          eventId: crypto.randomUUID(),
          sequence: 201,
          timestamp: "2026-12-10T11:05:00.000Z",
          schemaVersion: 1,
          projectId: "p1",
          sessionId: session,
          runId: `r-${session}`,
          type: "sci.report.updated",
          payload: { reportId: id, status: "completed" },
        }),
      [reportId, sessionId] as const,
    );

  it("stays with the report that is open when a report of another conversation changes", async () => {
    const { page, errors } = await openPage("light", {
      otherReports: [["rep_other", "deriving", 1]],
    });
    await page
      .locator(".conversation-header-modes button", { hasText: "解题报告" })
      .first()
      .click();
    const select = page.locator(".sci-report-select");
    await select.waitFor();
    const mine = await select.inputValue();
    expect(mine).not.toBe("rep_other");
    const reads = () =>
      page.evaluate(
        () =>
          (window as any).solveUiProbe.requests.filter(
            (request: { method: string }) => request.method === "sciReportRead",
          ).length,
      );

    // A run elsewhere in the project writes its report: it is listed, and nothing else happens.
    await page.evaluate(() => {
      (window as any).solveUiProbe.otherReports[0][1] = "completed";
    });
    const before = await reads();
    await reportUpdated(page, "rep_other", "s-other");
    await expect
      .poll(() => select.locator("option[value=rep_other]").innerText())
      .toContain("已完成");
    expect(await select.inputValue()).toBe(mine);
    expect(await reads()).toBe(before);

    // The report of this conversation is read again when it changes.
    await reportUpdated(page, mine, "s1");
    await expect.poll(reads).toBe(before + 1);
    expect(await select.inputValue()).toBe(mine);
    expect(errors).toEqual([]);
    await page.context().close();
  }, 30_000);

  const MINE = "圆偏振单色场双涡旋非线性康普顿散射速率求解";
  /** The report in the panel, the one that its list names, and the one on the card. */
  const reportsInView = (page: Page) =>
    page.evaluate(() => {
      const text = (selector: string) =>
        document.querySelector(selector)?.textContent?.trim();
      return {
        panel: text(".sci-report-panel .sci-doc-title"),
        listed:
          document.querySelector<HTMLSelectElement>(".sci-report-select")
            ?.value,
        card: text(".sci-inline-report-top strong"),
      };
    });
  const inView = (reportId: string, title = `报告 ${reportId}`) => ({
    panel: title,
    listed: reportId,
    card: `结构化解题报告 · ${title}`,
  });
  const openConversation = (page: Page, title: string) =>
    page.locator(".session-item", { hasText: title }).click();

  it("shows the report that the open conversation works on, in the panel and on the card", async () => {
    const { page, errors } = await openPage("light", {
      otherReports: [
        // Exported after the newer report of the same conversation was finished.
        ["rep_before", "completed", 1, "s1"],
        ["rep_other", "completed", 1],
      ],
    });
    const shown = () => reportsInView(page);
    await page
      .locator(".conversation-header-modes button", { hasText: "解题报告" })
      .first()
      .click();
    await expect.poll(shown).toEqual(inView("rep_solve_demo_01", MINE));

    await openConversation(page, "另一个对话");
    await expect.poll(shown).toEqual(inView("rep_other"));

    await openConversation(page, "没有报告的对话");
    await expect.poll(shown).toEqual({
      panel: "输入数学或物理问题，自动检索知识库并生成结构化解题报告",
      listed: "",
      card: undefined,
    });

    await openConversation(page, "双涡旋");
    await expect.poll(shown).toEqual(inView("rep_solve_demo_01", MINE));

    // The next question of the conversation opens a report of its own.
    await page.evaluate(() => {
      (window as any).solveUiProbe.otherReports.push([
        "rep_next",
        "deriving",
        0,
        "s1",
        "2026-12-10T12:00:00.000Z",
      ]);
    });
    await reportUpdated(page, "rep_next", "s1");
    await expect.poll(shown).toEqual(inView("rep_next"));
    expect(errors).toEqual([]);
    await page.context().close();
  }, 30_000);

  it("keeps a report that the user chose until the conversation is given a problem or another is open", async () => {
    const { page, errors } = await openPage("light", {
      otherReports: [
        ["rep_before", "completed", 1, "s1"],
        ["rep_other", "completed", 1],
      ],
    });
    const chosen = async () => {
      const { panel, listed } = await reportsInView(page);
      const marked = await page
        .locator(".sidebar-report-item.active .sidebar-report-title")
        .allInnerTexts();
      return [panel, listed, ...marked];
    };
    const choice = (reportId: string) => [
      `报告 ${reportId}`,
      reportId,
      `报告 ${reportId}`,
    ];
    await page
      .locator(".sidebar-report-item", { hasText: "rep_other" })
      .click();
    await expect.poll(chosen).toEqual(choice("rep_other"));

    // The conversation goes on, and the user looks at something else meanwhile.
    await reportUpdated(page, "rep_solve_demo_01", "s1");
    const dockButton = (name: string) =>
      page.locator(".right-dock-rail").getByRole("button", { name });
    await dockButton("计算与绘图").click();
    await page.getByTestId("sci-report-panel").waitFor({ state: "detached" });
    await dockButton("解题报告").click();
    await expect.poll(chosen).toEqual(choice("rep_other"));

    await page.locator(".sci-report-select").selectOption("rep_before");
    await expect.poll(chosen).toEqual(choice("rep_before"));

    // A message that no report answers leaves the choice alone.
    const send = async (text: string) => {
      await page.locator(".composer textarea").fill(text);
      await page.keyboard.press("Enter");
      await expect
        .poll(() => page.locator(".composer textarea").inputValue())
        .toBe("");
    };
    await send("/plan 列出其余的步骤");
    await expect.poll(chosen).toEqual(choice("rep_before"));
    await send("/solve 再算二次谐波");
    await expect
      .poll(() => reportsInView(page))
      .toEqual(inView("rep_solve_demo_01", MINE));

    await page.locator(".sci-report-select").selectOption("rep_before");
    await expect.poll(chosen).toEqual(choice("rep_before"));
    await openConversation(page, "没有报告的对话");
    await openConversation(page, "双涡旋");
    await expect
      .poll(() => reportsInView(page))
      .toEqual(inView("rep_solve_demo_01", MINE));
    expect(errors).toEqual([]);
    await page.context().close();
  }, 30_000);

  it("says why the reports could not be listed, and keeps those that it knows", async () => {
    const { page, errors } = await openPage("light", {
      failing: ["sciReportsList"],
    });
    await page
      .locator(".conversation-header-modes button", { hasText: "解题报告" })
      .first()
      .click();
    const panel = page.getByTestId("sci-report-panel");
    const sidebar = page.locator(".sidebar-reports-section");
    const shown = async () => ({
      failures: await Promise.all(
        [panel, sidebar].map((place) =>
          place.getByRole("alert").locator("span").allInnerTexts(),
        ),
      ),
      title: await panel.locator(".sci-doc-title").allInnerTexts(),
      entries: await sidebar.locator(".sidebar-report-title").allInnerTexts(),
    });
    const service = (call: "add" | "delete") =>
      page.evaluate(
        (name) => (window as any).solveUiProbe.failing[name]("sciReportsList"),
        call,
      );
    const failures = Array(2).fill([
      "解题报告列表加载失败：sciReportsList failed。",
    ]);
    // Nobody knows yet that the conversation has no report: no start page.
    await expect.poll(shown).toEqual({ failures, title: [], entries: [] });

    await service("delete");
    await panel.getByRole("button", { name: "重试" }).click();
    const known = { title: [MINE], entries: [MINE] };
    await expect.poll(shown).toEqual({ failures: [[], []], ...known });

    await service("add");
    await reportUpdated(page, "rep_solve_demo_01", "s1");
    await expect.poll(shown).toEqual({ failures, ...known });
    expect(errors).toEqual([]);
    await page.context().close();
  }, 30_000);

  it("reads the reports again when the connection is back, as it may have missed what happened", async () => {
    const { page, errors } = await openPage("light", {
      report: { status: "deriving" },
    });
    await page
      .locator(".conversation-header-modes button", { hasText: "解题报告" })
      .first()
      .click();
    const shown = async () => ({
      listed: await page.locator(".sidebar-report-item").allInnerTexts(),
      open: await page
        .getByTestId("sci-report-panel")
        .locator(".sci-doc-title")
        .innerText(),
    });
    await expect
      .poll(shown)
      .toEqual({ listed: [`${MINE}\n推导中`], open: MINE });
    const connection = (state: string) =>
      page.evaluate(
        (now) => (window as any).solveUiProbe.connection(now),
        state,
      );
    await connection("connecting");
    await page.locator(".host-status").waitFor();
    await page.evaluate(() => {
      const probe = (window as any).solveUiProbe;
      probe.rewrite({ status: "completed", title: "已改写的报告" });
      probe.otherReports.push(["rep_other", "completed", 2]);
    });
    await connection("connected");
    await expect.poll(shown).toEqual({
      listed: ["报告 rep_other\n2 步", "已改写的报告\n1 步"],
      open: "已改写的报告",
    });
    expect(errors).toEqual([]);
    await page.context().close();
  }, 30_000);

  it("shows the sources of the report that is open beside it", async () => {
    const { page, errors, panel } = await openReport(
      "zh-CN",
      {},
      [],
      [["rep_other", "completed", 1]],
    );
    await panel.getByRole("button", { name: /宽屏阅读/ }).click();
    const source = panel.locator(".sci-report-inspector .sci-insp-excerpt");
    await source.getByText("Azimuthal integral J").waitFor();

    // This one has no sources.
    await panel.locator(".sci-report-select").selectOption("rep_other");
    await panel.getByRole("heading", { name: "报告 rep_other" }).waitFor();
    await expect.poll(() => source.count()).toBe(0);
    expect(errors).toEqual([]);
    await page.context().close();
  }, 30_000);

  it("shows an axis label that holds HTML as text in the tooltip of a heat map, in the panel and in the export", async () => {
    const axis = [0, 1, 2];
    const { page, errors, panel } = await openReport("zh-CN", {
      steps: [
        {
          stepId: "step-001",
          title: "Heat map",
          originKind: "ai_draft",
          derivationStatus: "not_assessed",
          methodChoiceReason: "",
          derivationMarkdown: "See the figure.",
          equations: [],
          figures: [
            {
              figureId: "f1",
              title: "W",
              plotSpec: {
                title: "W",
                chartType: "heatmap",
                xAxis: {
                  label: `<img src=x onerror="window.pwned=1">`,
                  scale: "value",
                },
                yAxis: { label: "chi", scale: "value" },
                series: [
                  {
                    name: "W",
                    data: axis.flatMap((x) => axis.map((y) => [x, y, x + y])),
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const report = await page.evaluate(
      async () =>
        ((await window.tsunami.request("sciReportRead", {})) as any).report,
    );
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ts-heat-"));
    const exported = await page.context().newPage();
    try {
      await exported.setContent(compileSolveReportToHtml(projectRoot, report));
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
    for (const chart of [
      panel.locator(".sci-chart-canvas"),
      exported.locator(".chart-host"),
    ]) {
      await chart.locator("svg").first().waitFor();
      await chart.hover();
      await chart.getByText(/<img src=x.*chi: 1.*z: 2\.0/).waitFor();
      expect(await chart.locator("img").count()).toBe(0);
    }
    expect(await exported.evaluate("window.pwned")).toBeUndefined();
    expect(errors).toEqual([]);
    await page.context().close();
  }, 30_000);

  /** The report of `page` as its export shows it. */
  async function openExport(page: Page) {
    const report = await page.evaluate(
      async () =>
        ((await window.tsunami.request("sciReportRead", {})) as any).report,
    );
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ts-export-"));
    const exported = await page.context().newPage();
    try {
      await exported.setContent(compileSolveReportToHtml(projectRoot, report));
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
    return exported;
  }

  it("keeps a wide table, a wide formula and a long word inside their boxes, in the panel and in the export", async () => {
    const word = "ABCDEFGHIJ".repeat(60);
    const sum = Array.from({ length: 120 }, (_, k) => `a_{${k}}x^{${k}}`).join(
      "+",
    );
    const columns = Array.from({ length: 10 }, (_, k) =>
      `COLUMN${k}_`.padEnd(40, "W"),
    );
    const prose = `宽公式：\n\n$$${sum}$$\n\n长词：${word}\n\n\`\`\`\nprint("${word}")\n\`\`\`\n\n| ${columns.join(" | ")} |\n|${" --- |".repeat(10)}\n| ${columns.join(" | ")} |`;
    const { page, errors, panel } = await openReport("zh-CN", {
      title: `标题 ${word}`,
      knowledgeRoute: {
        status: "grounded",
        rawQuery: "",
        abstractQuery: "",
        channelA: [
          { blockId: "b1", documentId: word, title: word, excerpt: word },
        ],
        channelM: [],
        channelB: [
          {
            cardId: "c1",
            title: word,
            mathematicalForm: word,
            coreObstacle: word,
            transformationEffect: word,
          },
        ],
      },
      steps: [
        {
          stepId: "step-001",
          title: `步骤 ${word}`,
          originKind: "ai_draft",
          derivationStatus: "not_assessed",
          methodChoiceReason: prose,
          derivationMarkdown: prose,
          equations: [
            {
              label: "(1) 对全部谐波求和之后的结果",
              latex: sum,
              note: `适用条件 ${word}`,
            },
          ],
          tables: [
            { title: "宽表", headers: columns, rows: [columns, columns] },
          ],
        },
      ],
      summary: {
        finalAnswerBullets: [prose],
        finalFormulaLatex: sum,
        independentChecks: [{ kind: "极限", status: "pass", detail: word }],
        failedRoutes: [word],
        openQuestions: [],
      },
    });
    /**
     * The boxes in `frame`, and `frame` itself, that hold more than their width shows.
     * What a box of its own scrolls is shown, unless the page is on paper; a line that
     * ends in an ellipsis is meant to be cut.
     */
    const cut = (at: Page, frame: string, onPaper = false) =>
      at.evaluate(
        ([frame, onPaper]) => {
          const top = document.querySelector(frame) as Element;
          const scrolls = (box: Element) =>
            /auto|scroll/.test(getComputedStyle(box).overflowX);
          return [top, ...top.querySelectorAll("*")]
            .filter((box) => {
              if (box.scrollWidth <= box.clientWidth + 1) return false;
              if (box.closest(".katex, svg")) return false;
              if (getComputedStyle(box).textOverflow === "ellipsis")
                return false;
              if (onPaper) return true;
              for (
                let up: Element | null = box;
                up && up !== top;
                up = up.parentElement
              )
                if (scrolls(up)) return false;
              return true;
            })
            .map(
              (box) =>
                `${box.tagName.toLowerCase()}.${box.getAttribute("class")}: ${box.scrollWidth} in ${box.clientWidth}`,
            );
        },
        [frame, onPaper] as const,
      );
    /**
     * For each wide table and each display formula of the step: how far the box that
     * scrolls it goes to the side. 0: no box scrolls it.
     */
    const scrolled = (at: Page, step: string) =>
      at.evaluate((step) => {
        const card = document.querySelector(step) as Element;
        const tables = [...card.querySelectorAll("th")]
          .filter((head) => head.textContent?.startsWith("COLUMN0"))
          .map((head) => head.closest("table") as Element);
        return [...tables, ...card.querySelectorAll(".katex-display")].map(
          (wide) => {
            for (
              let box: Element | null = wide;
              box && box !== card;
              box = box.parentElement
            )
              if (/auto|scroll/.test(getComputedStyle(box).overflowX))
                return box.scrollWidth - box.clientWidth;
            return 0;
          },
        );
      }, step);
    /** Whether the label of an equation is beside its formula, and its note below both. */
    const inOrder = (
      at: Page,
      ...boxes: [block: string, formula: string, label: string, note: string]
    ) =>
      at.evaluate(([block, formula, label, note]) => {
        const rect = (selector: string) =>
          (document.querySelector(selector) as Element).getBoundingClientRect();
        const box = rect(block);
        const math = rect(`${block} ${formula}`);
        const text = rect(`${block} ${label}`);
        const below = rect(note);
        return (
          text.width > 20 &&
          text.left >= math.right &&
          text.right <= box.right &&
          text.top >= box.top &&
          text.bottom <= box.bottom &&
          below.top >= box.bottom &&
          below.left >= box.left &&
          below.right <= box.right
        );
      }, boxes);

    await panel.locator(".sci-step-card .katex-display").first().waitFor();
    for (const wide of [false, true]) {
      if (wide) await panel.getByRole("button", { name: "宽屏阅读" }).click();
      const frame = wide ? ".sci-report-expanded-grid" : ".sci-report-body";
      expect(await cut(page, frame), frame).toEqual([]);
      // Three tables and three display formulas, each whole and scrolled in its box.
      const boxes = await scrolled(page, ".sci-step-card");
      expect(boxes).toHaveLength(6);
      for (const far of boxes) expect(far).toBeGreaterThan(1000);
      expect(
        await inOrder(
          page,
          ".sci-step-card .sci-eq-block",
          ".sci-eq-math",
          ".sci-eq-num",
          ".sci-step-card .sci-eq-note",
        ),
      ).toBe(true);
      if (process.env.CAPTURE_SOLVE_SCREENSHOTS)
        await page.screenshot({
          path: `${process.env.CAPTURE_SOLVE_SCREENSHOTS}/live_solve_wide_${wide ? "expanded" : "dock"}.png`,
        });
    }

    const exported = await openExport(page);
    for (const width of [1280, 760]) {
      await exported.setViewportSize({ width, height: 900 });
      expect(await cut(exported, "html"), `${width} px`).toEqual([]);
      const boxes = await scrolled(exported, ".step-card");
      expect(boxes).toHaveLength(6);
      for (const far of boxes) expect(far).toBeGreaterThan(1000);
      expect(
        await inOrder(
          exported,
          ".step-card .eq-block",
          ".eq-math",
          ".eq-num",
          ".step-card .eq-note",
        ),
      ).toBe(true);
      if (process.env.CAPTURE_SOLVE_SCREENSHOTS)
        await exported.screenshot({
          path: `${process.env.CAPTURE_SOLVE_SCREENSHOTS}/export_wide_${width}.png`,
          fullPage: true,
        });
    }
    // Paper does not scroll: there a formula wraps and the cells of a wide table break.
    await exported.pdf();
    await exported.emulateMedia({ media: "print" });
    await exported.setViewportSize({ width: 680, height: 900 });
    expect(await cut(exported, "html", true)).toEqual([]);
    expect(errors).toEqual([]);
    await page.context().close();
  }, 30_000);

  it("shows words, buttons and a final formula whole where the page has room for them", async () => {
    const { page, errors } = await openReport("zh-CN", {
      steps: [
        {
          stepId: "step-001",
          title: "数值",
          originKind: "ai_draft",
          derivationStatus: "not_assessed",
          methodChoiceReason: "",
          derivationMarkdown: "见图。",
          equations: [],
          figures: [
            {
              figureId: "f1",
              title: "谐波率随强度参数的变化，圆偏振单色场。".repeat(6),
              plotSpec: {
                title: "W",
                chartType: "line",
                xAxis: { label: "xi", scale: "value" },
                yAxis: { label: "W", scale: "value" },
                series: [
                  {
                    name: "n=1",
                    data: [
                      [0, 0],
                      [1, 0.34],
                    ],
                  },
                ],
              },
            },
          ],
        },
      ],
      summary: {
        finalAnswerBullets: ["对 $n$ 求和。"],
        finalFormulaLatex:
          "W=\\frac{e^2m^2}{4q_0}\\sum_{n=1}^{\\infty}\\int_0^{u_n}\\frac{du}{(1+u)^2}F_n(u)",
        independentChecks: [
          {
            kind: "SymPy 符号化简",
            status: "warning",
            detail: "只化简到递推关系，最后一步手工完成。".repeat(6),
          },
        ],
        failedRoutes: ["鞍点法在强度参数为 1 时失效。"],
        openQuestions: [],
      },
    });
    const exported = await openExport(page);
    for (const [at, prefix, width] of [
      [page, "sci-", 1440],
      // The panel in a window of this width is some 340 px wide.
      [page, "sci-", 1120],
      [exported, "", 1280],
      [exported, "", 760],
    ] as const) {
      await at.setViewportSize({ width, height: 900 });
      const seen = await at.evaluate((prefix) => {
        const first = (selector: string) =>
          document.querySelector(selector) as Element;
        /** On how many lines the first word of a box stands. */
        const lines = (box: Element) => {
          const text = document
            .createTreeWalker(box, NodeFilter.SHOW_TEXT)
            .nextNode() as Text;
          const word = document.createRange();
          word.setStart(text, 0);
          word.setEnd(text, text.data.split(" ")[0]?.length ?? 0);
          return word.getClientRects().length;
        };
        const formula = first(`#sec-summary .${prefix}eq-math`);
        return {
          check: lines(first("#sec-audit td")),
          button: lines(first(`.${prefix}fig-head button`)),
          formula: formula.scrollWidth - formula.clientWidth,
        };
      }, prefix);
      expect(seen, `${prefix} ${width} px`).toEqual({
        check: 1,
        button: 1,
        formula: 0,
      });
    }
    expect(errors).toEqual([]);
    await page.context().close();
  }, 30_000);

  it("shows the text of every source and check in a narrow window of the export", async () => {
    const { page } = await openReport("zh-CN", {
      knowledgeRoute: {
        status: "grounded",
        rawQuery: "",
        abstractQuery: "",
        channelA: [
          {
            blockId: "b1",
            documentId:
              "0001_aaboud_2017_evidence_for_light-by-light_scattering",
            title: "Evidence for light-by-light scattering",
            excerpt: "in heavy-ion collisions with the ATLAS detector ".repeat(
              4,
            ),
            page: 3,
          },
        ],
        channelM: [],
        channelB: [],
      },
      summary: {
        finalAnswerBullets: ["对 $n$ 求和。"],
        independentChecks: [
          {
            kind: "与圆偏振单色场的解析极限比较",
            status: "pass",
            detail: "长波极限下回到 Thomson 截面。".repeat(6),
          },
        ],
        failedRoutes: [],
        openQuestions: [],
      },
    });
    const exported = await openExport(page);
    await exported.setViewportSize({ width: 420, height: 900 });
    const texts = await exported.locator(".prose-cell").evaluateAll((cells) =>
      cells.map((cell) => {
        const { left, right, width } = cell.getBoundingClientRect();
        const box = cell.closest(".table-scroll")!.getBoundingClientRect();
        return {
          wide: width > box.width / 2,
          shown: left >= box.left && right <= box.right + 1,
        };
      }),
    );
    const whole = { wide: true, shown: true };
    expect(texts).toEqual([whole, whole]);
    if (process.env.CAPTURE_SOLVE_SCREENSHOTS)
      await exported.screenshot({
        path: `${process.env.CAPTURE_SOLVE_SCREENSHOTS}/export_narrow.png`,
        fullPage: true,
      });
    await page.context().close();
  }, 30_000);

  it("shows a link of the export in a colour that reads on its page, light and dark", async () => {
    const { page } = await openReport("zh-CN", {
      followUps: [
        { question: "ξ = 5?", answer: "见 [论文](https://arxiv.org/abs/1)" },
      ],
    });
    const exported = await openExport(page);
    for (const theme of ["light", "dark"]) {
      const [link, paper] = await exported.evaluate(() => {
        const hex = (color: string) =>
          `#${(color.match(/\d+/g) ?? []).map((part) => Number(part).toString(16).padStart(2, "0")).join("")}`;
        const paper = document.querySelector(".paper") as Element;
        const link = paper.querySelector("a") as Element;
        return [
          hex(getComputedStyle(link).color),
          hex(getComputedStyle(paper).backgroundColor),
        ] as const;
      });
      expect(contrastRatio(link, paper), theme).toBeGreaterThan(4.5);
      await exported.getByRole("button", { name: "切换主题" }).click();
    }
    await page.context().close();
  }, 30_000);

  it("names what it cannot load", async () => {
    const { page, errors, panel } = await openReport(
      "zh-CN",
      {
        steps: [
          {
            stepId: "step-001",
            title: "Figures",
            originKind: "ai_draft",
            derivationStatus: "not_assessed",
            methodChoiceReason: "",
            derivationMarkdown: "Three figures",
            equations: [],
            figures: [
              {
                figureId: "f1",
                title: "Spectrum",
                staticImagePath: "runs/plots/gone.png",
              },
              { figureId: "f2", title: "Empty", runId: "run-1" },
              { figureId: "f3", title: "Large", plotOmitted: true },
            ],
          },
        ],
      },
      ["sciReadSourceFile", "sciShow", "sciReportFigure"],
    );
    const figures = panel.locator("figure");
    await figures
      .nth(0)
      .getByText(
        "无法载入 runs/plots/gone.png：找不到这个文件，它可能已被移动或删除。",
      )
      .waitFor();
    await figures.nth(1).getByText("没有可绘制的数据").waitFor();
    // Plots that did not fit into the report are asked for one by one.
    await figures
      .nth(2)
      .getByText("这张图加载失败：sciReportFigure failed。")
      .waitFor();
    await page.evaluate(() =>
      (window as any).solveUiProbe.failing.delete("sciReportFigure"),
    );
    await figures.nth(2).getByRole("button", { name: "重试" }).click();
    await figures.nth(2).locator(".sci-chart-canvas svg").waitFor();
    await figures.nth(2).getByRole("button", { name: "CSV" }).waitFor();
    await panel.getByRole("button", { name: "宽屏阅读" }).click();
    await panel
      .locator(".sci-report-inspector")
      .getByText(/无法载入.*blk_vortex_01.*sciShow failed/)
      .waitFor();
    expect(errors).toEqual([]);
    await page.context().close();
  }, 30_000);

  it.each([
    {
      language: "zh-CN" as const,
      inPanel: "导出失败：ENOSPC: no space left on device, write",
      inConversation: "请求失败：ENOSPC: no space left on device, write",
    },
    {
      language: "en-US" as const,
      inPanel: "The export failed: ENOSPC: no space left on device, write",
      inConversation: "Request failed: ENOSPC: no space left on device, write",
    },
  ])(
    "says in $language that an export failed, from the panel and from the card",
    async ({ language, inPanel, inConversation }) => {
      const { page, errors, card, panel } = await openReport(language, {}, [
        "exportReportHtmlDialog",
        "exportReportPdf",
      ]);
      for (const kind of [/HTML/, /PDF/]) {
        await panel.getByRole("button", { name: kind }).click();
        const notice = panel.locator(".sci-rep-notice");
        await expect
          .poll(() => notice.allInnerTexts(), { message: `panel ${kind}` })
          .toEqual([inPanel]);
        await notice.getByRole("button").click();

        await card.getByRole("button", { name: kind }).click();
        const banner = page.locator(".request-failure");
        await expect
          .poll(() => banner.locator("strong").allInnerTexts(), {
            message: `card ${kind}`,
          })
          .toEqual([inConversation]);
        await banner.locator(".request-failure-close").click();
      }
      expect(errors).toEqual([]);
      await page.context().close();
    },
    30_000,
  );

  it("shows failed and lost runs and unchecked anchors as such", async () => {
    const { page, errors } = await openPage("light", {
      tool: {
        name: "sci_compute",
        state: "failed",
        text: JSON.stringify({
          status: "error",
          run_id: "run-failed",
          error: { type: "MathSkillError", message: "x is not declared" },
        }),
      },
      report: {
        uncheckedBlockIds: ["blk-busy"],
        steps: [
          {
            stepId: "step-001",
            title: "Phase integral",
            originKind: "ai_draft",
            derivationStatus: "not_assessed",
            methodChoiceReason: "",
            derivationMarkdown: "The integral is ...",
            equations: [],
            sourceBlockIds: ["blk-busy"],
            runIds: ["run-failed", "run-lost"],
            hydratedRuns: [
              {
                runId: "run-failed",
                title: "run-failed",
                operation: "integrate",
                status: "error",
                error: "x is not declared",
              },
            ],
          },
        ],
      },
    });
    const inline = page.locator(".inline-sci-card");
    await inline.getByText("失败", { exact: true }).waitFor();
    await inline.getByText("x is not declared").waitFor();
    await page
      .getByTestId("inline-solve-report-card")
      .getByRole("button", { name: "查看报告" })
      .click();
    const step = page.getByTestId("sci-report-panel").locator("article");
    await step.getByText("run-failed · 失败").waitFor();
    await step.getByText("run-lost · 记录缺失").waitFor();
    await step.getByText("未核对").waitFor();
    await step.locator("details summary").click();
    await step.getByText("x is not declared").waitFor();
    expect(errors).toEqual([]);
    await page.context().close();
  }, 30_000);
});
