import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  branchSessionReport,
  type ContinuedSolveReport,
  continueSolveReport,
  createGroundedSolveReport,
  endSolveReport,
  extractSolveQueries,
  listSciReports,
  readSciReport,
  reconcileSolveReportAfterRun,
  reportBeforeRun,
  saveSciReport,
} from "../src/runtime/sci/sci-report-store.js";
import type { SciRuntimeManager } from "../src/runtime/sci/sci-runtime.js";
import { createSciToolProvider } from "../src/runtime/sci/sci-tools.js";
import { RuntimeStore } from "../src/runtime/store.js";
import type { SciSolveReport } from "../src/shared/sci-report-contracts.js";

let root: string;
let projectRoot: string;
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "ts-earlier-")),
  );
  projectRoot = path.join(root, "project");
  await fs.mkdir(projectRoot);
});
afterEach(() => fs.rm(root, { recursive: true, force: true }));

interface Reply {
  content: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

/** The tools of a run; before is the report that it goes on in. */
function run(
  runId: string,
  {
    sessionId = "session",
    activeReportId,
    continued,
    store,
    prompt,
    onContinued = vi.fn(),
  }: {
    sessionId?: string;
    activeReportId?: string;
    continued?: ContinuedSolveReport;
    store?: Partial<RuntimeStore>;
    prompt?: string;
    onContinued?: (continued: ContinuedSolveReport | undefined) => void;
  },
) {
  const tools = createSciToolProvider(
    { call: async () => ({}) } as unknown as SciRuntimeManager,
    {
      projectId: "project",
      projectRoot,
      sessionId,
      runId,
      tier: "full",
      activeReportId,
      continued,
      onContinued,
      store: store as RuntimeStore,
      prompt,
    },
  );
  const use = (name: string, args: object) =>
    tools.callTool(name, args as Record<string, unknown>) as Promise<Reply>;
  return Object.assign(use, { onContinued });
}

const step = (n: number) => ({
  step_id: `step-00${n}`,
  title: `Step ${n}`,
  method_choice_reason: "Stationary phase",
  derivation_markdown: `Formula ${n}`,
});

/** A problem that a run of the conversation has solved in a report of its own. */
async function solved(
  runId: string,
  prompt: string,
  answer: string,
  sessionId = "session",
) {
  const report = createGroundedSolveReport({
    projectRoot,
    projectId: "project",
    sessionId,
    runId,
    prompt,
  });
  const use = run(runId, { sessionId, activeReportId: report.reportId });
  await use("sci_report_upsert_step", step(1));
  await use("sci_report_finalize", { final_answer_bullets: [answer] });
  return readSciReport(projectRoot, report.reportId)!;
}

/** The run that answers a later message, which starts in the last report as usual. */
function later(
  last: SciSolveReport,
  runId: string,
  message: string,
  more: {
    sessionId?: string;
    store?: RuntimeStore;
    onContinued?: (continued: ContinuedSolveReport | undefined) => void;
  } = {},
) {
  const { report, knowledgeRoute } = continueSolveReport(last, {
    projectRoot,
    runId,
    prompt: message,
    queries: extractSolveQueries(message, last.goal.question),
  });
  const earlier = reportBeforeRun(last, runId);
  return run(runId, {
    ...more,
    activeReportId: report.reportId,
    continued: earlier && { ...earlier, message, knowledgeRoute },
  });
}

const ids = (report: SciSolveReport | undefined) =>
  report?.steps.map(({ stepId }) => stepId);

const stored = (report: SciSolveReport) =>
  readSciReport(projectRoot, report.reportId)!;

it("shows a first question once that is sent again after its run failed", async () => {
  const question = "Rate for xi = 1? Please with all steps.";
  const report = createGroundedSolveReport({
    projectRoot,
    projectId: "project",
    sessionId: "session",
    runId: "run-1",
    prompt: question,
  });
  const use = run("run-1", {
    activeReportId: report.reportId,
    prompt: question,
  });
  await use("sci_report_init", {
    title: "Rate",
    question: "What is the emission rate at xi = 1?",
  });
  endSolveReport(projectRoot, report.reportId, "failed");
  const again = continueSolveReport(stored(report), {
    projectRoot,
    runId: "run-2",
    prompt: question,
    queries: extractSolveQueries(question, question),
  }).report;
  expect(again.goal.question).toBe("What is the emission rate at xi = 1?");
  expect(again.followUps ?? []).toEqual([]);
});

it("numbers the equations in a branch as they were before the message that moved them", async () => {
  const report = await solved("run-1", "Rate for xi = 1?", "W = 1");
  const { mode, title, status, goal, summary } = report;
  const steps = (...latex: string[][]) =>
    latex.map((formulas, index) => ({
      ...report.steps[0]!,
      stepId: `step-00${index + 1}`,
      equations: formulas.map((formula) => ({ latex: formula })),
    }));
  const startedAt = "2026-12-02T00:00:00.000Z";
  // Earlier versions did not store the numbers that they showed.
  const moved = saveSciReport(projectRoot, {
    ...report,
    createdAt: "2026-12-01T00:00:00.000Z",
    steps: steps(["a", "b"], ["c"]),
    followUps: [
      {
        question: "More detail, please",
        startedAt,
        before: { mode, title, status, goal, summary },
        steps: [{ stepId: "step-001", before: steps(["a"])[0]! }],
      },
    ],
  });
  later(moved, "run-3", "Thanks");
  const labels = (one: SciSolveReport | undefined) =>
    one?.steps.map(({ equations }) => equations.map(({ label }) => label));
  expect(labels(stored(report))).toEqual([["(1)", "(2)"], ["(3)"]]);

  const branch = branchSessionReport({
    projectRoot,
    parentSessionId: "session",
    sessionId: "branch",
    asked: ["Rate for xi = 1?"],
    leftOutAt: startedAt,
  });
  // Without a label, the place counts: (1) and (2).
  expect(labels(branch)).toEqual([[undefined], [undefined]]);
});

describe("a call that names a report of earlier messages", () => {
  it("revises it, and leaves the open report as it was", async () => {
    const first = await solved("run-1", "Rate for xi = 1?", "W = 1");
    const second = await solved("run-2", "Rate for chi = 1?", "W = 2");
    const message = "Back to the first problem: with a_0 = 5, please";
    const use = later(second, "run-3", message);

    await use("sci_report_upsert_step", {
      ...step(2),
      report_id: first.reportId,
    });
    await use("sci_report_finalize", {
      report_id: first.reportId,
      final_answer_bullets: ["W = 5"],
    });

    const now = stored(first);
    expect(now.summary.finalAnswerBullets).toEqual(["W = 5"]);
    expect(now.steps.map(({ stepId }) => stepId)).toEqual([
      "step-001",
      "step-002",
    ]);
    expect(now.followUps).toHaveLength(1);
    expect(now.followUps?.[0]).toMatchObject({
      question: message,
      before: { summary: { finalAnswerBullets: ["W = 1"] } },
    });
    const other = stored(second);
    expect(other.followUps ?? []).toEqual([]);
    expect(other).toMatchObject({ status: "completed", runId: "run-2" });
    expect(use.onContinued).toHaveBeenCalledWith(
      expect.objectContaining({
        message,
        before: expect.objectContaining({ reportId: first.reportId }),
      }),
    );
  });

  it("keeps in the open report what was stored there before", async () => {
    const first = await solved("run-1", "Rate for xi = 1?", "W = 1");
    const second = await solved("run-2", "Rate for chi = 1?", "W = 2");
    const use = later(second, "run-3", "Compare it with the first problem");

    await use("sci_report_upsert_step", step(2));
    await use("sci_report_upsert_step", {
      ...step(3),
      report_id: first.reportId,
    });

    expect(stored(second).steps.map(({ stepId }) => stepId)).toContain(
      "step-002",
    );
    expect(stored(second).followUps).toHaveLength(1);
    expect(stored(first).followUps).toHaveLength(1);
    expect(stored(first).summary.finalAnswerBullets).toEqual(["W = 1"]);
  });
});

describe("a message that works in several reports", () => {
  const answers = (report: SciSolveReport) => ({
    now: stored(report).summary.finalAnswerBullets,
    before: stored(report).followUps?.map(
      ({ before }) => before?.summary.finalAnswerBullets,
    ),
  });

  it.each([
    ["after something was stored there", true],
    ["without anything stored there before", false],
  ])(
    "knows the earlier answer of the one it comes back to, %s",
    async (_, stores) => {
      const first = await solved("run-1", "Rate for xi = 1?", "W = 1");
      const second = await solved("run-2", "Rate for chi = 1?", "W = 2");
      const use = later(second, "run-3", "Correct both, please");
      if (stores) await use("sci_report_upsert_step", step(2));
      for (const [report, answer] of [
        [first, "W = 1.1"],
        [second, "W = 2.2"],
      ] as const)
        await use("sci_report_finalize", {
          report_id: report.reportId,
          final_answer_bullets: [answer],
        });
      expect(answers(first)).toEqual({ now: ["W = 1.1"], before: [["W = 1"]] });
      expect(answers(second)).toEqual({
        now: ["W = 2.2"],
        before: [["W = 2"]],
      });
    },
  );

  it("knows the earlier answer of one whose steps have moved to a new report since", async () => {
    const first = await solved("run-1", "Rate for xi = 1?", "W = 1");
    const second = await solved("run-2", "Rate for chi = 1?", "W = 2");
    const use = later(second, "run-3", "Correct both, then solve a third");
    await use("sci_report_upsert_step", step(2));
    await use("sci_report_finalize", {
      report_id: first.reportId,
      final_answer_bullets: ["W = 1.1"],
    });
    await use("sci_report_upsert_step", step(3));
    await use("sci_report_init", {
      title: "Third",
      question: "Rate for a_0 = 1?",
      new_report: true,
    });
    expect(ids(stored(second))).toEqual(["step-001"]);
    await use("sci_report_finalize", {
      report_id: second.reportId,
      final_answer_bullets: ["W = 2.2"],
    });
    expect(answers(second)).toEqual({ now: ["W = 2.2"], before: [["W = 2"]] });
  });

  it("keeps a convention that it has stored in the one it leaves", async () => {
    const first = await solved("run-1", "Rate for xi = 1?", "W = 1");
    const second = await solved("run-2", "Rate for chi = 1?", "W = 2");
    const use = later(second, "run-3", "Use (+,-,-,-), and correct the first");
    await use("sci_report_init", {
      title: second.title,
      new_report: false,
      conventions: [{ name: "metric", value: "(+,-,-,-)" }],
    });
    await use("sci_report_upsert_step", {
      ...step(2),
      report_id: first.reportId,
    });
    expect(stored(second).goal.conventions).toEqual([
      { name: "metric", value: "(+,-,-,-)" },
    ]);
  });

  it("goes on in the open one after it has finalized another", async () => {
    const first = await solved("run-1", "Rate for xi = 1?", "W = 1");
    const second = await solved("run-2", "Rate for chi = 1?", "W = 2");
    const goesOnIn: Array<string | undefined> = [];
    const use = later(second, "run-3", "Correct both", {
      onContinued: (continued) => goesOnIn.push(continued?.before.reportId),
    });
    await use("sci_report_upsert_step", step(2));
    await use("sci_report_finalize", {
      report_id: first.reportId,
      final_answer_bullets: ["W = 1.1"],
    });
    expect(goesOnIn).toEqual([first.reportId, second.reportId]);
  });

  it("knows after a crash what it had written in an earlier one", async () => {
    const first = await solved("run-1", "Rate for xi = 1?", "W = 1");
    const second = await solved("run-2", "Rate for chi = 1?", "W = 2");
    const message = "Back to the first problem";
    await later(
      second,
      "run-3",
      message,
    )("sci_report_upsert_step", {
      ...step(2),
      report_id: first.reportId,
      equations: [{ latex: "W = 5" }],
    });
    // The run is taken up again in the report where its conversation stands.
    const again = later(stored(second), "run-3", message);
    await again("sci_report_upsert_step", {
      report_id: first.reportId,
      step_id: "step-002",
      derivation_markdown: "Formula 2, in more detail",
    });
    const [, written] = stored(first).steps;
    expect(written).toMatchObject({
      derivationMarkdown: "Formula 2, in more detail",
      equations: [{ latex: "W = 5" }],
    });
    expect(stored(first).followUps).toHaveLength(1);
  });
});

describe("a call that names the report of another conversation", () => {
  /** A conversation with a solved problem, a branch of it, a sub-agent of it and an unrelated one. */
  async function conversations() {
    const store = new RuntimeStore(path.join(root, "data"));
    const project = store.createProject({ rootPath: projectRoot });
    const start = (parent?: string) =>
      store.createSession(project.id, undefined, "solve", undefined, parent).id;
    const original = start();
    store.addMessage(original, "user", "Rate for xi = 1?");
    const branch = start(original);
    store.copyMessages(original, branch, 1);
    store.addMessage(branch, "user", "With a_0 = 5");
    const agent = start(original);
    store.addMessage(agent, "user", "Check the phase integral");
    const unrelated = start();
    const report = await solved("run-1", "Rate for xi = 1?", "W = 1", original);
    return { store, original, branch, agent, unrelated, report };
  }

  it("revises it", async () => {
    const { store, unrelated, report } = await conversations();
    const use = run("run-9", {
      sessionId: unrelated,
      store,
      prompt: "Add a_0 = 5 to that report",
    });
    await use("sci_report_finalize", {
      report_id: report.reportId,
      final_answer_bullets: ["W = 5"],
    });
    expect(stored(report).summary.finalAnswerBullets).toEqual(["W = 5"]);
    expect(stored(report).followUps?.[0]).toMatchObject({
      question: "Add a_0 = 5 to that report",
      before: { summary: { finalAnswerBullets: ["W = 1"] } },
    });
    store.close();
  });

  it("goes on in the copy that a branch has of it", async () => {
    const { store, original, branch, report } = await conversations();
    const copy = branchSessionReport({
      projectRoot,
      parentSessionId: original,
      sessionId: branch,
      asked: ["Rate for xi = 1?"],
    })!;
    const use = run("run-2", {
      sessionId: branch,
      activeReportId: copy.reportId,
      store,
      prompt: "With a_0 = 5",
    });
    const reply = await use("sci_report_upsert_step", {
      ...step(9),
      report_id: report.reportId,
    });
    expect(JSON.parse(reply.content[0]?.text ?? "{}")).toMatchObject({
      report_id: copy.reportId,
    });
    expect(ids(stored(copy))).toEqual(["step-001", "step-009"]);
    expect(ids(stored(report))).toEqual(["step-001"]);
    // It reads that copy, too, by the name that its messages have for the original.
    const read = await use("sci_report_read", { report_id: report.reportId });
    expect(JSON.parse(read.content[0]?.text ?? "{}")).toMatchObject({
      report_id: copy.reportId,
      steps: [{ step_id: "step-001" }, { step_id: "step-009" }],
    });
    store.close();
  });

  it("goes on in a copy of its own for each report in a branch", async () => {
    const { store, original, branch, report } = await conversations();
    const second = await solved(
      "run-2",
      "Rate for chi = 1?",
      "W = 2",
      original,
    );
    // The first run of the branch goes on in the copy of the last report.
    const copy = branchSessionReport({
      projectRoot,
      parentSessionId: original,
      sessionId: branch,
      asked: ["Rate for xi = 1?", "Rate for chi = 1?"],
    })!;
    const use = later(copy, "run-3", "Correct the first problem", {
      sessionId: branch,
      store,
    });
    await use("sci_report_finalize", {
      report_id: report.reportId,
      final_answer_bullets: ["W = 1.1"],
    });
    expect(stored(report).followUps ?? []).toEqual([]);
    expect(stored(second).followUps ?? []).toEqual([]);
    expect(stored(copy)).toMatchObject({ status: "completed" });
    expect(stored(copy).followUps ?? []).toEqual([]);
    const own = listSciReports(projectRoot, branch).map(({ reportId }) =>
      readSciReport(projectRoot, reportId),
    );
    const first = own.find((one) => one?.goal.question === "Rate for xi = 1?");
    expect(first?.summary.finalAnswerBullets).toEqual(["W = 1.1"]);
    expect(stored(report).summary.finalAnswerBullets).toEqual(["W = 1"]);
    store.close();
  });

  it("is carried out for a sub-agent that works for that conversation", async () => {
    const { store, agent, report } = await conversations();
    const use = run("run-sub", { sessionId: agent, store, prompt: "Check it" });
    const reply = await use("sci_report_upsert_step", {
      ...step(9),
      report_id: report.reportId,
    });
    expect(reply.isError).toBeFalsy();
    expect(stored(report).steps.map(({ stepId }) => stepId)).toContain(
      "step-009",
    );
    expect(stored(report).followUps ?? []).toEqual([]);
    store.close();
  });
});

describe("a step that the model removes", () => {
  async function withThreeSteps() {
    const report = createGroundedSolveReport({
      projectRoot,
      projectId: "project",
      sessionId: "session",
      runId: "run-1",
      prompt: "Rate for xi = 1?",
    });
    const use = run("run-1", { activeReportId: report.reportId });
    for (const n of [1, 2, 3]) await use("sci_report_upsert_step", step(n));
    await use("sci_report_finalize", {
      final_answer_bullets: ["W = 1, by step-002"],
    });
    // Later messages are sent later than this.
    await new Promise((resolve) => setTimeout(resolve, 2));
    return stored(report);
  }

  it("is gone, and comes back in a branch without the message that removed it", async () => {
    const report = await withThreeSteps();
    const use = later(report, "run-2", "Remove the first two steps, please");
    await use("sci_report_upsert_step", { step_id: "step-001", delete: true });
    const reply = await use("sci_report_upsert_step", {
      step_id: "step-002",
      delete: true,
    });
    const said = JSON.parse(reply.content[0]?.text ?? "{}") as Record<
      string,
      unknown
    >;
    expect(said).toMatchObject({
      removed_step: "step-002",
      steps: ["step-003"],
      still_mentioned_in: ["the summary"],
    });
    expect(ids(stored(report))).toEqual(["step-003"]);

    const asked = stored(report).followUps?.[0]?.startedAt ?? "";
    const branch = branchSessionReport({
      projectRoot,
      parentSessionId: "session",
      sessionId: "branch",
      asked: ["Rate for xi = 1?"],
      leftOutAt: asked,
    });
    expect(ids(branch)).toEqual(["step-001", "step-002", "step-003"]);
    expect(branch?.steps[0]?.derivationMarkdown).toBe("Formula 1");
  });

  it("comes back in its place in a branch that lacks the step before it, too", async () => {
    const report = await withThreeSteps();
    const use = later(report, "run-2", "With the correction");
    await use("sci_report_upsert_step", { ...step(1), step_id: "step-001a" });
    await use("sci_report_upsert_step", { step_id: "step-002", delete: true });
    expect(ids(stored(report))).toEqual(["step-001", "step-001a", "step-003"]);
    const branch = branchSessionReport({
      projectRoot,
      parentSessionId: "session",
      sessionId: "branch",
      asked: ["Rate for xi = 1?"],
      leftOutAt: stored(report).followUps?.[0]?.startedAt,
    });
    expect(ids(branch)).toEqual(["step-001", "step-002", "step-003"]);
  });

  it("leaves no trace of a step that the same message has written", async () => {
    const report = await withThreeSteps();
    const use = later(report, "run-2", "Try another way");
    await use("sci_report_upsert_step", step(4));
    await use("sci_report_upsert_step", { step_id: "step-004", delete: true });
    expect(ids(stored(report))).toEqual(["step-001", "step-002", "step-003"]);
    expect(stored(report).followUps?.[0]?.steps ?? []).toEqual([]);
  });

  it("is named with the steps that there are if there is none like it", async () => {
    const report = await withThreeSteps();
    const use = later(report, "run-2", "Remove step 7");
    await expect(
      use("sci_report_upsert_step", { step_id: "step-007", delete: true }),
    ).rejects.toThrow(
      "Nothing was removed. The report has no step-007; it has step-001, step-002, step-003.",
    );
  });

  it.each([
    ["was new then", step(4), "step-004", ["step-001", "step-002", "step-003"]],
    [
      "was written anew then",
      { ...step(1), derivation_markdown: "Formula 1, anew" },
      "step-001",
      ["step-001", "step-002", "step-003"],
    ],
  ])(
    "is in a branch before the message where it %s, as it was",
    async (_, written, removed, expected) => {
      const report = await withThreeSteps();
      await later(
        report,
        "run-2",
        "Improve it",
      )("sci_report_upsert_step", written);
      const branchedAt = stored(report).followUps?.[0]?.startedAt ?? "";
      await later(
        stored(report),
        "run-3",
        "Remove it",
      )("sci_report_upsert_step", { step_id: removed, delete: true });
      const branch = branchSessionReport({
        projectRoot,
        parentSessionId: "session",
        sessionId: "branch",
        asked: ["Rate for xi = 1?"],
        leftOutAt: branchedAt,
      });
      expect(ids(branch)).toEqual(expected);
      expect(branch?.steps[0]?.derivationMarkdown).toBe("Formula 1");
    },
  );

  it("stays gone when the rest of its message gets a report of its own", async () => {
    const report = await withThreeSteps();
    const use = later(report, "run-2", "Remove step 2. Then solve chi = 1");
    await use("sci_report_upsert_step", { step_id: "step-002", delete: true });
    const reply = await use("sci_report_init", {
      title: "Rate for chi = 1",
      question: "Rate for chi = 1?",
      new_report: true,
    });
    const text = reply.content[0]?.text ?? "{}";
    const { report_id } = JSON.parse(text) as { report_id: string };
    expect(ids(stored(report))).toEqual(["step-001", "step-003"]);
    expect(report_id).not.toBe(report.reportId);
    expect(ids(readSciReport(projectRoot, report_id))).toEqual([]);
    expect(text).not.toContain("step-002");
  });

  it("does not leave its computation to another step", async () => {
    await fs.mkdir(path.join(projectRoot, "runs"), { recursive: true });
    await fs.writeFile(
      path.join(projectRoot, "runs", "calc-1.json"),
      JSON.stringify({
        run_id: "calc-1",
        task: { operation: "sweep" },
        result: { status: "success" },
      }),
    );
    const report = await withThreeSteps();
    const use = later(report, "run-2", "Plot it");
    await use("sci_report_upsert_step", { ...step(4), run_ids: ["calc-1"] });
    await use("sci_report_upsert_step", { step_id: "step-004", delete: true });
    reconcileSolveReportAfterRun(projectRoot, report.reportId, {
      finalText: "Done",
      executedRunIds: ["calc-1"],
      before: report,
    });
    expect(stored(report).steps.flatMap(({ runIds }) => runIds ?? [])).toEqual(
      [],
    );
  });
});
