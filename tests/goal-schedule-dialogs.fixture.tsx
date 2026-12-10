import { createRoot } from "react-dom/client";
import { GoalPanel } from "../src/renderer/GoalPanel.js";
import { SchedulePanel } from "../src/renderer/SchedulePanel.js";
import type {
  Goal,
  GoalRunSummary,
  ScheduleSummary,
} from "../src/shared/contracts.js";

type Request = { method: string; params: Record<string, unknown> };
declare global {
  interface Window {
    panelFixture: {
      requests: Request[];
      changes: number;
      pending: boolean;
      error?: string;
      refreshPending: boolean;
      resolve?: () => void;
      resolveRefresh?: () => void;
      mount: (panel: "goal" | "schedule") => void;
    };
  }
}

const goal: Goal = {
  id: "goal_1",
  projectId: "project_1",
  objective: "Ship the feature",
  acceptanceCriteria: ["verified output"],
  status: "active",
  budget: { steps: 10, tokens: 100, timeMs: 1_000, concurrency: 1 },
  progress: "",
  evidence: [],
  blockers: [],
  continuationCount: 0,
  updatedAt: new Date(0).toISOString(),
};
const runs: GoalRunSummary[] = [
  {
    goalId: goal.id,
    runId: "run_1",
    status: "succeeded",
    progress: "tests passed",
    tokens: 20,
    durationMs: 100,
    evidence: ["verified output"],
    startedAt: new Date(0).toISOString(),
    endedAt: new Date(1).toISOString(),
  },
];
const schedule: ScheduleSummary = {
  id: "schedule_1",
  projectId: "project_1",
  name: "Daily review",
  template: "Review the changes",
  intervalMs: 60_000,
  enabled: true,
  nextRunAt: new Date(0).toISOString(),
  missedPolicy: "skip",
};
const root = createRoot(document.getElementById("root")!);
const request = async (method: string, params: Record<string, unknown>) => {
  if (method === "listGoalRuns") return runs;
  if (method === "getGoalBudget")
    return { activeMs: 0, chargedTokens: 0, reservedTokens: 0, calls: [] };
  window.panelFixture.requests.push({ method, params });
  if (window.panelFixture.pending)
    await new Promise<void>((resolve) => {
      window.panelFixture.resolve = resolve;
    });
  if (window.panelFixture.error) throw new Error(window.panelFixture.error);
};
const changed = async () => {
  if (window.panelFixture.refreshPending)
    await new Promise<void>((resolve) => {
      window.panelFixture.resolveRefresh = resolve;
    });
  window.panelFixture.changes += 1;
};
window.panelFixture = {
  requests: [],
  changes: 0,
  pending: false,
  refreshPending: false,
  mount: (panel) => {
    root.render(
      panel === "goal" ? (
        <GoalPanel goals={[goal]} onRequest={request} onChanged={changed} />
      ) : (
        <SchedulePanel
          schedules={[schedule]}
          onRun={async () => undefined}
          onRequest={request}
          onChanged={changed}
          copy={{ edit: "Edit schedule" }}
        />
      ),
    );
  },
};
