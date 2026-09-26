import { useEffect, useState } from "react";
import type {
  Goal,
  GoalRunSummary,
  PermissionMode,
} from "../shared/contracts.js";

export type GoalRequest = (
  method:
    | "startGoal"
    | "pauseGoal"
    | "resumeGoal"
    | "cancelGoal"
    | "goalEvidence"
    | "completeGoal"
    | "attachGoalRun"
    | "recordGoalRunProgress"
    | "listGoalRuns",
  params: Record<string, unknown>,
) => Promise<unknown>;

export function goalActionForStatus(
  status: Goal["status"],
): "startGoal" | "pauseGoal" | "resumeGoal" | "cancelGoal" | undefined {
  if (status === "draft" || status === "blocked") return "startGoal";
  if (status === "active" || status === "awaiting_approval") return "pauseGoal";
  if (status === "paused") return "resumeGoal";
  return undefined;
}

export interface GoalPanelProps {
  goals: Goal[];
  projectId?: string;
  runs?: Record<string, GoalRunSummary[]>;
  onRequest: GoalRequest;
  onMultiAgent?: (
    projectId: string,
    tasks: string[],
    permissionMode: PermissionMode,
  ) => Promise<unknown>;
  onChanged?: () => Promise<void>;
}

/** Durable goal controls. Every mutation is routed through the Host request API. */
export function GoalPanel({
  goals,
  projectId,
  runs = {},
  onRequest,
  onMultiAgent,
  onChanged,
}: GoalPanelProps) {
  const [loadedRuns, setLoadedRuns] =
    useState<Record<string, GoalRunSummary[]>>(runs);
  useEffect(() => {
    let active = true;
    void Promise.all(
      goals.map(async (goal) => {
        try {
          const value = await onRequest("listGoalRuns", { goalId: goal.id });
          return [
            goal.id,
            Array.isArray(value) ? (value as GoalRunSummary[]) : [],
          ] as const;
        } catch {
          return [goal.id, []] as const;
        }
      }),
    ).then((entries) => {
      if (active) setLoadedRuns(Object.fromEntries(entries));
    });
    return () => {
      active = false;
    };
  }, [goals, onRequest]);
  const act = async (
    method: Parameters<GoalRequest>[0],
    goalId: string,
    extra: Record<string, unknown> = {},
  ) => {
    await onRequest(method, { goalId, ...extra });
    await onChanged?.();
  };
  const [tasksText, setTasksText] = useState("");
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentResult, setAgentResult] = useState<string>();
  const launchAgents = async () => {
    if (!projectId || !onMultiAgent) return;
    const tasks = tasksText
      .split(/\r?\n/)
      .map((task) => task.trim())
      .filter(Boolean);
    if (tasks.length === 0) return;
    setAgentBusy(true);
    try {
      const result = await onMultiAgent(projectId, tasks, "auto");
      setAgentResult(
        typeof result === "string" ? result : JSON.stringify(result, null, 2),
      );
      setTasksText("");
    } catch (reason) {
      setAgentResult(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setAgentBusy(false);
    }
  };
  return (
    <section className="product-panel goal-panel" aria-label="Goal lifecycle">
      <div className="product-panel-head">
        <div>
          <span className="eyebrow">GOALS</span>
          <h2>Persistent goals</h2>
        </div>
      </div>
      {goals.length === 0 && (
        <p className="panel-empty-text">
          No goals yet. Create one from the composer.
        </p>
      )}
      <div className="product-list">
        {goals.map((goal) => {
          const action = goalActionForStatus(goal.status);
          const goalRuns = loadedRuns[goal.id] ?? runs[goal.id] ?? [];
          return (
            <article className="product-row goal-row" key={goal.id}>
              <div className="product-row-main">
                <strong>{goal.objective}</strong>
                <small>
                  <span className={`tag ${goal.status}`}>{goal.status}</span>{" "}
                  {goal.progress || "No progress recorded"}
                </small>
                {goal.evidence.length > 0 && (
                  <small>Evidence: {goal.evidence.join(" · ")}</small>
                )}
              </div>
              <div className="product-row-actions">
                {action && (
                  <button onClick={() => void act(action, goal.id)}>
                    {action.replace("Goal", "")}
                  </button>
                )}
                {goal.status === "active" && (
                  <button onClick={() => void act("cancelGoal", goal.id)}>
                    Cancel
                  </button>
                )}
                {(goal.status === "active" || goal.status === "paused") && (
                  <button
                    onClick={() => {
                      const evidence = window.prompt("Evidence");
                      if (evidence?.trim())
                        void act("goalEvidence", goal.id, {
                          evidence: evidence.trim(),
                        });
                    }}
                  >
                    Add evidence
                  </button>
                )}
                {goal.status === "active" && (
                  <button
                    onClick={() => {
                      const runId = window.prompt("Run ID");
                      if (runId?.trim())
                        void act("attachGoalRun", goal.id, {
                          runId: runId.trim(),
                        });
                    }}
                  >
                    Attach run
                  </button>
                )}
                {goal.status === "active" && goalRuns.length > 0 && (
                  <button
                    onClick={() => {
                      const runId = window.prompt("Run ID", goalRuns[0]?.runId);
                      const progress = window.prompt("Progress");
                      if (runId?.trim() && progress?.trim())
                        void act("recordGoalRunProgress", goal.id, {
                          runId: runId.trim(),
                          progress: progress.trim(),
                          status: "active",
                        });
                    }}
                  >
                    Record progress
                  </button>
                )}
                {goal.status === "active" && goal.evidence.length > 0 && (
                  <button
                    onClick={() =>
                      void act("completeGoal", goal.id, {
                        evidence: goal.evidence,
                      })
                    }
                  >
                    Complete
                  </button>
                )}
              </div>
              {goalRuns.length > 0 && (
                <div className="goal-runs">
                  <small>Runs</small>
                  {goalRuns.map((run) => (
                    <span key={run.runId} className="tag">
                      {run.runId} · {run.status} · {run.progress || "—"}
                    </span>
                  ))}
                </div>
              )}
            </article>
          );
        })}
      </div>
      {onMultiAgent && (
        <div className="multi-agent-compose">
          <div>
            <span className="eyebrow">MULTI-AGENT</span>
            <h3>Launch parallel tasks</h3>
            <small>
              One task per line. Results and failures are returned by the Host.
            </small>
          </div>
          <textarea
            aria-label="Multi-agent tasks"
            value={tasksText}
            onChange={(event) => setTasksText(event.target.value)}
            placeholder="Inspect tests\nReview implementation"
            rows={3}
          />
          <button
            className="primary-button"
            disabled={agentBusy || !projectId || !tasksText.trim()}
            onClick={() => void launchAgents()}
          >
            {agentBusy ? "Launching…" : "Launch agents"}
          </button>
          {agentResult && (
            <pre className="panel-output" aria-live="polite">
              {agentResult}
            </pre>
          )}
        </div>
      )}
    </section>
  );
}
