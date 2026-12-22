import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { SCI_SYSTEM_GUIDANCE } from "../src/runtime/sci/sci-policy.js";
import { compileSolveReportToHtml } from "../src/runtime/sci/sci-report-compiler.js";
import {
  branchSessionReport,
  continueSolveReport,
  createGroundedSolveReport,
  endSolveReport,
  extractSolveQueries,
  formatAutoGroundPromptContext,
  formatPhase0RoutePromptContext,
  latestSessionReport,
  listSciReports,
  readSciReport,
  reconcileSolveReportAfterRun,
  reportForWindow,
  reportJsonPath,
  type SciRouteOutcome,
  saveSciReport,
} from "../src/runtime/sci/sci-report-store.js";
import { SciRuntimeManager } from "../src/runtime/sci/sci-runtime.js";
import { createSciToolProvider } from "../src/runtime/sci/sci-tools.js";
import { buildSystemPrompt } from "../src/runtime/system-prompt.js";
import type { SciSolveReport } from "../src/shared/sci-report-contracts.js";

type Params = Record<string, unknown>;
interface Schema {
  properties?: Record<string, Schema>;
  items?: Schema;
}
interface ToolReply {
  content: Array<{ type: string; text?: string }>;
  structuredContent: any;
  isError?: boolean;
}

let projectRoot: string;
beforeEach(async () => {
  projectRoot = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "ts-report-")),
  );
});
afterEach(() => fs.rm(projectRoot, { recursive: true, force: true }));

/** The tools of a run in which a report is open, over a kernel that answers with what answer returns. */
function openReport(
  answer: (method: string, params: Params) => unknown = () => ({}),
  kernel = {
    call: async (method: string, params: Params) => answer(method, params),
  } as unknown as SciRuntimeManager,
) {
  const report = createGroundedSolveReport({
    projectRoot,
    projectId: "project",
    sessionId: "session",
    runId: "run",
    prompt: "谐振子基态的能量和波函数",
  });
  const tools = createSciToolProvider(kernel, {
    projectId: "project",
    projectRoot,
    sessionId: "session",
    runId: "run",
    tier: "full",
    activeReportId: report.reportId,
  });
  return {
    report,
    tools,
    use: (name: string, args: Params = {}) =>
      tools.callTool(name, args) as Promise<ToolReply>,
    stored: () => readSciReport(projectRoot, report.reportId)!,
  };
}

describe("the parameters of the report tools", () => {
  test("are the ones that the prompts and descriptions name", async () => {
    const { report, tools } = openReport();
    const specs = await tools.listTools();
    const names = new Set(specs.map((spec) => spec.name));
    const parameters = new Set<string>();
    const collect = ({ properties = {}, items }: Schema) => {
      for (const [name, schema] of Object.entries(properties)) {
        parameters.add(name);
        collect(schema);
      }
      if (items) collect(items);
    };
    for (const spec of specs) collect(spec.parameters as Schema);

    const texts = [
      formatPhase0RoutePromptContext(report),
      buildSystemPrompt({ cwd: "/project", mode: "solve" }),
      SCI_SYSTEM_GUIDANCE,
      await fs.readFile("skills/sci-research/SKILL.md", "utf8"),
      await fs.readFile("skills/sci-latex-reporting/SKILL.md", "utf8"),
      ...specs.map((spec) => spec.description),
    ];
    // In a call such as sci_show(block_id) every name is a parameter of that tool.
    for (const [, tool, list] of texts
      .join("\n")
      .matchAll(/\b(sci_[a-z_]+)\(([^)]*)\)/g)) {
      const spec = specs.find(({ name }) => name === tool);
      const known = Object.keys((spec?.parameters as Schema).properties ?? {});
      for (const part of String(list).split(","))
        for (const [name] of part
          .split("=")[0]!
          .matchAll(/[A-Za-z][A-Za-z0-9_]*/g))
          expect(known, `${tool}(${list})`).toContain(name);
    }
    // Elsewhere a name in snake_case or camelCase is a tool, a parameter or one of these.
    const others = new Set([
      ..."emit_plot_spec save_figure run_id job_id next_offset plot_spec".split(
        " ",
      ),
      ..."plot_specs ode_solve param_sweep parse_quality".split(" "),
    ]);
    for (const line of texts.join("\n").split("\n")) {
      if (!/sci_report_/.test(line)) continue;
      for (const [name] of line.matchAll(
        /\b(?:[a-z]+(?:_[a-z]+)+|[a-z]+(?:[A-Z][a-z]+)+)\b/g,
      ))
        expect(
          names.has(name) || parameters.has(name) || others.has(name),
          `"${name}" in: ${line}`,
        ).toBe(true);
    }
  });

  test("an unknown one stores nothing and is answered with the accepted ones", async () => {
    const { use, stored, report } = openReport();
    await expect(
      use("sci_report_init", {
        title: "NCS",
        goal: { question: "W?" },
        conventions: [{ name: "metric", sign: "+---" }],
      }),
    ).rejects.toThrow(
      /unknown: goal.*accepted:.*target_expression.*conventions\[0\].*unknown: sign.*missing: value/s,
    );
    expect(stored()).toEqual(readSciReport(projectRoot, report.reportId));
    expect(stored().title).toBe(report.title);

    await expect(
      use("sci_report_upsert_step", {
        step_id: "step-001",
        title: "Phase integral",
        method_choice_reason: "Stationary phase",
        text: "The integral is ...",
      }),
    ).rejects.toThrow(/unknown: text.*derivation_markdown/s);
    await expect(
      use("sci_report_finalize", { summary: { finalAnswerBullets: ["W"] } }),
    ).rejects.toThrow(/unknown: summary.*missing: final_answer_bullets/s);
    expect(stored().steps).toEqual([]);
    expect(stored().status).toBe("grounding");
  });

  test("are accepted in the spelling of the stored report", async () => {
    const { use, stored } = openReport();
    await use("sci_report_init", {
      title: "NCS",
      targetExpression: "W",
      knownConditions: ["a_0 = 1"],
    });
    await use("sci_report_upsert_step", {
      stepId: "step-001",
      title: "Phase integral",
      methodChoiceReason: "Stationary phase",
      derivationMarkdown: "The integral is ...",
      reviewDiff: { originalLatex: "a", correctedLatex: "b", note: "sign" },
      // The Engine turns numbers into text only under the names of the schema.
      tables: [{ title: "Harmonics", headers: ["n", "W"], rows: [[1, 0.34]] }],
    });
    await use("sci_report_finalize", { finalAnswerBullets: ["W = 1"] });
    expect(stored()).toMatchObject({
      status: "completed",
      goal: { targetExpression: "W", knownConditions: ["a_0 = 1"] },
      steps: [
        {
          stepId: "step-001",
          methodChoiceReason: "Stationary phase",
          derivationMarkdown: "The integral is ...",
          reviewDiff: { originalLatex: "a", correctedLatex: "b" },
          tables: [{ rows: [["1", "0.34"]] }],
        },
      ],
      summary: { finalAnswerBullets: ["W = 1"] },
    });
  });

  test("of the wrong type store nothing, in the spelling of the stored report too", async () => {
    const { use, stored } = openReport();
    const refusal = (name: string, args: Params) =>
      use(name, args).then(() => "stored", String);
    const step = {
      stepId: "step-001",
      title: "相位积分",
      methodChoiceReason: "r",
    };

    const first = await refusal("sci_report_upsert_step", {
      ...step,
      derivationMarkdown: "$a=b$",
      runIds: "run-1",
      sourceBlockIds: "blk-1",
      checksPerformed: ["检查一", "检查二"],
      derivationStatus: "verified",
      equations: ["a=b"],
    });
    expect(first).toContain("Nothing was stored");
    for (const problem of [
      "run_ids: must be an array",
      "source_block_ids: must be an array",
      "checks_performed: must be a string",
      "derivation_status: must be one of not_assessed, partially_checked",
      "equations[0]: must be an object",
    ])
      expect(first).toContain(problem);
    expect(
      await refusal("sci_report_upsert_step", {
        ...step,
        derivationMarkdown: ["第一行", "第二行"],
      }),
    ).toContain("derivation_markdown: must be a string");
    expect(
      await refusal("sci_report_init", {
        title: "NCS",
        knownConditions: "ξ=1，单色",
        new_report: "yes",
      }),
    ).toMatch(
      /known_conditions: must be an array.*new_report: must be a boolean/,
    );
    expect(
      await refusal("sci_report_finalize", {
        finalAnswerBullets: ["W"],
        independentChecks: [{ kind: "极限", status: "passed", detail: "ξ→0" }],
        failedRoutes: "鞍点法失效",
      }),
    ).toMatch(
      /independent_checks\[0\]\.status: must be one of pass, warning, fail, not_run.*failed_routes: must be an array/,
    );
    expect(
      await refusal("sci_report_finalize", { finalAnswerBullets: "一句话" }),
    ).toContain("Nothing was stored. Repeat sci_report_finalize");
    expect(stored().steps).toEqual([]);
    expect(stored().status).toBe("grounding");
  });

  test("a step that is given again keeps what the model leaves out", async () => {
    const { use, stored } = openReport();
    const step = {
      step_id: "step-001",
      title: "Phase integral",
      method_choice_reason: "Stationary phase",
    };
    await use("sci_report_upsert_step", {
      ...step,
      derivation_markdown: "The integral is ...",
      equations: [{ latex: "W" }],
    });
    await use("sci_report_upsert_step", {
      step_id: "step-001",
      checks_performed: "Compared with quadrature",
      equations: [],
    });
    expect(stored().steps).toMatchObject([
      {
        title: "Phase integral",
        methodChoiceReason: "Stationary phase",
        derivationMarkdown: "The integral is ...",
        checksPerformed: "Compared with quadrature",
        equations: [],
      },
    ]);
    // Only a new step needs them.
    await expect(
      use("sci_report_upsert_step", {
        step_id: "step-002",
        title: "Amplitude",
        derivation_markdown: "The amplitude is ...",
      }),
    ).rejects.toThrow(
      /Nothing was stored.*no step-002 yet.*needs method_choice_reason/,
    );
    expect(stored().steps).toHaveLength(1);
  });
});

