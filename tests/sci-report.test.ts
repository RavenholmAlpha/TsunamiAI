import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveDockReveal } from "../src/renderer/dockOrchestrator.js";
import {
  DOCK_PANEL_ORDER,
  dockMaxWidth,
  dockPanelLabel,
} from "../src/renderer/rightDockState.js";
import {
  compileSolveReportToHtml,
  exportSolveReportHtml,
} from "../src/runtime/sci/sci-report-compiler.js";
import {
  createGroundedSolveReport,
  extractSolveQueries,
  listSciReports,
  normalizeSciPlotSpec,
  readSciReport,
  reconcileSolveReportAfterRun,
  upsertSciReportStep,
} from "../src/runtime/sci/sci-report-store.js";
import type { SciRuntimeManager } from "../src/runtime/sci/sci-runtime.js";
import { createSciToolProvider } from "../src/runtime/sci/sci-tools.js";

const tempDirs: string[] = [];

function makeTempProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsunami-sci-report-"));
  tempDirs.push(dir);
  fs.mkdirSync(path.join(dir, "runs"), { recursive: true });
  fs.mkdirSync(path.join(dir, "work"), { recursive: true });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("TSUNAMI Sci Solve Report — Store, Hydration & Compiler", () => {
  it("extracts concrete + abstract queries and distinguishes solve vs review intent", () => {
    const solveQ = extractSolveQueries(
      "请结合知识库推导圆偏振单色场双涡旋微分散射速率，并用余弦角代换消去 1/Delta 可积奇点并数值积分绘出谐波谱。",
    );
    expect(solveQ.inferredMode).toBe("solve");
    expect(solveQ.rawQuery).toContain("双涡旋");
    expect(solveQ.abstractQuery).toContain("singularity");
    expect(solveQ.abstractQuery).toContain("integral");

    const reviewQ = extractSolveQueries("请对这份草稿做勘误与审稿检查推导错误");
    expect(reviewQ.inferredMode).toBe("review");
  });

  it("normalizes both canonical SciPlotSpec and Python emit_plot_spec {x, y} series", () => {
    const legacy = normalizeSciPlotSpec({
      title: "Harmonic Spectrum",
      x_label: "omega [m_e]",
      y_label: "dW/dw",
      series: [
        { name: "n=1", x: [0.5, 1.0, 2.0], y: [1e-12, 1e-8, 1e-6] },
        { name: "n=2", x: [0.5, 1.0, 2.0], y: [1e-18, 1e-14, 1e-10] },
      ],
    });
    expect(legacy).toBeDefined();
    expect(legacy?.xAxis?.label).toBe("omega [m_e]");
    expect(legacy?.yAxis?.label).toBe("dW/dw");
    // Spans > 4 decades with strictly positive data -> auto-inferred log scale
    expect(legacy?.yAxis?.scale).toBe("log");
    expect(legacy?.series[0]?.data).toEqual([
      [0.5, 1e-12],
      [1.0, 1e-8],
      [2.0, 1e-6],
    ]);

    // Shared top-level `x` + camelCase xLabel/yLabel/xScale/yScale + LaTeX wrapper cleanup
    const sharedX = normalizeSciPlotSpec({
      title: "Exact Jacobian: $p_\\perp dp_\\perp/\\Delta = 2\\,d\\chi$",
      type: "line",
      xScale: "log",
      yScale: "log",
      xLabel: "$\\chi$",
      yLabel: "|I_N - I_exact|",
      x: [8, 16, 32],
      series: [{ name: "p_perp-form", y: [9e-2, 4.6e-2, 2.3e-2] }],
    });
    expect(sharedX).toBeDefined();
    expect(sharedX?.title).toContain("p⊥");
    expect(sharedX?.title).toContain("Δ");
    expect(sharedX?.title).not.toContain("$");
    expect(sharedX?.xAxis?.label).toBe("χ");
    expect(sharedX?.xAxis?.scale).toBe("log");
    expect(sharedX?.yAxis?.scale).toBe("log");
    expect(sharedX?.series[0]?.data).toEqual([
      [8, 9e-2],
      [16, 4.6e-2],
      [32, 2.3e-2],
    ]);
  });

  it("filters internal KB convention metadata and cleans display-math Channel A excerpts", () => {
    const projectRoot = makeTempProject();
    const grounded = createGroundedSolveReport({
      projectRoot,
      projectId: "proj_clean",
      sessionId: "sess_clean",
      prompt: "推导横动量三角形积分雅可比",
      routeResult: {
        channels: {
          channel_a_relevance: [
            {
              block_id: "blk_clean",
              document_id: "vortex-ncs-2026",
              title: "Two-Vortex NCS",
              text: "$$\n\\begin{aligned}\n\\mathcal{F}(p_z) &= \\int p_\\perp dp_\\perp \\frac{1}{\\Delta} f(p_\\perp)\n\\end{aligned}\n\\tag{29}\n$$",
              conventions: {
                schema_version: 1,
                document_id: "vortex-ncs-2026",
                status: "extracted_unverified",
                natural_units: false,
                metric_signature: null,
                anchor_block_ids: [],
                coordinates: ["cylindrical_vortex"],
                dimensionless_parameters: ["chi", "xi"],
              },
            },
          ],
        },
      },
    });
    const convNames = grounded.goal.conventions.map((c) => c.name);
    expect(convNames).toEqual(["coordinates", "dimensionless_parameters"]);
    expect(grounded.goal.conventions[0]?.value).toBe("cylindrical_vortex");
    expect(grounded.goal.conventions[1]?.value).toBe("chi, xi");
    expect(grounded.knowledgeRoute.channelA[0]?.excerpt).not.toContain(
      "\\begin{aligned}",
    );
    expect(grounded.knowledgeRoute.channelA[0]?.excerpt).not.toContain("$$");
    expect(grounded.knowledgeRoute.channelA[0]?.excerpt).toContain("p⊥");
  });

  it("grounds Phase 0 three-channel routing, hydrates exec(open(...)) scripts & plots, and compiles offline standalone HTML", () => {
    const projectRoot = makeTempProject();

    // Seed a real work script, static 1x1 PNG artifact, and run JSON
    const scriptRel = "work/demo_solve.py";
    fs.writeFileSync(
      path.join(projectRoot, scriptRel),
      "import numpy as np\nprint('GL(192x384) rel.err = 1.55e-14')\n",
      "utf8",
    );
    const pngRel = "runs/artifacts/run_demo_01/spectrum.png";
    fs.mkdirSync(path.dirname(path.join(projectRoot, pngRel)), {
      recursive: true,
    });
    // Minimal valid 1x1 PNG bytes
    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    fs.writeFileSync(path.join(projectRoot, pngRel), tinyPng);

    fs.writeFileSync(
      path.join(projectRoot, "runs", "run_demo_01.json"),
      JSON.stringify({
        run_id: "run_demo_01",
        scientific_status: "computed_not_independently_validated",
        task: {
          operation: "run_scientific_script",
          title: "Numerical harmonic spectrum",
          code: `exec(open('${scriptRel}').read())`,
        },
        result: {
          status: "success",
          operation: "run_scientific_script",
          stdout: "GL(192x384) rel.err = 1.55e-14\n",
          image_artifacts: [pngRel],
          plot_specs: [
            {
              title: "Vortex NCS Spectrum",
              x_label: "omega [m_e]",
              y_label: "dW/(dw dtheta)",
              series: [
                { name: "n=1", x: [0.5, 1.5, 3.0], y: [1e-11, 1e-8, 1e-6] },
              ],
            },
          ],
        },
      }),
      "utf8",
    );

    const grounded = createGroundedSolveReport({
      projectRoot,
      projectId: "proj_test",
      sessionId: "sess_test",
      runId: "host_run_1",
      prompt: "推导双涡旋微分散射速率并消去 1/Delta 可积奇点，绘出谐波谱。",
      durationMs: 320,
      routeResult: {
        channels: {
          channel_a_relevance: [
            {
              block_id: "blk_001",
              document_id: "vortex-ncs-2026",
              title: "Two-Vortex NCS",
              page_index_1based: 3,
              text: "Azimuthal integral J = 1/(2 Delta) sum F",
              conventions: { units: "natural (m_e=1)", k_minus: "2 omega_L" },
            },
          ],
          channel_m_framework: [
            {
              card_id: "mc_m1",
              title: "Tight-Envelope Validity",
              validity_regime: "Requires 1/sigma_perp << kappa'",
            },
          ],
          channel_b_inspiration: [
            {
              card_id: "mc_b1",
              title: "Cosine Angle Singularity Removal",
              mathematical_form: "Integral with 1/Delta(p_perp, k', k_gamma)",
              core_obstacle: "Square-root endpoint singularity",
              transformation_effect: "Jacobian cancels Delta exactly: 2 dchi",
            },
          ],
        },
      },
    });

    expect(grounded.knowledgeRoute.status).toBe("grounded");
    expect(grounded.knowledgeRoute.channelA).toHaveLength(1);
    expect(grounded.knowledgeRoute.channelM).toHaveLength(1);
    expect(grounded.knowledgeRoute.channelB).toHaveLength(1);
    expect(grounded.goal.conventions.length).toBeGreaterThanOrEqual(2);

    const withStep = upsertSciReportStep(projectRoot, grounded.reportId, {
      stepId: "step-001",
      title: "余弦角代换正则化与数值积分",
      originKind: "ai_draft",
      derivationStatus: "supported_under_assumptions",
      methodChoiceReason: "采纳 Channel B 方法卡避免 1/Delta^2 发散",
      derivationMarkdown: "利用余弦角代换得到光滑积分 $\\chi \\in [0, \\pi]$。",
      equations: [
        {
          label: "(1)",
          latex: "\\frac{p_\\perp dp_\\perp}{\\Delta} = 2\\,d\\chi",
        },
      ],
      runIds: ["run_demo_01"],
      sourceBlockIds: ["blk_001"],
    });

    const step = withStep.steps[0]!;
    expect(step.hydratedRuns).toHaveLength(1);
    expect(step.hydratedRuns![0]!.code).toContain("import numpy as np");
    expect(step.figures).toHaveLength(1);
    expect(step.figures![0]!.plotSpec?.series[0]?.name).toBe("n=1");
    expect(step.figures![0]!.staticImagePath).toBe(pngRel);

    const exported = exportSolveReportHtml(projectRoot, withStep);
    expect(exported.ok).toBe(true);
    expect(fs.existsSync(exported.absolutePath)).toBe(true);
    const html =
      exported.html ?? compileSolveReportToHtml(projectRoot, withStep);

    // Zero external CDN links — 100% self-contained offline artifact
    expect(html).not.toMatch(/https?:\/\/(cdn|unpkg|jsdelivr|cdnjs)/i);
    expect(html).toContain("data:font/woff2;base64,");
    expect(html).toContain("data:image/png;base64,");
    expect(html).toContain("katex-html");
    expect(html).toContain("@media print");
    expect(html).toContain("themeToggle");
    expect(html).toContain("GL(192x384) rel.err = 1.55e-14");

    const listed = listSciReports(projectRoot);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.exportedHtmlPath).toBeTruthy();
  });

  it("executes MCP sci_report_init -> upsert_step -> finalize end-to-end and reconciles fallback runs", async () => {
    const projectRoot = makeTempProject();
    const events: Array<{ type: string; payload: Record<string, unknown> }> =
      [];
    const fakeSci = {} as unknown as SciRuntimeManager;

    const provider = createSciToolProvider(fakeSci, {
      projectId: "proj_mcp",
      projectRoot,
      sessionId: "sess_mcp",
      runId: "run_mcp_1",
      tier: "full",
      onEvent: (type, payload) => events.push({ type, payload }),
    });

    const tools = await provider.listTools();
    const toolNames = tools.map((t) => t.name);
    expect(toolNames).toContain("sci_report_init");
    expect(toolNames).toContain("sci_report_upsert_step");
    expect(toolNames).toContain("sci_report_finalize");

    const initRes = (await provider.callTool("sci_report_init", {
      title: "Mathieu Eigenvalue Perturbation",
      question: "Compute characteristic value a_0(q) to O(q^4).",
      conventions: [{ name: "ODE", value: "y'' + (a - 2q cos 2x)y = 0" }],
    })) as { structuredContent: { report_id: string } };
    const initData = initRes.structuredContent;
    expect(initData.report_id).toMatch(/^rep_/);

    await provider.callTool("sci_report_upsert_step", {
      step_id: "step-001",
      title: "Perturbation Expansion",
      method_choice_reason:
        "Poincare-Lindstedt expansion eliminates secular terms.",
      equations: [
        { latex: "a_0(q) = -\\frac{1}{2}q^2 + \\frac{7}{128}q^4 + O(q^6)" },
      ],
      derivation_status: "supported_under_assumptions",
    });

    await provider.callTool("sci_report_finalize", {
      final_answer_bullets: ["a_0(q) matches Hill determinant to 14 digits."],
      final_formula_latex: "a_0(q) = -\\frac{q^2}{2} + \\frac{7 q^4}{128}",
      failed_routes: ["Naive truncated Fourier basis N=4 failed at q=5."],
      candidate_method_card: {
        mathematical_form: "Periodic Hill ODE eigenvalue",
        core_obstacle: "Secular divergence in naive expansion",
        transformation_effect:
          "Lindstedt frequency shift yields exact rational series",
        validity_regime: "|q| < 1 convergence radius",
      },
    });

    const loaded = readSciReport(projectRoot, initData.report_id);
    expect(loaded?.status).toBe("completed");
    expect(loaded?.steps).toHaveLength(1);
    expect(loaded?.summary.failedRoutes).toHaveLength(1);
    expect(loaded?.summary.candidateMethodCard?.mathematicalForm).toContain(
      "Hill ODE",
    );
    expect(events.filter((e) => e.type === "sci.report.updated")).toHaveLength(
      3,
    );

    // Also test safety-net reconciliation for an unfinalized grounded report
    const unfinalized = createGroundedSolveReport({
      projectRoot,
      projectId: "proj_mcp",
      sessionId: "sess_fallback",
      prompt: "Integrate exp(-x^2) on R",
    });
    const reconciled = reconcileSolveReportAfterRun(
      projectRoot,
      unfinalized.reportId,
      {
        finalText:
          "Using polar coordinates:\n$$\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}$$\nVerified analytically.",
        executedRunIds: [],
      },
    );
    expect(reconciled?.status).toBe("completed");
    expect(reconciled?.steps).toHaveLength(1);
    expect(reconciled?.steps[0]!.equations[0]!.latex).toContain("\\sqrt{\\pi}");
  });

  it("integrates report panel into RightDock ordering and DockOrchestrator auto-reveal", () => {
    expect(DOCK_PANEL_ORDER).toContain("report");
    expect(dockMaxWidth("report")).toBe(1280);
    expect(dockPanelLabel("report", "zh-CN")).toBe("解题报告");
    expect(dockPanelLabel("report", "en-US")).toBe("Solve Report");

    const decision = resolveDockReveal(
      {
        eventId: "ev_1",
        sequence: 1,
        schemaVersion: 1,
        type: "sci.report.updated",
        timestamp: new Date().toISOString(),
        projectId: "p1",
        sessionId: "s1",
        payload: { reportId: "rep_123", status: "completed" },
      },
      { activeProjectId: "p1", activeSessionId: "s1" },
    );
    expect(decision?.panel).toBe("report");
    expect(decision?.autoOpen).toBe(true);
    expect(decision?.focusReportId).toBe("rep_123");
  });
});
