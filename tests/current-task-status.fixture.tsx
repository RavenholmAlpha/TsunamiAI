import { maturitySnapshot } from "./maturity-workspace.fixture";
export function statusSnapshot(
  language: "zh-CN" | "en-US",
  status: "queued" | "running" | "waiting" | "idle" | "unknown",
) {
  const snapshot = structuredClone(maturitySnapshot);
  snapshot.settings.language = language;
  snapshot.activeRuns = snapshot.activeRuns!.filter(
    (run) => run.sessionId !== "s1" || !["idle", "unknown"].includes(status),
  );
  const current = snapshot.activeRuns.find((run) => run.sessionId === "s1");
  if (current && status !== "idle") current.status = status;
  snapshot.runs = structuredClone(snapshot.activeRuns);
  snapshot.sessions.find((session) => session.id === "s1")!.status =
    status === "waiting"
      ? "waiting"
      : status === "running"
        ? "running"
        : "idle";
  return snapshot;
}