test("the other tools say which parameters they ignored", async () => {
  const asked: Params[] = [];
  const { use } = openReport((_method, params) => {
    asked.push(params);
    return { status: "success", run_id: "r1" };
  });
  const { content, structuredContent } = await use("sci_compute", {
    task: { operation: "simplify", expression: "x" },
    source_blocks: ["b1"],
  });
  expect(JSON.parse(content[0]!.text!)).toEqual(structuredContent);
  expect(structuredContent).toMatchObject({
    status: "success",
    ignored_parameters: expect.stringMatching(
      /source_blocks.*task, timeout, async/,
    ),
  });
  const card = {
    mathematicalForm: "∫",
    core_obstacle: "oscillation",
    transformation_effect: "smooth",
  };
  const added = await use("sci_card_add", { card });
  expect(added.structuredContent).not.toHaveProperty("ignored_parameters");
  expect(asked.at(-1)).toMatchObject({ card: { mathematical_form: "∫" } });
});

test("no tool creates the project folder again once it has disappeared", async () => {
  const asked: string[] = [];
  const { use } = openReport((method) => {
    asked.push(method);
    return {};
  });
  await fs.rm(projectRoot, { recursive: true });
  for (const [name, args] of [
    ["sci_report_init", { title: "NCS" }],
    ["sci_runs_list", {}],
  ] as const)
    await expect(use(name, args)).rejects.toThrow(
      `The project folder is not there: ${projectRoot}`,
    );
  expect(asked).toEqual([]);
  await expect(fs.stat(projectRoot)).rejects.toThrow("ENOENT");
});

describe("the state of a report after its run", () => {
  const answer = "W = α/2.\n\n$$W = \\frac{\\alpha}{2}$$\n\nValid for ξ ≪ 1.";
  const step = {
    step_id: "step-001",
    title: "Phase integral",
    method_choice_reason: "Stationary phase",
  };
  const end = (reportId: string) =>
    reconcileSolveReportAfterRun(projectRoot, reportId, {
      finalText: answer,
      executedRunIds: [],
    })!;

  test("is completed only if the model finalized it", async () => {
    const { use, report } = openReport();
    await use("sci_report_upsert_step", {
      ...step,
      derivation_markdown: "The integral is ...",
    });
    await expect(
      use("sci_report_finalize", { final_answer_bullets: [] }),
    ).rejects.toThrow(/final_answer_bullets/);
    const unfinished = end(report.reportId);
    expect(unfinished.status).toBe("unfinished");
    expect(unfinished.steps).toHaveLength(1);
    expect(unfinished.summary.finalAnswerBullets).toEqual([answer]);

    const other = openReport();
    await other.use("sci_report_upsert_step", {
      ...step,
      derivation_markdown: "The integral is ...",
    });
    await other.use("sci_report_finalize", { final_answer_bullets: ["W"] });
    const completed = end(other.report.reportId);
    expect(completed.status).toBe("completed");
    expect(completed.summary.finalAnswerBullets).toEqual(["W"]);
  });

  test("is in progress again while a later run works on it that names it", async () => {
    const later = createSciToolProvider(
      { call: async () => ({}) } as unknown as SciRuntimeManager,
      {
        projectId: "project",
        projectRoot,
        sessionId: "another session",
        runId: "run-2",
        tier: "full",
      },
    );
    for (const [name, args] of [
      ["sci_report_init", { title: "NCS" }],
      ["sci_report_upsert_step", { ...step, derivation_markdown: "W" }],
    ] as const) {
      const { report } = openReport();
      endSolveReport(projectRoot, report.reportId, "failed");
      await later.callTool(name, { ...args, report_id: report.reportId });
      const statusWhile = (activeRun: string) =>
        readSciReport(projectRoot, report.reportId, {
          isRunActive: (runId) => runId === activeRun,
        })?.status;
      expect(statusWhile("run-2")).toBe("deriving");
      expect(statusWhile("run-3")).toBe("unfinished");
    }
  });

  test("has no empty steps, and the answer that the model only gave in the chat", async () => {
    const { use, report, stored } = openReport();
    await expect(use("sci_report_upsert_step", step)).rejects.toThrow(
      /Nothing was stored.*derivation_markdown/s,
    );
    // Earlier versions stored such steps.
    saveSciReport(projectRoot, {
      ...stored(),
      steps: [
        {
          stepId: "step-001",
          title: "Phase integral",
          originKind: "ai_draft",
          derivationStatus: "partially_checked",
          methodChoiceReason: "",
          derivationMarkdown: "",
          equations: [],
        },
      ],
    });
    expect(stored().steps).toEqual([]);
    expect(listSciReports(projectRoot)[0]).toMatchObject({ stepCount: 0 });

    const ended = end(report.reportId);
    expect(ended.status).toBe("unfinished");
    expect(ended.steps).toMatchObject([
      {
        title: "模型的最终回答",
        derivationMarkdown: answer,
        derivationStatus: "not_assessed",
        methodChoiceReason: "",
      },
    ]);
  });

  test("does not claim a search that never took place", () => {
    const { report } = openReport();
    expect(report.knowledgeRoute).toMatchObject({ status: "idle" });
    expect(report.knowledgeRoute.note).toBeUndefined();
    expect(formatPhase0RoutePromptContext(report)).not.toContain(
      "has already been executed",
    );
  });
});

describe("a message with several problems", () => {
  const working = () => {
    const { use, report } = openReport();
    const reply = async (name: string, args: Params) =>
      (await use(`sci_report_${name}`, args)).structuredContent;
    return {
      first: report.reportId,
      init: (title: string, more: Params = {}) =>
        reply("init", { title, question: `${title}?`, ...more }),
      step: (title: string) =>
        reply("upsert_step", {
          step_id: "step-001",
          title,
          method_choice_reason: "r",
          derivation_markdown: "d",
        }),
      finalize: (more: Params = {}) =>
        reply("finalize", { final_answer_bullets: ["W"], ...more }),
      reports: () =>
        listSciReports(projectRoot)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .map(({ reportId }) => readSciReport(projectRoot, reportId)!),
    };
  };
  const another = { new_report: true };

  test("tells the model which report stays and which one is open", async () => {
    const { first, init, step, finalize, reports } = working();
    await init("Photon", another);
    await step("Volkov state");
    await finalize();
    const pairs = await init("Pairs", another);
    expect(pairs.kept_note).toMatch(
      new RegExp(`^${first} \\("Photon"\\) is finalized and stays as it is\\.`),
    );
    await step("Vacuum");
    // The same problem again, in a call that says more about it.
    expect(
      await init("Pairs", { ...another, known_conditions: ["E < E_c"] }),
    ).toMatchObject({ report_id: pairs.report_id });
    const oscillator = await init("Oscillator", another);
    expect(oscillator.kept_note).toMatch(
      new RegExp(
        `"Pairs".*not finalized.*sci_report_finalize\\(report_id="${pairs.report_id}"`,
      ),
    );
    // To finalize the one that was left does not close the open one.
    await finalize({ report_id: pairs.report_id });
    expect(await step("Hamiltonian")).toMatchObject({
      report_id: oscillator.report_id,
    });
    expect(reports()).toMatchObject([
      { title: "Photon", status: "completed", steps: [{}] },
      {
        title: "Pairs",
        status: "completed",
        goal: { knownConditions: ["E < E_c"] },
        steps: [{ title: "Vacuum" }],
      },
      { title: "Oscillator", steps: [{ title: "Hamiltonian" }] },
    ]);
  });

  test("does not give the title and question of another to a finalized report", async () => {
    const { init, finalize, reports } = working();
    await init("Photon");
    await finalize();
    const finished = reports();
    await expect(init("Pairs")).rejects.toThrow(
      /Nothing was stored.*"Photon".*finalized.*new_report=true.*new_report=false/,
    );
    expect(reports()).toEqual(finished);
    await init("Twisted photon", { new_report: false });
    expect(reports()).toMatchObject([
      { title: "Twisted photon", status: "completed" },
    ]);
  });
});

