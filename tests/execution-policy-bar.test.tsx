import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ExecutionPolicyBar } from "../src/renderer/ExecutionPolicyBar";
import { GoalQualityDetails } from "../src/renderer/GoalQualityDetails";
import { SchedulePanel } from "../src/renderer/SchedulePanel";
import type {
  Goal,
  Language,
  RunSummary,
  ScheduleSummary,
} from "../src/shared/contracts";

function bar(language: Language, limits: Record<string, number>) {
  const run = {
    id: "run",
    sessionId: "session",
    status: "running",
    effectiveConfigStatus: "known",
    effectiveConfig: {
      revision: 1,
      projectRoot: "/project",
      permissionMode: "auto",
      executionMode: "trusted_local",
      source: "project",
      model: "model",
      limits,
    },
  } as unknown as RunSummary;
  const html = renderToStaticMarkup(
    <ExecutionPolicyBar
      language={language}
      cwd="/project"
      permission="auto"
      mode="trusted_local"
      onMode={() => undefined}
      request={() => new Promise(() => undefined)}
      run={run}
    />,
  );
  // The raw policy below the chips is JSON, not a statement to the user.
  return html.replace(/<pre>.*?<\/pre>/gs, "");
}

it("names no limit for a run that is held to none", () => {
  expect(bar("zh-CN", {})).not.toMatch(/上限|预算/);
  expect(bar("en-US", {})).not.toMatch(/limit|Budget/i);
});

it("says what the limits of a goal count", () => {
  const budget = { steps: 3, tokens: 400_000, timeMs: 600_000, concurrency: 1 };
  expect(bar("zh-CN", budget)).toContain(
    "运行次数上限: 3 · Token上限: 400000 · 活跃时间上限: 10 分钟 · 并发上限: 1",
  );
  expect(bar("en-US", budget)).toContain(
    "Run limit: 3 · Token limit: 400000 · Active time limit: 10 min · Concurrency limit: 1",
  );
});

it("calls the same limit a number of runs in the lists of schedules and goals", () => {
  const budget = { steps: 3, tokens: 400_000, timeMs: 600_000, concurrency: 1 };
  const schedule = {
    id: "schedule",
    projectId: "project",
    name: "nightly",
    intervalMs: 3_600_000,
    template: "go",
    enabled: true,
    missedPolicy: "skip",
    executionConfig: {
      revision: 1,
      projectRoot: "/project",
      permissionMode: "auto",
      executionMode: "trusted_local",
      source: "project",
      limits: budget,
    },
  } satisfies ScheduleSummary;
  const schedules = (title: string) =>
    renderToStaticMarkup(
      <SchedulePanel
        schedules={[schedule]}
        onRun={async () => undefined}
        labels={{ title }}
      />,
    );
  expect(schedules("自动任务")).toContain("<span>3 次运行 · ");
  expect(schedules("Automations")).toContain("<span>3 runs · ");

  const goal = {
    id: "goal",
    projectId: "project",
    objective: "goal",
    acceptanceCriteria: [],
    status: "active",
    budget,
    progress: "",
    evidence: [],
    blockers: [],
    continuationCount: 0,
    updatedAt: "2026-01-01T00:00:00.000Z",
  } satisfies Goal;
  const details = (zh: boolean) =>
    renderToStaticMarkup(
      <GoalQualityDetails
        goal={goal}
        zh={zh}
        request={() => new Promise(() => undefined)}
      />,
    );
  expect(details(true)).toContain("<span>运行次数</span><b>3</b>");
  expect(details(false)).toContain("<span>Runs</span><b>3</b>");
});
