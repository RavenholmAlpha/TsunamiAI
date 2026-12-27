import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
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
import { renderInlineMath } from "../src/shared/sci-inline-math.js";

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
    expect(grounded.knowledgeRoute.channelA[0]?.conventions).toBe(
      "coordinates: cylindrical_vortex · dimensionless_parameters: chi, xi",
    );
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
    const html = fs.readFileSync(exported.absolutePath, "utf8");
    expect(Buffer.byteLength(html)).toBe(exported.bytes);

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
    expect(reconciled?.status).toBe("unfinished");
    expect(reconciled?.steps).toHaveLength(1);
    // The formula stays in the text, where the model wrote it, and is not shown again below.
    expect(reconciled?.steps[0]!.derivationMarkdown).toContain("\\sqrt{\\pi}");
    expect(reconciled?.steps[0]!.equations).toEqual([]);
  });

  /** A report with a formula in every short field, written through the tools of the model. */
  async function reportWithFormulas(extra = "") {
    const projectRoot = makeTempProject();
    const provider = createSciToolProvider({} as unknown as SciRuntimeManager, {
      projectId: "proj_tex",
      projectRoot,
      sessionId: "sess_tex",
      runId: "run_tex",
      tier: "full",
    });
    const init = (await provider.callTool("sci_report_init", {
      title: `圆偏振场中 $\\xi\\sim1$ 的辐射概率${extra}`,
      question: `求 $W_n$。${extra}`,
      known_conditions: [`强度参数 $\\xi = eE/(m\\omega)$${extra}`],
      conventions: [
        { name: `单位制${extra}`, value: "$\\hbar=c=1$" },
        { name: "度规", value: "$g_{\\mu\\nu}=\\mathrm{diag}(1,-1,-1,-1)$" },
      ],
      assumptions_and_scope: ["单色近似 $\\tau\\to\\infty$"],
    })) as { structuredContent: { report_id: string } };
    await provider.callTool("sci_report_upsert_step", {
      step_id: "step-001",
      title: `Volkov 态与 $S$ 矩阵元${extra}`,
      method_choice_reason: `标准做法。${extra}`,
      derivation_markdown: `见下表。${extra}`,
      equations: [
        {
          label: `(1) $n\\ge1$${extra}`,
          latex: "S_{fi}=\\sum_n M_n",
          note: `$a_0\\gg1$ 时成立${extra}`,
        },
      ],
      tables: [
        {
          title: "谐波 $n$ 的概率",
          headers: ["$n$", "$W_n$", "eV"],
          rows: [["1", `$3.4\\times10^{-1}$${extra}`, "2*x*y < 1"]],
        },
      ],
      figures: [{ title: "谱 $dW/d\\omega$", caption: "取 $\\xi=1$" }],
      review_diff: {
        label: "式 $(3)$",
        original_latex: "a",
        corrected_latex: "b",
        note: "漏了因子 $1/2$",
      },
    });
    await provider.callTool("sci_report_finalize", {
      final_answer_bullets: [`$W_1=0.34$${extra}`],
      independent_checks: [
        {
          kind: "极限 $\\xi\\to0$",
          status: "pass",
          detail: "回到 $\\sigma_T$",
        },
      ],
      failed_routes: [`直接鞍点法在 $\\xi\\sim1$ 失效${extra}`],
      open_questions: ["$n\\gg1$ 的渐近式"],
      candidate_method_card: {
        mathematical_form: "含 $J_n(z)$ 的求和",
        core_obstacle: "$z\\to n$ 处收敛慢",
        transformation_effect: "换成 $\\mathrm{Ai}$",
        validity_regime: `$n\\gg1$${extra}`,
      },
    });
    const report = readSciReport(projectRoot, init.structuredContent.report_id);
    if (!report) throw new Error("the report was not stored");
    report.knowledgeRoute = {
      ...report.knowledgeRoute,
      channelA: [
        {
          blockId: "b1",
          documentId: "d1",
          title: `$\\gamma$ 射线${extra}`,
          excerpt: "",
        },
      ],
      channelM: [
        {
          title: `规范 $A^-=0$${extra}`,
          validityRegime: `$\\eta\\ll1$${extra}`,
          conventions: `度规 $(+,-,-,-)$${extra}`,
        },
      ],
      channelB: [
        {
          cardId: "c1",
          title: `鞍点 $s_*$${extra}`,
          mathematicalForm: "",
          coreObstacle: "",
          transformationEffect: `换成 $K_{1/3}$${extra}`,
        },
      ],
    };
    return { projectRoot, report };
  }

  /** The page without its styles and scripts. */
  const visible = (html: string) =>
    html
      .slice(html.indexOf("<body>"))
      .replace(/<(script|style)[\s\S]*?<\/\1>/g, "");

  it("renders the formulas of every field that the model wrote in the export", async () => {
    const { projectRoot, report } = await reportWithFormulas();
    const html = compileSolveReportToHtml(projectRoot, report);
    const page = visible(html);
    expect(page).not.toContain("$");
    for (const tex of [
      "\\xi = eE/(m\\omega)",
      "\\hbar=c=1",
      "g_{\\mu\\nu}=\\mathrm{diag}(1,-1,-1,-1)",
      "\\tau\\to\\infty",
      "W_n",
      "n\\ge1",
      "a_0\\gg1",
      "3.4\\times10^{-1}",
      "dW/d\\omega",
      "\\xi=1",
      "(3)",
      "1/2",
      "\\xi\\to0",
      "\\sigma_T",
      "n\\gg1",
      "J_n(z)",
      "z\\to n",
      "\\mathrm{Ai}",
      "\\gamma",
      "A^-=0",
      "\\eta\\ll1",
      "(+,-,-,-)",
      "s_*",
      "K_{1/3}",
    ])
      expect(page).toContain(
        `<annotation encoding="application/x-tex">${tex}</annotation>`,
      );
    // The title is in the heading, that of the step also whole in the outline.
    expect(page).toMatch(/<h1 class="paper-title">[^<]*<span class="katex">/);
    expect(page.match(/Volkov 态与 <span class="katex">/g)).toHaveLength(2);
    // A head "$n$" must not become "N", nor "eV" "EV".
    expect(page).toContain('<th><span class="katex">');
    expect(html).not.toMatch(/\.data-table th[^}]*text-transform/);
    // What is not a formula stays as it was written.
    expect(page).toContain("<td>2*x*y &lt; 1</td>");
  });

  it("takes for a formula only what is written as one", () => {
    const render = (text: string) =>
      renderInlineMath(text, (tex) => `[${tex}]`);
    expect(render("$a$ 与 \\(b\\)，$$c$$，\\[d\\]")).toBe(
      "[a] 与 [b]，[c]，[d]",
    );
    // A number alone is a formula as well, an amount of money is not.
    expect(render("$1$, $0.5$, 值为 $0.5$, $\\chi_e$=$1$")).toBe(
      "[1], [0.5], 值为 [0.5], [\\chi_e]=[1]",
    );
    expect(render("$5 and $6, $1,000 to $2,000; x < 1 & y")).toBe(
      "$5 and $6, $1,000 to $2,000; x &lt; 1 &amp; y",
    );
    expect(render("half a formula $\\xi")).toBe("half a formula $\\xi");
    // Some models leave blanks beside the dollar signs.
    expect(render("参数 $ \\xi_0 $ 与 $ a_0 $")).toBe("参数 [\\xi_0] 与 [a_0]");
    const money =
      "$ 5 and $ 6, 5 $ or $ 6, a $ b $ c, $ HOME; 5$, 6$ or 7$; 100$/h, 200$/h (5$) (6$)";
    expect(render(money)).toBe(money);
    expect(render("10$^{-3}$, 5$\\,\\mu$m, 2$x$")).toBe(
      "10[^{-3}], 5[\\,\\mu]m, 2[x]",
    );
  });

  it("reads the formulas of prose as those of short fields in the export", async () => {
    const { projectRoot, report } = await reportWithFormulas(
      " 取 $\\chi_e$=$1$；costs $5 and $6, $1,000 to $2,000",
    );
    const page = visible(compileSolveReportToHtml(projectRoot, report));
    const count = (text: string) => page.split(text).length - 1;
    // Wherever the model wrote it: 11 short fields, 4 fields of prose and 6 of the evidence.
    expect(
      count('<annotation encoding="application/x-tex">1</annotation>'),
    ).toBe(21);
    expect(count("costs $5 and $6, $1,000 to $2,000")).toBe(21);
  });

  it("keeps the code of a derivation as the model wrote it in the export", async () => {
    const { projectRoot, report } = await reportWithFormulas();
    const [step] = report.steps;
    if (!step) throw new Error("the step was not stored");
    const page = visible(
      compileSolveReportToHtml(projectRoot, {
        ...report,
        steps: [
          {
            ...step,
            derivationMarkdown: [
              "取 $\\xi=2$，画图：",
              "```python",
              'ax.set_xlabel("$\\\\omega/\\\\omega_1$")  # $a$',
              "```",
              "行内的 `$\\chi_e$` 也是代码。",
            ].join("\n"),
            equations: [{ latex: "$$ \\slashed{p}u=mu \\label{eq:dirac} $$" }],
          },
        ],
      }),
    );
    expect(page).toContain(
      "ax.set_xlabel(&quot;$\\\\omega/\\\\omega_1$&quot;)  # $a$\n</code>",
    );
    expect(page).toContain("<code>$\\chi_e$</code>");
    expect(page).toContain(
      '<annotation encoding="application/x-tex">\\xi=2</annotation>',
    );
    expect(page).toContain(
      '<annotation encoding="application/x-tex">\\slashed{p}u=mu</annotation>',
    );
    expect(page).not.toContain("#cc0000");
  });

  it("keeps HTML and scripts that the model wrote out of the export", async () => {
    // The exported file is opened in a browser, where nothing else would stop them.
    const { projectRoot, report } = await reportWithFormulas(
      ` <img src=x onerror="pwned()"><script>pwned()</script> [<i onclick="pwned()">a</i>](javascript:pwned()) ![remote](https://tracker.example/p.png) [paper](https://arxiv.org/abs/1)`,
    );
    const html = compileSolveReportToHtml(projectRoot, report);
    const page = visible(html);
    for (const markup of ["<img", "<i onclick", 'href="javascript'])
      expect(page).not.toContain(markup);
    // The script of the page itself is the only one.
    expect(html.match(/<script/gi)).toHaveLength(1);
    // Short fields and prose alike show it as the text it is; a web link of prose stays
    // one, and an image is the link to it.
    expect(page.split("&lt;img src=x onerror=").length - 1).toBe(21);
    for (const link of [
      '<a href="https://arxiv.org/abs/1">paper</a>',
      '<a href="https://tracker.example/p.png">remote</a>',
    ])
      expect(page.split(link)).toHaveLength(5);
  });

  it("calls a method card a candidate until it is stored, in Chinese like the rest of the export", async () => {
    const { projectRoot, report } = await reportWithFormulas();
    const candidate = visible(compileSolveReportToHtml(projectRoot, report));
    expect(candidate).toContain("候选四元方法卡（尚未写入知识库）");
    expect(candidate).toContain("失败路线与适用边界");
    expect(candidate).toContain("最终解答摘要");
    for (const field of ["数学形式", "核心卡点", "化简效果", "适用范围"])
      expect(candidate).toContain(`<strong>${field}：</strong>`);
    expect(candidate).not.toMatch(
      /DISTILLED|已写入知识库|FAILED ROUTES|EXECUTIVE SOLUTION/,
    );
    const stored = visible(
      compileSolveReportToHtml(projectRoot, {
        ...report,
        summary: { ...report.summary, promotedCardId: "mc_stored_01" },
      }),
    );
    expect(stored).toContain("四元方法卡 · 已写入知识库（mc_stored_01）");
    expect(stored).not.toContain("候选");
  });

  it("says in the export which English words found nothing in the library", async () => {
    const { projectRoot, report } = await reportWithFormulas();
    const html = compileSolveReportToHtml(projectRoot, {
      ...report,
      knowledgeRoute: {
        ...report.knowledgeRoute,
        status: "empty",
        channelA: [],
        channelM: [],
        channelB: [],
        translatedTerms: [{ source: "光子", target: "photon" }],
      },
    });
    expect(visible(html)).toContain(
      "文献库中没有找到相关条目（已同时用英文检索：光子 = photon）。",
    );
  });

  it("draws the charts of the export in a browser and prints them as wide as the paper", async () => {
    const projectRoot = makeTempProject();
    fs.writeFileSync(
      path.join(projectRoot, "runs", "both.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"/>',
    );
    const plotSpec = {
      chartType: "line" as const,
      xAxis: { label: "x", scale: "value" as const },
      yAxis: { label: "y", scale: "value" as const },
      series: [
        {
          name: "a",
          data: [
            [0, 0],
            [1, 1],
          ] as [number, number][],
        },
      ],
    };
    const { reportId } = createGroundedSolveReport({
      projectRoot,
      projectId: "p1",
      sessionId: "s1",
      prompt: "Plot a line.",
    });
    const report = upsertSciReportStep(projectRoot, reportId, {
      stepId: "step-001",
      title: "Figures",
      originKind: "ai_draft",
      derivationStatus: "not_assessed",
      methodChoiceReason: "",
      derivationMarkdown: "See the figures.",
      equations: [],
      figures: [
        {
          figureId: "both",
          title: "Both",
          plotSpec: { ...plotSpec, title: "Both" },
          staticImagePath: "runs/both.svg",
        },
        {
          figureId: "chart",
          title: "Chart only",
          plotSpec: { ...plotSpec, title: "Chart only" },
        },
      ],
    });
    const { absolutePath } = exportSolveReportHtml(projectRoot, report);
    const url = pathToFileURL(absolutePath).href;
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.goto(url);
      const chart = page.locator("#fig-1 .chart-host svg");
      const picture = page.locator("#fig-1 img");
      const widths = () =>
        page
          .locator("#fig-1, #fig-2")
          .evaluateAll((figures) =>
            figures.map((figure) =>
              ["svg", ".chart-host"].map((part) =>
                Math.round(
                  figure.querySelector(part)!.getBoundingClientRect().width,
                ),
              ),
            ),
          );
      expect(await chart.isVisible()).toBe(true);
      expect(await picture.isVisible()).toBe(false);
      const onScreen = await widths();
      for (const [svg, host] of onScreen) expect(svg).toBe(host);
      // For the paper a chart is drawn as wide as its frame is there, and then as before.
      const printed = await page.evaluate(() => {
        window.dispatchEvent(new Event("beforeprint"));
        const svg = document.querySelector("#fig-2 .chart-host svg")!;
        const box = svg.getBoundingClientRect();
        const ends = [...svg.querySelectorAll("path, text")].map(
          (part) => part.getBoundingClientRect().right,
        );
        window.dispatchEvent(new Event("afterprint"));
        return {
          width: Math.round(box.width),
          whole: Math.max(...ends) <= box.right,
        };
      });
      expect(await widths()).toEqual(onScreen);

      // A chart that is not shown while the window changes fits when it comes back.
      await page.getByRole("button", { name: "HD Static" }).click();
      expect(await chart.isVisible()).toBe(false);
      expect(await picture.isVisible()).toBe(true);
      await page.setViewportSize({ width: 1000, height: 900 });
      await page.getByRole("button", { name: "Interactive" }).click();
      expect(await picture.isVisible()).toBe(false);
      const [narrower] = await widths();
      expect(narrower![0]).toBe(narrower![1]);
      expect(narrower![0]).toBeGreaterThan(300);

      // The pictures of a script need not be those of its charts, so the chart is printed.
      await page.emulateMedia({ media: "print" });
      expect(await chart.isVisible()).toBe(true);
      expect(await picture.isVisible()).toBe(false);
      await page.setViewportSize({ width: 680, height: 900 });
      const frame = await page.locator("#fig-2 .chart-host").boundingBox();
      expect(printed).toEqual({
        width: Math.round(frame!.width),
        whole: true,
      });
      expect(printed.width).toBeLessThan(onScreen[1]![0]!);
    } finally {
      await browser.close();
    }
  }, 60_000);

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
  });
});