describe("a report that a later message continues", () => {
  const route = (block: string) => ({
    channels: { channel_a_relevance: [{ block_id: block, text: "W" }] },
  });
  const completed = async () => {
    const { use, report } = openReport();
    await use("sci_report_upsert_step", {
      step_id: "step-001",
      title: "Phase integral",
      method_choice_reason: "Stationary phase",
      derivation_markdown: "The integral is ...",
    });
    await use("sci_report_finalize", { final_answer_bullets: ["W"] });
    return latestSessionReport(projectRoot, report.sessionId)!;
  };
  const goOn = (
    before: SciSolveReport,
    prompt: string,
    { runId = "run-2", ...outcome }: SciRouteOutcome & { runId?: string } = {},
  ) =>
    continueSolveReport(before, {
      projectRoot,
      runId,
      prompt,
      queries: extractSolveQueries(prompt, before.goal.question),
      ...outcome,
    });

  /** The tools of the run that answers a later message, and what it is told about the report. */
  const answering = (
    before: SciSolveReport,
    message: string,
    {
      runId = "run-2",
      call = async () => ({}),
    }: { runId?: string; call?: () => Promise<unknown> } = {},
  ) => {
    const { report, knowledgeRoute } = goOn(before, message, { runId });
    const tools = createSciToolProvider(
      { call } as unknown as SciRuntimeManager,
      {
        projectId: "project",
        projectRoot,
        sessionId: before.sessionId,
        runId,
        tier: "full",
        activeReportId: report.reportId,
        continued: { before, message, knowledgeRoute },
      },
    );
    const use = (name: string, args: Params) =>
      tools.callTool(name, args) as Promise<ToolReply>;
    return Object.assign(use, {
      prompt: formatPhase0RoutePromptContext(report, knowledgeRoute, true),
    });
  };
  const reports = () =>
    listSciReports(projectRoot)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(({ reportId }) => readSciReport(projectRoot, reportId)!);

  /** The time of a message that is sent now, later than all that was stored before. */
  const sentAt = async () => {
    await new Promise((resolve) => setTimeout(resolve, 2));
    return new Date().toISOString();
  };
  /** The report in a branch with these messages of the conversation. */
  const inBranch = (
    asked: string[],
    leftOutAt?: string,
    parentSessionId = "session",
  ) => {
    const branch = branchSessionReport({
      projectRoot,
      parentSessionId,
      sessionId: "branch",
      asked,
      leftOutAt,
    });
    return branch && readSciReport(projectRoot, branch.reportId);
  };

  test("keeps the sources and puts new ones first", async () => {
    const first = goOn(await completed(), "ξ = 5?", {
      routeResult: route("a"),
    }).report;
    const second = goOn(first, "ξ = 9?", { routeResult: route("b") });
    expect(second.knowledgeRoute.channelA.map((a) => a.blockId)).toEqual(["b"]);
    expect(second.report.knowledgeRoute.channelA.map((a) => a.blockId)).toEqual(
      ["b", "a"],
    );
    const silent = goOn(second.report, "ξ = 1?", { routeError: "timeout" });
    expect(silent.report.knowledgeRoute).toMatchObject({ status: "grounded" });
    expect(silent.report.knowledgeRoute.channelA).toHaveLength(2);
    expect(
      formatPhase0RoutePromptContext(
        silent.report,
        silent.knowledgeRoute,
        true,
      ),
    ).toContain("did not answer");
  });

  test("records neither a resumed run nor a message that is sent again for want of an answer", async () => {
    const before = await completed();
    const interrupted = "The previous run was interrupted";
    expect(
      goOn(before, interrupted, { runId: "run" }).report.followUps,
    ).toBeUndefined();
    const { report: failed } = openReport();
    expect(goOn(failed, failed.goal.question).report.followUps).toBeUndefined();
    const asked = goOn(before, "Why?").report;
    endSolveReport(projectRoot, asked.reportId, "failed", before);
    expect(
      goOn(asked, "Why?", { runId: "run-3" }).report.followUps,
    ).toMatchObject([{ question: "Why?" }]);
  });

  test("has a message once that is sent again after its run failed in the middle of the work", async () => {
    const use = answering(await completed(), "Why?");
    await use("sci_report_upsert_step", {
      step_id: "step-002",
      title: "Numbers",
      method_choice_reason: "r",
      derivation_markdown: "W(1) = 2",
    });
    for (const status of ["failed", "unfinished"] as const) {
      const [report] = reports();
      const ended = endSolveReport(projectRoot, report!.reportId, status)!;
      const again = goOn(ended, "Why?", { runId: `after ${status}` });
      expect(again.report.followUps).toMatchObject([{ question: "Why?" }]);
    }
  });

  test("keeps the answers to two equal messages", async () => {
    let before = await completed();
    for (const [runId, finalText] of [
      ["run-2", "n = 2 gives A."],
      ["run-3", "n = 3 gives B."],
    ] as const) {
      const { report } = goOn(before, "继续", { runId });
      before = reconcileSolveReportAfterRun(projectRoot, report.reportId, {
        finalText,
        executedRunIds: [],
        before,
      })!;
    }
    expect(before.followUps).toMatchObject([
      { question: "继续", answer: "n = 2 gives A." },
      { question: "继续", answer: "n = 3 gives B." },
    ]);
    // The question of the report, asked again, is a later message like any other.
    expect(goOn(before, before.goal.question).report.followUps).toHaveLength(3);
  });

  test("stays completed if a question about it fails", async () => {
    const before = await completed();
    const { report } = goOn(before, "Why?");
    expect(
      endSolveReport(projectRoot, report.reportId, "failed", before),
    ).toMatchObject({ status: "completed", followUps: [{ question: "Why?" }] });
  });

  test("stays completed if its folder was away when a question about it ended", async () => {
    goOn(await completed(), "Why?");
    const before = latestSessionReport(projectRoot, "session")!;
    const { report } = goOn(before, "Why not?", { runId: "run-3" });
    expect(
      reconcileSolveReportAfterRun(projectRoot, report.reportId, {
        finalText: "Because",
        executedRunIds: [],
        before,
      }),
    ).toMatchObject({
      status: "completed",
      followUps: [{}, { question: "Why not?", answer: "Because" }],
    });
  });

  test("gets a step for the computations of a message, not the last step of another", async () => {
    const before = await completed();
    const leftOutAt = await sentAt();
    const { report } = goOn(before, "ξ = 5?");
    await fs.writeFile(
      path.join(projectRoot, "runs", "run-5.json"),
      JSON.stringify({ result: { status: "success" } }),
    );
    const ended = reconcileSolveReportAfterRun(projectRoot, report.reportId, {
      finalText: "W(5) = 2",
      executedRunIds: ["run-5"],
      before,
    })!;
    expect(ended.status).toBe("unfinished");
    expect(ended.steps).toMatchObject([
      { stepId: "step-001", runIds: [] },
      {
        stepId: "step-002",
        title: "追问：ξ = 5?",
        derivationMarkdown: "W(5) = 2",
        runIds: ["run-5"],
      },
    ]);
    expect(inBranch([before.goal.question], leftOutAt)?.steps).toMatchObject([
      { stepId: "step-001" },
    ]);
  });

  test("does not show a question about it that is answered in the chat", async () => {
    const solved = await completed();
    // The display leaves this convention out, which does not make it another report.
    const conventions = [{ name: "natural_units", value: "false" }];
    const before = saveSciReport(projectRoot, {
      ...solved,
      goal: { ...solved.goal, conventions },
    });
    const { report } = goOn(before, "Why?");
    const ended = reconcileSolveReportAfterRun(projectRoot, report.reportId, {
      finalText: "Because",
      executedRunIds: [],
      before,
    })!;
    expect(ended).toMatchObject({
      status: "completed",
      followUps: [{ question: "Why?", answer: "Because", inChat: true }],
    });
    expect(reportForWindow(ended).followUps).toEqual([]);
    expect(compileSolveReportToHtml(projectRoot, ended)).not.toContain("Why?");
  });

  test("shows an answer from the chat if the report has the new question but not its answer", async () => {
    const before = await completed();
    const use = answering(before, "And in three dimensions?");
    await use("sci_report_init", {
      title: "Rate",
      question: "W in three dimensions",
      new_report: false,
    });
    const ended = reconcileSolveReportAfterRun(projectRoot, before.reportId, {
      finalText: "3W",
      executedRunIds: [],
      before,
    })!;
    expect(ended.goal.question).toBe("W in three dimensions");
    expect(reportForWindow(ended).followUps).toMatchObject([{ answer: "3W" }]);
  });

  test("gets the other computations of a message in the last step that it has written", async () => {
    const { use: first, stored } = openReport();
    const step = (step_id: string) => ({
      step_id,
      title: "Numbers",
      method_choice_reason: "r",
      derivation_markdown: "W",
    });
    await first("sci_report_upsert_step", step("step-001"));
    await first("sci_report_upsert_step", step("step-002"));
    await first("sci_report_finalize", { final_answer_bullets: ["W"] });
    const before = stored();
    const use = answering(before, "ξ = 5?");
    await use("sci_report_upsert_step", step("step-001a"));
    await use("sci_report_finalize", { final_answer_bullets: ["W(5) = 2"] });
    await fs.writeFile(
      path.join(projectRoot, "runs", "run-5.json"),
      JSON.stringify({ result: { status: "success" } }),
    );
    expect(
      reconcileSolveReportAfterRun(projectRoot, before.reportId, {
        finalText: "In chat",
        executedRunIds: ["run-5"],
        before,
      })!.steps,
    ).toMatchObject([
      { stepId: "step-001", runIds: [] },
      { stepId: "step-001a", runIds: ["run-5"] },
      { stepId: "step-002", runIds: [] },
    ]);
  });

  test("keeps equal messages apart if the answer to the one before is in a step", async () => {
    const end = async (
      { reportId }: SciSolveReport,
      run: string,
      before?: SciSolveReport,
    ) => {
      await fs.writeFile(
        path.join(projectRoot, "runs", `sci-${run}.json`),
        JSON.stringify({ result: { status: "success" } }),
      );
      return reconcileSolveReportAfterRun(projectRoot, reportId, {
        finalText: `Answer of ${run}`,
        executedRunIds: [`sci-${run}`],
        before,
      })!;
    };
    const { report } = openReport();
    const { question } = report.goal;
    let latest = await end(report, "run-1");
    // After the first question of the report, and after a later message.
    for (const [before, run] of [
      ["run-1", "run-2"],
      ["run-2", "run-3"],
    ] as const) {
      const leftOutAt = await sentAt();
      const again = goOn(latest, question, { runId: run }).report;
      latest = await end(again, run, latest);
      expect(
        inBranch([question], leftOutAt)?.steps.at(-1)?.derivationMarkdown,
      ).toBe(`Answer of ${before}`);
    }
    expect(latest.followUps).toMatchObject([{ question }, { question }]);
  });

  test("keeps equal messages apart if the one before has confirmed the answer", async () => {
    const before = await completed();
    let leftOutAt = "";
    for (const [runId, step_id] of [
      ["run-2", "step-002"],
      ["run-3", "step-003"],
    ] as const) {
      leftOutAt = await sentAt();
      const use = answering(reports()[0]!, "继续", { runId });
      await use("sci_report_upsert_step", {
        step_id,
        title: "Numbers",
        method_choice_reason: "r",
        derivation_markdown: "W(1) = 2",
      });
      await use("sci_report_finalize", { final_answer_bullets: ["W"] });
      // A run that is resumed after that has nothing left to do.
      expect(goOn(reports()[0]!, "Go on", { runId }).report.status).toBe(
        "completed",
      );
    }
    expect(reports()[0]!.followUps).toMatchObject([
      { steps: [{ stepId: "step-002" }] },
      { steps: [{ stepId: "step-003" }] },
    ]);
    expect(
      inBranch([before.goal.question, "继续"], leftOutAt)?.steps,
    ).toMatchObject([{ stepId: "step-001" }, { stepId: "step-002" }]);
  });

  test("offers a method card that a later message brings, also after one was promoted", async () => {
    const { use, stored } = openReport();
    const finalize = (core_obstacle: string) =>
      use("sci_report_finalize", {
        final_answer_bullets: ["W"],
        candidate_method_card: {
          mathematical_form: "f",
          core_obstacle,
          transformation_effect: "e",
          validity_regime: "v",
        },
      });
    await finalize("pole");
    const report = stored();
    saveSciReport(projectRoot, {
      ...report,
      summary: { ...report.summary, promotedCardId: "card-1" },
    });
    await finalize("pole");
    expect(stored().summary.promotedCardId).toBe("card-1");
    await finalize("cut");
    expect(stored().summary.promotedCardId).toBeUndefined();
  });

  test("still answers the first question, and a rewritten step has nothing of the old text", async () => {
    const { use: first, stored } = openReport();
    await fs.mkdir(path.join(projectRoot, "runs"), { recursive: true });
    await fs.writeFile(
      path.join(projectRoot, "runs", "run-1.json"),
      JSON.stringify({ result: { status: "success" } }),
    );
    const step = (step_id: string) => ({
      step_id,
      title: "Bessel expansion",
      method_choice_reason: "Jacobi-Anger",
      derivation_markdown: "Expand the phase ...",
      equations: [{ latex: "W_n = J_n^2" }],
      source_block_ids: ["blk-1"],
      run_ids: ["run-1"],
      checks_performed: "Recurrence checked with sci_compute",
    });
    await first("sci_report_upsert_step", step("step-001"));
    await first("sci_report_upsert_step", step("step-002"));
    await first("sci_report_finalize", {
      final_answer_bullets: [
        "W is a sum over harmonics.",
        "Each term is J_n^2.",
      ],
      final_formula_latex: "W = \\sum_n W_n",
      independent_checks: [{ kind: "limit", status: "pass", detail: "ξ → 0" }],
      open_questions: ["Radiation reaction"],
    });
    const answer = stored().summary;

    const use = answering(stored(), "补充：ξ=1");
    expect(use.prompt).toContain("step-003");
    expect(use.prompt).not.toContain("replaces that step");
    const rewritten = await use("sci_report_upsert_step", {
      step_id: "step-001",
      title: "ξ=1 时的数值",
      method_choice_reason: "代入",
      derivation_markdown: "代入 ξ=1 得到 ...",
    });
    expect(rewritten.structuredContent.rewritten_note).toContain(
      "equations, checks_performed, source_block_ids, run_ids",
    );
    // Without a new text the step is the old one, with something added.
    await use("sci_report_upsert_step", {
      step_id: "step-002",
      title: "Bessel expansion",
      method_choice_reason: "Jacobi-Anger",
      new_assumptions: "ξ = 1",
    });
    const finalized = await use("sci_report_finalize", {
      final_answer_bullets: ["ξ=1 时 $W_1=0.34$。"],
      // Some models give a formula with its delimiters.
      final_formula_latex: "$$ W_1 = 0.34 $$",
      independent_checks: [{ kind: "QMC", status: "pass", detail: "0.34" }],
      open_questions: [],
    });
    expect(finalized.structuredContent.answer_note).toMatch(
      /replaced the earlier answer of the report\. If they answer only the last message, repeat the call.*Some of the earlier independent_checks, open_questions are gone/,
    );
    expect(stored()).toMatchObject({
      status: "completed",
      summary: {
        finalAnswerBullets: ["ξ=1 时 $W_1=0.34$。"],
        finalFormulaLatex: "W_1 = 0.34",
        independentChecks: [{ kind: "QMC" }],
        openQuestions: [],
      },
      followUps: [{ question: "补充：ξ=1", before: { summary: answer } }],
      steps: [
        {
          title: "ξ=1 时的数值",
          derivationMarkdown: "代入 ξ=1 得到 ...",
          equations: [],
          sourceBlockIds: [],
          runIds: [],
        },
        {
          equations: [{ latex: "W_n = J_n^2" }],
          runIds: ["run-1"],
          newAssumptions: "ξ = 1",
        },
      ],
    });
    expect(stored().steps[0]).not.toHaveProperty("checksPerformed");
  });

  test("is revised by a later message: one derivation, one answer, and no question at its end", async () => {
    const { use: first, stored } = openReport();
    const step = (step_id: string, more: Params = {}) => ({
      step_id,
      title: `Title of ${step_id}`,
      method_choice_reason: "r",
      derivation_markdown: `Text of ${step_id}`,
      equations: [{ latex: "a" }, { latex: "b" }],
      ...more,
    });
    await first("sci_report_upsert_step", step("step-001"));
    await first("sci_report_upsert_step", step("step-002"));
    await first(
      "sci_report_upsert_step",
      step("step-003", { checks_performed: "From (1.2), 第 2 步 and f(2.1)" }),
    );
    await first("sci_report_finalize", {
      final_answer_bullets: ["In one dimension W follows from (1.2)."],
      final_formula_latex: "W",
      open_questions: ["Radiation reaction"],
    });

    const use = answering(stored(), "Solve it in three dimensions");
    expect(use.prompt).toContain("In one dimension W follows from (1.2).");
    const rewritten = await use(
      "sci_report_upsert_step",
      step("step-001", {
        derivation_markdown: "In three dimensions.",
        equations: [{ latex: "q" }],
      }),
    );
    expect(rewritten.structuredContent.rewritten_note).toContain(
      "Its equations (1.2) are gone, but step-003, the summary still refer to them.",
    );
    await use("sci_report_upsert_step", step("step-001a"));
    const removed = await use("sci_report_upsert_step", {
      step_id: "step-002",
      delete: true,
    });
    expect(removed.structuredContent.still_mentioned_in).toEqual(["step-003"]);
    const finalized = await use("sci_report_finalize", {
      final_answer_bullets: ["W holds in three dimensions."],
    });
    expect(finalized.structuredContent.answer_note).toMatch(
      /repeat the call with the answer to the whole problem.*has no final_formula_latex now.*still has the earlier open_questions/,
    );

    const report = stored();
    expect(
      report.steps.map(({ stepId, equations }) => [
        stepId,
        ...equations.map(({ label }) => label),
      ]),
    ).toEqual([
      ["step-001", "(1.1)"],
      ["step-001a", "(1a.1)", "(1a.2)"],
      ["step-003", "(3.1)", "(3.2)"],
    ]);
    expect(report).toMatchObject({
      status: "completed",
      summary: {
        finalAnswerBullets: ["W holds in three dimensions."],
        openQuestions: ["Radiation reaction"],
      },
    });
    expect(report.summary).not.toHaveProperty("finalFormulaLatex");
    expect(reportForWindow(report).followUps).toEqual([]);
    expect(compileSolveReportToHtml(projectRoot, report)).not.toContain(
      "Solve it in three dimensions",
    );
  });

  test("reads a step as it is now, in the form in which it can be stored again", async () => {
    const { use, stored } = openReport();
    const written = {
      step_id: "step-001",
      title: "Phase integral",
      origin_kind: "literature",
      derivation_status: "partially_checked",
      input_premise: "A plane wave",
      method_choice_reason: "Stationary phase",
      derivation_markdown: "The integral is $\\pi$.",
      equations: [{ label: "(A)", latex: "\\pi", note: "exact" }],
      new_assumptions: "ξ ≫ 1",
      checks_performed: "Quadrature",
      tables: [{ title: "Values", headers: ["ξ"], rows: [["1"]] }],
      figures: [
        {
          figure_id: "rate",
          title: "Rate",
          caption: "For a plane wave",
          plot_spec: {
            xAxis: { label: "ξ" },
            yAxis: { label: "W" },
            series: [
              {
                name: "W",
                data: [
                  [1, 0.3],
                  [2, 0.5],
                ],
              },
            ],
          },
        },
      ],
    };
    await use("sci_report_upsert_step", { ...written, title: "Old title" });
    await use("sci_report_upsert_step", written);
    await use("sci_report_upsert_step", { ...written, step_id: "step-002" });
    await fs.writeFile(
      path.join(projectRoot, "runs", "run-5.json"),
      JSON.stringify({ result: { status: "success" } }),
    );
    const answer = {
      final_answer_bullets: ["W"],
      independent_checks: [
        { kind: "QMC", status: "pass", detail: "0.34", run_id: "run-5" },
      ],
      failed_routes: ["Saddle point"],
    };
    await use("sci_report_finalize", answer);
    const before = stored();
    const read = async (args: Params) =>
      (await use("sci_report_read", args)).structuredContent;

    const one = await read({ step_ids: ["step-001", "step-007"] });
    expect(one).toMatchObject({
      steps: [written],
      unknown_step_ids: ["step-007"],
      step_ids: ["step-001", "step-002"],
    });
    expect(one).not.toHaveProperty("final_answer_bullets");
    const all = await read({});
    expect(all).toMatchObject({
      title: before.title,
      question: before.goal.question,
      steps: [written, { step_id: "step-002" }],
      ...answer,
    });
    await use("sci_report_upsert_step", (one.steps as Params[])[0]!);
    const { final_answer_bullets, independent_checks } = all;
    await use("sci_report_finalize", {
      final_answer_bullets,
      independent_checks,
    });
    expect(stored()).toMatchObject({
      steps: before.steps,
      summary: before.summary,
    });

    // A long report comes in parts, each with whole steps.
    const long = { ...written, derivation_markdown: "x".repeat(30_000) };
    for (const step_id of ["step-001", "step-002"])
      await use("sci_report_upsert_step", { ...long, step_id });
    expect(await read({})).toMatchObject({
      steps: [{ step_id: "step-001" }],
      not_shown: ["step-002"],
    });
    expect(await read({ step_ids: ["step-002"] })).toMatchObject({
      steps: [{ ...long, step_id: "step-002" }],
    });
  });

  test("puts a new step where its step_id says, and the next one at the end", async () => {
    const { use, stored } = openReport();
    const write = (step_id: string, more: Params = {}) =>
      use("sci_report_upsert_step", {
        step_id,
        title: "t",
        method_choice_reason: "r",
        derivation_markdown: "d",
        ...more,
      });
    for (const step_id of ["step-001", "step-numbers", "step-010", "step-009"])
      await write(step_id);
    for (const step_id of ["step-002", "step-009b", "step-009a", "appendix"])
      await write(step_id);
    // One that exists stays where it is, and an equation gets a number that is free.
    await write("step-010", {
      title: "Corrected",
      equations: [
        { label: "(10.1)", latex: "a" },
        { latex: "new" },
        { label: "(10.2)", latex: "b" },
        { latex: "new too" },
      ],
    });
    expect(
      stored()
        .steps.find(({ stepId }) => stepId === "step-010")!
        .equations.map(({ label }) => label),
    ).toEqual(["(10.1)", "(10.3)", "(10.2)", "(10.4)"]);
    expect(stored().steps.map(({ stepId }) => stepId)).toEqual([
      "step-001",
      "step-numbers",
      "step-002",
      "step-009",
      "step-009a",
      "step-009b",
      "step-010",
      "appendix",
    ]);
    expect(answering(stored(), "And ξ = 5?").prompt).toContain(
      "the next free one at the end is step-011",
    );
  });

  test.each([
    ["By step-002", true],
    ["代入第 2 步的结果", true],
    ["见步骤 2", true],
    ["Steps 2 and 3", true],
    ["In (2.1)", true],
    ["In step-0021, 第 12 步, step 20 and J(2.1)", false],
  ])(
    "tells that a step refers to one that is removed: %s",
    async (text, does) => {
      const { use } = openReport();
      for (const [step_id, derivation_markdown] of [
        ["step-001", text],
        ["step-002", "d"],
      ])
        await use("sci_report_upsert_step", {
          step_id,
          title: "t",
          method_choice_reason: "r",
          derivation_markdown,
          equations: [{ latex: "a" }],
        });
      const removed = await use("sci_report_upsert_step", {
        step_id: "step-002",
        delete: true,
      });
      expect(removed.structuredContent.still_mentioned_in).toEqual(
        does ? ["step-001"] : undefined,
      );
    },
  );

  test("tells that its answer refers to an equation that is removed, however it is written", async () => {
    const { use } = openReport();
    for (const label of ["(2.1)", "(\\ast)"])
      await use("sci_report_upsert_step", {
        step_id: label === "(2.1)" ? "step-001" : "step-002",
        title: "t",
        method_choice_reason: "r",
        derivation_markdown: "d",
        equations: [{ latex: "a", label }],
      });
    await use("sci_report_finalize", {
      final_answer_bullets: ["First\n(2.1) holds", "W by $(\\ast)$"],
    });
    for (const step_id of ["step-001", "step-002"])
      expect(
        (await use("sci_report_upsert_step", { step_id, delete: true }))
          .structuredContent.still_mentioned_in,
      ).toEqual(["the summary"]);
  });

  test("shows what an earlier version stored below its answer until one answer takes that in", async () => {
    const { followUps: _, ...report } = await completed();
    const before = saveSciReport(projectRoot, {
      ...report,
      steps: report.steps.map((step) => ({
        ...step,
        equations: [
          { latex: "a" },
          { latex: "b", label: "(B)" },
          { latex: "c" },
        ],
      })),
      followUps: [
        { question: "ξ = 5?", answer: "W(5) = 2" },
        { question: "Why?", answer: "Said in the chat", inChat: true },
        {
          // That version could replace the answer of the report and leave those below it.
          question: "The sign is wrong",
          before: {
            ...report,
            summary: { ...report.summary, finalAnswerBullets: ["-W"] },
          },
        },
      ],
    });
    const shown = () =>
      reportForWindow(reports()[0]!).followUps!.map(({ answer }) => answer);
    expect(shown()).toEqual(["W(5) = 2"]);
    expect(compileSolveReportToHtml(projectRoot, before)).toMatch(
      /追问.*ξ = 5\?.*W\(5\) = 2/s,
    );

    const use = answering(before, "ξ = 9?");
    expect(use.prompt).toContain('the answer to "ξ = 5?": W(5) = 2');
    expect(use.prompt).not.toContain("Said in the chat");
    // Other steps refer to these numbers, which only the display gave them.
    expect(reports()[0]!.steps[0]!.equations).toMatchObject([
      { label: "(1)" },
      { label: "(B)" },
      { label: "(3)" },
    ]);
    expect(shown()).toEqual(["W(5) = 2"]);
    await use("sci_report_finalize", {
      final_answer_bullets: ["W(5) = 2 and W(9) = 3"],
    });
    expect(shown()).toEqual([]);
  });

  test("takes a corrected text for an earlier step without its title and reason", async () => {
    const { use: first, stored } = openReport();
    await first("sci_report_upsert_step", {
      step_id: "step-001",
      title: "Phase integral",
      method_choice_reason: "Stationary phase",
      derivation_status: "supported_under_assumptions",
      derivation_markdown: "The integral is 2W.",
      equations: [{ latex: "2W" }],
      checks_performed: "Compared with quadrature",
    });
    await first("sci_report_finalize", { final_answer_bullets: ["2W"] });

    const use = answering(stored(), "The factor 2 is wrong");
    const reply = await use("sci_report_upsert_step", {
      step_id: "step-001",
      derivation_markdown: "The integral is W.",
    });
    expect(stored().steps).toMatchObject([
      {
        title: "Phase integral",
        methodChoiceReason: "Stationary phase",
        derivationMarkdown: "The integral is W.",
        derivationStatus: "not_assessed",
        equations: [],
      },
    ]);
    expect(stored().steps[0]).not.toHaveProperty("checksPerformed");
    expect(reply.structuredContent.rewritten_note).toMatch(
      /keeps its old title and method_choice_reason\..*no longer has the old derivation_status, equations, checks_performed;/,
    );
    const other = await answering(stored(), "And for ξ = 1?", {
      runId: "run-3",
    })("sci_report_upsert_step", {
      step_id: "step-001",
      title: "Numbers",
      method_choice_reason: "r",
      derivation_markdown: "W(1) = 2",
    });
    expect(other.structuredContent.rewritten_note).toContain(
      "step-001 is a step of an earlier message and was written anew",
    );
  });

  test("has the last answer of a message that is finalized twice", async () => {
    const use = answering(await completed(), "The factor is wrong");
    for (const bullet of ["2W", "The rate is 2W for every ξ"]) {
      await use("sci_report_finalize", {
        final_answer_bullets: [bullet],
        ...(bullet === "2W" && { final_formula_latex: "2W" }),
      });
      const [report] = reports();
      expect(report!.summary).toMatchObject({
        finalAnswerBullets: [bullet],
        finalFormulaLatex: "2W",
      });
      expect(report!.followUps).toHaveLength(1);
      expect(report!.followUps![0]).not.toHaveProperty("answer");
    }
    // The message has its answer, so the same words are another message.
    const again = goOn(reports()[0]!, "The factor is wrong", {
      runId: "run-3",
    });
    expect(again.report.followUps).toHaveLength(2);
  });

  test("loses the formula of an answer that is replaced, and the model learns what stays", async () => {
    const { use: first, stored } = openReport();
    await first("sci_report_upsert_step", {
      step_id: "step-001",
      title: "Phase integral",
      method_choice_reason: "Stationary phase",
      derivation_markdown: "The integral is ...",
    });
    await first("sci_report_finalize", {
      final_answer_bullets: ["W"],
      final_formula_latex: "W = 1",
      independent_checks: [{ kind: "limit", status: "pass", detail: "ξ → 0" }],
      open_questions: ["Radiation reaction"],
    });
    const use = answering(stored(), "The sum diverges");
    const { structuredContent } = await use("sci_report_finalize", {
      final_answer_bullets: ["There is no finite W."],
      open_questions: [],
    });
    expect(stored().summary).toMatchObject({
      finalAnswerBullets: ["There is no finite W."],
      independentChecks: [{ kind: "limit" }],
      openQuestions: [],
    });
    expect(stored().summary).not.toHaveProperty("finalFormulaLatex");
    expect(structuredContent.answer_note).toMatch(
      /replaced the earlier answer.*has no final_formula_latex now.*still has the earlier independent_checks,/,
    );
  });

  test("keeps a formula that its message has given when that finalizes again", async () => {
    const { use: first, stored } = openReport();
    const answer = { final_answer_bullets: ["W follows from the formula."] };
    await first("sci_report_finalize", {
      ...answer,
      final_formula_latex: "W = 1",
    });
    const use = answering(stored(), "A factor of 2 is missing");
    await use("sci_report_finalize", {
      ...answer,
      final_formula_latex: "W = 2",
    });
    await use("sci_report_finalize", { ...answer, open_questions: ["Spin"] });
    expect(stored().summary).toMatchObject({
      finalFormulaLatex: "W = 2",
      openQuestions: ["Spin"],
    });
  });

  test("tells the model what of the header of the earlier messages it replaced", async () => {
    const { use: first, report } = openReport();
    const metric = { name: "metric", value: "+---" };
    await first("sci_report_init", {
      title: "Photon emission",
      known_conditions: ["ξ = 5"],
      conventions: [metric],
    });
    const before = latestSessionReport(projectRoot, report.sessionId)!;
    const use = answering(before, "Now the oscillator");
    const init = async (args: Params) =>
      (await use("sci_report_init", args)).structuredContent;
    expect(
      await init({
        title: "Photon emission",
        known_conditions: ["ξ = 5", "η = 0.1"],
        conventions: [{ name: "units", value: "ħ = c = 1" }],
      }),
    ).not.toHaveProperty("replaced_note");
    const args = {
      title: "Oscillator",
      question: "E_n?",
      conventions: [{ ...metric, value: "-+++" }],
    };
    expect(await init(args)).toMatchObject({
      report_id: before.reportId,
      replaced_note: expect.stringMatching(
        /no longer has their title, question, conventions;.*new_report=true/,
      ),
    });
    // The advice leaves the earlier report as it was.
    await init({ ...args, new_report: true });
    expect(reports()).toMatchObject([
      { title: before.title, goal: before.goal },
      { title: "Oscillator", goal: { question: "E_n?" } },
    ]);
  });

  test("gives another problem the steps that its run wrote before it opened the new report", async () => {
    const before = await completed();
    const use = answering(before, "Now the oscillator");
    await use("sci_report_upsert_step", {
      step_id: "step-002",
      title: "Hamiltonian",
      method_choice_reason: "r",
      derivation_markdown: "H = p^2/2 + x^2/2",
    });
    await use("sci_report_init", { title: "Oscillator", new_report: true });
    expect(reports()).toMatchObject([
      { status: "completed", steps: [{ title: "Phase integral" }] },
      { title: "Oscillator", steps: [{ title: "Hamiltonian" }] },
    ]);
    expect(reports()[0]!.steps).toHaveLength(1);
  });

  test("gives another problem the answer, too, that its run stored before it opened the new report", async () => {
    const before = await completed();
    const use = answering(before, "Now the oscillator", {
      call: () =>
        Promise.reject(new Error("Sci sidecar method 'show' timed out")),
    });
    // The model was told here already that this is the report of the earlier messages.
    await use("sci_report_init", { title: "Oscillator" });
    await use("sci_report_upsert_step", {
      step_id: "step-002",
      title: "Hamiltonian",
      method_choice_reason: "r",
      derivation_markdown: "H = p^2/2 + x^2/2",
      source_block_ids: ["blk-1"],
    });
    await use("sci_report_finalize", {
      final_answer_bullets: ["The levels are equidistant."],
      final_formula_latex: "E_n = n + 1/2",
      independent_checks: [{ kind: "limit", status: "pass", detail: "n → ∞" }],
    });
    await use("sci_report_finalize", {
      final_answer_bullets: ["The levels are equidistant.", "n = 0, 1, ..."],
      open_questions: ["Anharmonic terms"],
    });
    const { structuredContent } = await use("sci_report_init", {
      title: "Oscillator",
      new_report: true,
    });
    const [old, opened] = reports();
    expect(old).toEqual({ ...before, updatedAt: expect.anything() });
    expect(opened).toMatchObject({
      title: "Oscillator",
      status: "completed",
      steps: [{ title: "Hamiltonian" }],
      // The libraries did not answer about it.
      uncheckedBlockIds: ["blk-1"],
      summary: {
        finalAnswerBullets: ["The levels are equidistant.", "n = 0, 1, ..."],
        finalFormulaLatex: "E_n = n + 1/2",
        independentChecks: [{ kind: "limit" }],
        openQuestions: ["Anharmonic terms"],
      },
    });
    expect(opened!.followUps).toBeUndefined();
    expect(structuredContent).toMatchObject({
      report_id: opened!.reportId,
      status: "completed",
      moved_note: expect.stringContaining(
        `${before.reportId} is now in this report: step-002, the final answer.`,
      ),
    });
  });

  test("keeps what the run has finalized there for a message with another problem", async () => {
    const before = await completed();
    const use = answering(before, "ξ = 5? And the oscillator?");
    await use("sci_report_upsert_step", {
      step_id: "step-002",
      title: "Numbers",
      method_choice_reason: "r",
      derivation_markdown: "W(5) = 2",
    });
    await use("sci_report_finalize", { final_answer_bullets: ["W(5) = 2"] });
    const [finalized] = reports();
    const { structuredContent } = await use("sci_report_init", {
      title: "Oscillator",
      new_report: true,
    });
    expect(reports()).toMatchObject([
      finalized,
      { title: "Oscillator", status: "deriving", steps: [] },
    ]);
    expect(structuredContent.kept_note).toMatch(
      /is finalized and stays as it is.*step-002/,
    );
  });

  test("is in a branch as it was before the first message that the branch leaves out", async () => {
    const before = await completed();
    const step = (step_id: string, derivation_markdown: string) => ({
      step_id,
      title: "Numbers",
      method_choice_reason: "r",
      derivation_markdown,
    });
    const first = answering(before, "继续");
    await first("sci_report_upsert_step", step("step-002", "W(1) = 2"));
    await first("sci_report_finalize", { final_answer_bullets: ["W(1) = 2"] });
    const [kept] = reports();

    // The same words again, and their run changes all of the report.
    const leftOutAt = await sentAt();
    const second = answering(kept!, "继续", { runId: "run-3" });
    await second("sci_report_init", {
      title: "The other metric",
      conventions: [{ name: "metric", value: "-+++" }],
    });
    for (const args of [
      { step_id: "step-001", derivation_markdown: "The integral is -W" },
      { step_id: "step-001", checks_performed: "Sign checked" },
      step("step-003", "-W(1) = -2"),
    ])
      await second("sci_report_upsert_step", args);
    await second("sci_report_finalize", { final_answer_bullets: ["-W"] });
    const [latest] = reports();
    expect(latest!.steps).toHaveLength(3);

    const asked = [before.goal.question, "继续"];
    const report = ({
      title,
      goal,
      steps,
      followUps,
      summary,
    }: typeof before) => ({
      title,
      goal,
      steps,
      followUps,
      summary,
    });
    const sentInBranch = await sentAt();
    expect(report(inBranch(asked, leftOutAt)!)).toEqual(report(kept!));
    // A branch of the branch finds it there, without the first message of the branch itself.
    expect(report(inBranch(asked, sentInBranch, "branch")!)).toEqual(
      report(kept!),
    );
    expect(report(inBranch([...asked, "继续"])!)).toEqual(report(latest!));

    // Earlier versions did not record what a message changed: nothing is taken away then.
    saveSciReport(projectRoot, {
      ...latest!,
      followUps: latest!.followUps!.map(({ question, answer }) => ({
        question,
        answer,
      })),
    });
    expect(inBranch([before.goal.question], leftOutAt)).toMatchObject({
      steps: [{}, {}, {}],
      followUps: [],
    });
  });

  test("has nothing of a message that was sent again after a failure in a branch with the first try only", async () => {
    const sendAgain = async (report: SciSolveReport) => {
      const failed = endSolveReport(projectRoot, report.reportId, "failed")!;
      const leftOutAt = await sentAt();
      await answering(
        failed,
        (failed.followUps?.at(-1) ?? failed.goal).question,
        {
          runId: "run-3",
        },
      )("sci_report_upsert_step", {
        step_id: "step-009",
        title: "Numbers",
        method_choice_reason: "r",
        derivation_markdown: "W(1) = 2",
      });
      return leftOutAt;
    };
    const first = openReport().report;
    const { question } = first.goal;
    expect(inBranch([question], await sendAgain(first))).toBeUndefined();

    const asked = goOn(await completed(), "Why?").report;
    expect(inBranch([question, "Why?"], await sendAgain(asked))).toMatchObject({
      steps: [{ stepId: "step-001" }],
      followUps: [],
    });
  });

  test("is not one that is damaged", async () => {
    const before = await completed();
    await fs.writeFile(
      reportJsonPath(projectRoot, before.reportId),
      JSON.stringify({ sessionId: before.sessionId, steps: [] }),
    );
    expect(latestSessionReport(projectRoot, before.sessionId)).toBeUndefined();
  });

  test("is searched with the question of the conversation", () => {
    const question = `Emission of a twisted photon ${"in a strong field ".repeat(40)}`;
    const { rawQuery, abstractQuery } = extractSolveQueries(
      "And the Bessel functions?",
      question,
    );
    expect(rawQuery).toMatch(
      /^Emission of a twisted photon.*Bessel functions\?$/,
    );
    expect(rawQuery.length).toBeLessThanOrEqual(260);
    expect(abstractQuery).toContain("special function");
  });
});

