import type { AddressInfo } from "node:net";
import { type Browser, chromium, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppSnapshot } from "../src/shared/contracts.js";
import type { SciSolveReport } from "../src/shared/sci-report-contracts.js";

function installSolveModeFixture(config: { theme: "light" | "dark" }) {
  const listeners = new Set<(event: unknown) => void>();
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
  };

  const listItems = () => [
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
      {
        id: "s1",
        projectId: "p1",
        title: "双涡旋 NCS 散射谱求解",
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
      language: "zh-CN",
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
      emit: (event: unknown) => {
        for (const l of listeners) l(event);
      },
    },
    tsunami: {
      platform: "win32",
      request: async (method: string, params: Record<string, unknown> = {}) => {
        requests.push({ method, params });
        if (method === "snapshot") return structuredClone(snapshot);
        if (method === "listSessionMessages")
          return { items: structuredClone(messages), hasMore: false };
        if (method === "listInteractions") return { questions: [], plan: null };
        if (method === "getContextReport")
          return { measured: false, totalTokens: 0, categories: [] };
        if (method === "oauthStatus")
          return { available: false, authorized: false, state: "unavailable" };
        if (method === "sciReportsList") return { reports: listItems() };
        if (method === "sciReportRead")
          return { report: structuredClone(report) };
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
        if (method === "sciDocuments") return { documents: [] };
        if (method === "sciCards") return { cards: [] };
        if (method === "sciRadarList") return { entries: [] };
        if (method === "sciRuns") return { runs: [] };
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
      exportReportHtmlDialog: async () => ({
        ok: true,
        path: "D:/antiproject/research/vortex_ncs_solution.html",
      }),
      exportReportPdf: async () => ({
        ok: true,
        path: "D:/antiproject/research/vortex_ncs_solution.pdf",
      }),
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
    viewport = { width: 1440, height: 900 },
  ): Promise<{ page: Page; errors: string[] }> {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.addInitScript(installSolveModeFixture, { theme });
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
    expect(panelText).toContain("FAILED ROUTES & VALIDITY BOUNDARIES");
    expect(panelText).toContain("EXECUTIVE SOLUTION SUMMARY");

    if (process.env.CAPTURE_SOLVE_SCREENSHOTS) {
      await page.screenshot({
        path: `${process.env.CAPTURE_SOLVE_SCREENSHOTS}/live_solve_light.png`,
      });
    }

    // 4. Promote 4-tuple candidate MethodCard to knowledge base
    const promoteBtn = reportPanel.getByRole("button", {
      name: /沉淀四元方法卡/,
    });
    await promoteBtn.click();
    await reportPanel
      .locator(".sci-meta-tag", { hasText: "PROMOTED · mc_promoted_01" })
      .waitFor({ state: "visible", timeout: 10_000 });

    // 5. Enter Wide Reading Monograph Mode (3-column TOC + Body + Verbatim Anchor Inspector)
    await reportPanel.getByRole("button", { name: /宽屏阅读/ }).click();
    await reportPanel.locator(".sci-report-toc").waitFor({ state: "visible" });
    await reportPanel
      .locator(".sci-report-inspector")
      .waitFor({ state: "visible" });
    await reportPanel
      .locator(".sci-insp-excerpt", { hasText: "Azimuthal integral J" })
      .waitFor({ state: "visible", timeout: 10_000 });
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
});
