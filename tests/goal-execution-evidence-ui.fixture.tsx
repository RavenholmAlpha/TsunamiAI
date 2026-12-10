import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { GoalQualityDetails } from "../src/renderer/GoalQualityDetails";
import type { Goal, HostMethod } from "../src/shared/contracts";
import "../src/renderer/styles.css";
const goalId = new URLSearchParams(location.search).get("goalId")!;
const zh = new URLSearchParams(location.search).get("language") === "zh-CN";
const trace: { method: string; params: Record<string, unknown> }[] = [];
const probe = { trace, dropRecordAck: false };
Object.assign(window, { evidenceFixture: probe });
function Fixture() {
  const [goal, setGoal] = useState<Goal>();
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    const snapshot = (await window.tsunami.request("snapshot")) as {
      goals: Goal[];
    };
    const next = snapshot.goals.find((item) => item.id === goalId);
    if (!next) throw new Error("Goal missing from authoritative snapshot");
    setGoal(next);
  }, []);
  const request = useCallback(
    async (method: HostMethod, params: Record<string, unknown>) => {
      trace.push({ method, params });
      const result = await window.tsunami.request(method, params);
      if (
        !["getRun", "getSession", "getGoalBudget", "getOperation"].includes(
          method,
        )
      )
        await refresh();
      if (method === "recordGoalVerification" && probe.dropRecordAck) {
        probe.dropRecordAck = false;
        throw new Error(
          JSON.stringify({
            code: "REQUEST_TIMEOUT",
            outcome: "unknown",
            operationId: params.operationId,
          }),
        );
      }
      return result;
    },
    [refresh],
  );
  useEffect(() => {
    void refresh().catch((error) => setError(String(error)));
  }, [refresh]);
  return (
    <main>
      {error && <p role="alert">{error}</p>}
      {goal ? (
        <>
          <h1>{goal.objective}</h1>
          <GoalQualityDetails goal={goal} request={request} zh={zh} />
        </>
      ) : (
        <p role="status">Loading</p>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