describe("what the routing found", () => {
  const source = (name: string, metric: string) => ({
    block_id: `blk-${name}`,
    card_id: `card-${name}`,
    document_id: name,
    title: name,
    text: "W",
    conventions: { metric_signature: metric },
  });
  const ground = (prompt: string, routeResult: unknown) =>
    createGroundedSolveReport({
      projectRoot,
      projectId: "project",
      sessionId: "session",
      prompt,
      routeResult,
    });

  test("leaves the conventions of a paper with that paper", async () => {
    const routeResult = {
      channels: {
        channel_a_relevance: [source("east", "-+++")],
        channel_m_framework: [source("west", "+---")],
      },
    };
    const report = ground("W?", routeResult);
    expect(report.goal.conventions).toEqual([]);
    for (const prompt of [
      formatPhase0RoutePromptContext(report),
      formatAutoGroundPromptContext(routeResult, 1)!.text,
    ]) {
      expect(prompt).not.toMatch(/Locked|Extracted/);
      expect(prompt).toMatch(/east.*conventions of this source: .*-\+\+\+/);
      expect(prompt).toMatch(/west.*conventions of this source: .*\+---/);
      expect(prompt).toContain("differ between sources");
    }
    const html = compileSolveReportToHtml(projectRoot, report);
    expect(html).toMatch(/该文献的约定：[^<]*-\+\+\+/);
    expect(html).toMatch(/该文献的约定：[^<]*\+---/);
    expect(html).not.toContain("单位与符号约定</td>");
  });

  test("asks for English key terms if a Chinese question found little or was searched as it is", () => {
    const answer = (hits: number, translated = true) => ({
      query_plan: {
        kb_scopes_searched: ["global"],
        translated_terms: translated
          ? [{ source: "涡旋光子", target: "vortex photon" }]
          : [],
      },
      channels: {
        channel_a_relevance: Array.from({ length: hits }, (_, index) =>
          source(`paper-${index}`, "+---"),
        ),
      },
    });
    const prompts = (question: string, hits: number, translated?: boolean) => [
      formatPhase0RoutePromptContext(
        ground(question, answer(hits, translated)),
      ),
      formatAutoGroundPromptContext(answer(hits, translated), 1, question)
        ?.text ?? "",
    ];
    const hint = /sci_route.* in English/;
    const searched = "涡旋光子 = vortex photon";
    for (const hits of [0, 1])
      for (const prompt of prompts("涡旋光子的辐射概率", hits)) {
        expect(prompt).toMatch(hint);
        expect(prompt).toContain(searched);
        expect(prompt).not.toContain("proceed cleanly from first principles");
      }
    // Enough was found with the English terms: the model learns which they were.
    for (const prompt of prompts("涡旋光子的辐射概率", 3)) {
      expect(prompt).not.toMatch(hint);
      expect(prompt).toContain(searched);
    }
    // Three blocks that hold the letters NCS say nothing about a question in Chinese.
    const own = "NCS过程中光子的能谱。以及它随激光强度的变化";
    for (const prompt of prompts(own, 3, false)) {
      expect(prompt).toMatch(hint);
      expect(prompt).toContain("no English terms");
    }
    for (const prompt of [
      ...prompts("Emission of a vortex photon", 0),
      ...prompts("Emission probability of a 涡旋 photon in NCS", 3, false),
    ])
      expect(prompt).not.toMatch(hint);
  });
});

describe("what failed or does not exist", () => {
  const archive = async (runId: string, result: Params) => {
    await fs.mkdir(path.join(projectRoot, "runs"), { recursive: true });
    await fs.writeFile(
      path.join(projectRoot, "runs", `${runId}.json`),
      JSON.stringify({ run_id: runId, task: { operation: "sweep" }, result }),
    );
  };
  const step = {
    step_id: "step-001",
    title: "Phase integral",
    method_choice_reason: "Stationary phase",
    derivation_markdown: "The integral is ...",
  };
  const libraries = (_method: string, { block_id }: Params) => {
    if (String(block_id).startsWith("blk-real")) return { block_id };
    throw new Error(
      block_id === "blk-busy"
        ? "Sci sidecar method 'show' timed out after 20000ms"
        : `block not found: ${block_id}`,
    );
  };

  test("a failed computation is an error for the model, reading about it is not", async () => {
    const failed = {
      status: "error",
      run_id: "run-1",
      error: { type: "MathSkillError", message: "variable is not declared" },
    };
    const { use } = openReport((method) =>
      method === "job_status"
        ? { job_id: "j", kind: "compute", status: "succeeded", result: failed }
        : failed,
    );
    const calls: Array<[string, Params]> = [
      ["sci_compute", { task: { operation: "integrate" } }],
      ["sci_plot", { symbols: {}, variable: "x", range: [0, 1] }],
      ["sci_run_script", { code: "1/0" }],
      ["sci_job_status", { job_id: "j" }],
    ];
    for (const [name, args] of calls) {
      const reply = await use(name, args);
      expect(reply.isError, name).toBe(true);
      expect(reply.content[0]?.text).toContain("variable is not declared");
    }
    expect((await use("sci_run_read", { run_id: "run-1" })).isError).toBe(
      undefined,
    );
  });

  test("a step cannot cite runs or source blocks that do not exist", async () => {
    const { use, stored } = openReport(libraries);
    await archive("run-real", { status: "success" });
    await expect(
      use("sci_report_upsert_step", {
        ...step,
        run_ids: ["run-real", "run-invented"],
        source_block_ids: ["blk-real", "blk-invented"],
        equations: [{ latex: "W", source_block_id: "blk-other" }],
      }),
    ).rejects.toThrow(
      /Nothing was stored.*run-invented.*blk-invented, blk-other/s,
    );
    await expect(
      use("sci_report_init", {
        title: "NCS",
        conventions: [
          { name: "metric", value: "+---", source_block_id: "blk-invented" },
        ],
      }),
    ).rejects.toThrow(/blk-invented/);
    await expect(
      use("sci_report_finalize", {
        final_answer_bullets: ["W"],
        independent_checks: [
          { kind: "QMC", status: "pass", detail: "ok", run_id: "run-invented" },
        ],
      }),
    ).rejects.toThrow(/run-invented/);
    expect(stored().steps).toEqual([]);
    expect(stored().status).toBe("grounding");

    await use("sci_report_upsert_step", {
      ...step,
      run_ids: ["run-real"],
      source_block_ids: ["blk-real"],
    });
    expect(stored().steps).toMatchObject([
      { runIds: ["run-real"], sourceBlockIds: ["blk-real"] },
    ]);
    expect(stored().uncheckedBlockIds ?? []).toEqual([]);
  });

  test("a library that does not answer costs no step, but the report says so", async () => {
    let busy = "blk-busy";
    const { use, stored } = openReport((method, params) =>
      libraries(method, {
        block_id: params.block_id === busy ? "blk-busy" : "blk-real",
      }),
    );
    const cite = () =>
      use("sci_report_upsert_step", {
        ...step,
        source_block_ids: ["blk-real", "blk-busy"],
      });
    const reply = await cite();
    expect(reply.structuredContent.unchecked_block_ids).toEqual(["blk-busy"]);
    expect(stored().uncheckedBlockIds).toEqual(["blk-busy"]);
    expect(compileSolveReportToHtml(projectRoot, stored())).toContain(
      "blk-busy（未核对）",
    );
    busy = "";
    await cite();
    expect(stored().uncheckedBlockIds).toEqual([]);
  });

  test("a block is missing only if every library says so", async () => {
    // The kernel answers with the error of the library that it asked last.
    const { use, stored } = openReport((_method, { kb_scope, block_id }) => {
      throw new Error(
        kb_scope === "project"
          ? "Sci Python sidecar exited (code=1, signal=null)"
          : `MathSkillError: block not found: ${block_id}`,
      );
    });
    await use("sci_report_upsert_step", {
      ...step,
      source_block_ids: ["blk-global"],
    });
    expect(stored().uncheckedBlockIds).toEqual(["blk-global"]);
  });

  test("a block that the kernel refuses is not one that the libraries did not answer about", async () => {
    const asked: unknown[] = [];
    const { use, stored } = openReport((_method, { block_id }) => {
      asked.push(block_id);
      throw new Error(
        block_id === "con.1"
          ? "MathSkillError: ID is a reserved or invalid Windows filename"
          : "MathSkillError: catalog/index integrity failed; run verify/rebuild",
      );
    });
    const refusal = await use("sci_report_upsert_step", {
      ...step,
      source_block_ids: ["伪造的块", "con.1", "blk-1"],
    }).then(() => "stored", String);
    expect(refusal).toMatch(
      /Nothing was stored.*No library has these source blocks: blk-1 \(catalog\/index integrity failed; run verify\/rebuild\), con\.1 \(ID is a reserved[^)]*\), 伪造的块\./,
    );
    expect(refusal).not.toContain("did not answer");
    expect(asked).not.toContain("伪造的块");
    expect(stored().steps).toEqual([]);
    expect(stored().uncheckedBlockIds ?? []).toEqual([]);
  });

  test("a failed run that belongs to a step is shown as failed", async () => {
    const { use, stored } = openReport();
    await archive("run-failed", {
      status: "error",
      error: { type: "MathSkillError", message: "variable is not declared" },
    });
    await archive("run-lost", { status: "success" });
    const reply = await use("sci_report_upsert_step", {
      ...step,
      run_ids: ["run-failed", "run-lost"],
    });
    expect(reply.structuredContent.failed_runs).toEqual(["run-failed"]);
    await fs.rm(path.join(projectRoot, "runs", "run-lost.json"));
    const html = compileSolveReportToHtml(projectRoot, stored());
    expect(html).toContain("run-failed · 失败");
    expect(html).toContain("variable is not declared");
    expect(html).toContain("run-lost · 记录缺失");
  });
});

describe("with the Python kernel", () => {
  let kernel: SciRuntimeManager;
  beforeAll(() => {
    kernel = new SciRuntimeManager();
  });
  afterAll(() => kernel.stop());

  const x = { x: { real: true } };
  const sweep = { symbols: x, variable: "x", range: [0.1, 5] };

  test("an invented source block is refused by name", async () => {
    const { use, stored } = openReport(undefined, kernel);
    const refusal = await use("sci_report_upsert_step", {
      step_id: "step-001",
      title: "Phase integral",
      method_choice_reason: "Stationary phase",
      derivation_markdown: "The integral is ...",
      source_block_ids: ["伪造的块", "nix"],
    }).then(() => "stored", String);
    expect(refusal).toContain(
      "No library has these source blocks: nix, 伪造的块.",
    );
    expect(stored().steps).toEqual([]);
  }, 60_000);

  test("the figures of every kind of run are in the report and its export", async () => {
    const { use, stored } = openReport(undefined, kernel);
    const run = async (name: string, args: Params) =>
      (await use(name, args)).structuredContent.run_id as string;
    const runs = [
      await run("sci_plot", { ...sweep, title: "线图", expression: "sin(x)" }),
      await run("sci_plot", {
        ...sweep,
        title: "热图",
        symbols: { ...x, y: { real: true } },
        expression: "sin(x)*y",
        y_variable: "y",
        y_range: [0, 2],
        nx: 6,
        ny: 5,
      }),
      // Both get the same title from the kernel.
      await run("sci_compute", {
        task: { operation: "param_sweep", ...sweep, expression: "x" },
      }),
      await run("sci_compute", {
        task: { operation: "param_sweep", ...sweep, expression: "x**2" },
      }),
      await run("sci_compute", {
        task: {
          operation: "ode_solve",
          mode: "numeric",
          symbols: { t: { real: true }, u: { real: true } },
          independent_variable: "t",
          states: ["u"],
          rhs: ["-u"],
          initial_state: [1],
          t_span: [0, 3],
        },
      }),
      await run("sci_compute", {
        task: {
          operation: "qmc_integrate",
          symbols: x,
          variables: ["x"],
          bounds: [[0, 1]],
          expression: "x**2",
          n_samples: 256,
        },
      }),
      await run("sci_run_script", {
        code: [
          "import matplotlib.pyplot as plt",
          "for name in ('one', 'two'):",
          "    fig, ax = plt.subplots()",
          "    ax.plot([0, 1], [0, 1])",
          "    save_figure(fig, name)",
          "emit_plot_spec({'title': 'Empty', 'series': [{'name': 'a', 'data': []}]}, 'b.sci-plot.json')",
        ].join("\n"),
      }),
    ];
    const step = {
      title: "Figures",
      method_choice_reason: "To look at them",
      run_ids: runs,
    };
    const reply = await use("sci_report_upsert_step", {
      ...step,
      step_id: "step-001",
    });
    expect(reply.structuredContent).toMatchObject({
      hydrated_runs: 7,
      hydrated_figures: 9,
    });
    // A step that cites the same runs does not show them again, and storing it again changes nothing.
    for (let time = 0; time < 2; time++)
      await use("sci_report_upsert_step", { ...step, step_id: "step-002" });
    const { steps } = stored();
    expect(steps[1]?.figures).toEqual([]);
    const figures = steps[0]!.figures!;
    const kinds = figures.map(({ title, runId, plotSpec, staticImagePath }) => [
      runs.indexOf(runId!),
      title,
      plotSpec?.chartType,
      staticImagePath?.replace(/.*\//, "").replace(runId!, "<run>"),
    ]);
    expect(kinds).toEqual([
      [0, "线图", "line", "<run>.png"],
      [1, "热图", "heatmap", "<run>.png"],
      [2, "Parameter Sweep over x", "line", undefined],
      [3, "Parameter Sweep over x", "line", undefined],
      [4, "ODE Solution (RK45)", "line", undefined],
      [5, expect.stringContaining("QMC"), "line", undefined],
      [6, "One", undefined, "one.png"],
      [6, "Two", undefined, "two.png"],
      [6, "Empty", undefined, undefined],
    ]);

    await fs.rm(path.join(projectRoot, figures[7]!.staticImagePath!));
    const file = path.join(projectRoot, "report.html");
    await fs.writeFile(file, compileSolveReportToHtml(projectRoot, stored()));
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`file://${file}`);
      const drawn = await page.evaluate(() =>
        [...document.querySelectorAll("figure")].map((figure) => {
          const chart = figure.querySelector(".chart-host");
          const { echarts } = window as any;
          return chart
            ? echarts
                .getInstanceByDom(chart)
                .getOption()
                .series.map((series: { type: string }) => series.type)
                .join()
            : (figure.querySelector("img") && "image") ||
                figure.querySelector(".fig-missing")?.textContent;
        }),
      );
      expect(drawn).toEqual([
        "line",
        "heatmap",
        "line",
        "line",
        "line",
        "custom,line,custom",
        "image",
        expect.stringContaining("two.png"),
        expect.stringContaining("没有可绘制的数据"),
      ]);
      expect(errors).toEqual([]);
      if (process.env.CAPTURE_SOLVE_SCREENSHOTS)
        await page.screenshot({
          path: `${process.env.CAPTURE_SOLVE_SCREENSHOTS}/export_figures.png`,
          fullPage: true,
        });
    } finally {
      await browser.close();
    }
  }, 120_000);
});
