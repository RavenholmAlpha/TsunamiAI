import crypto from "node:crypto";
import type {
  Goal,
  GoalQuality,
  ReviewRecord,
  VerificationRecord,
} from "../shared/contracts.js";
import type { RuntimeStore } from "./store.js";
export function goalCriteria(goal: Goal) {
  const criteriaRevision = crypto
    .createHash("sha256")
    .update(JSON.stringify(goal.acceptanceCriteria))
    .digest("hex");
  return {
    criteriaRevision,
    criteria: goal.acceptanceCriteria.map((text, i) => ({
      id:
        "criterion_" +
        crypto
          .createHash("sha256")
          .update(i + ":" + text)
          .digest("hex")
          .slice(0, 16),
      text,
    })),
  };
}
export function goalActions(goal: Goal): string[] {
  switch (goal.status) {
    case "draft":
      return ["start", "cancel"];
    case "active":
    case "awaiting_approval": {
      const quality = goal.quality;
      const digest = quality?.verifications.at(-1)?.worktreeDigest ?? "";
      const review = quality?.reviews
        .filter(
          (r) =>
            r.criteriaRevision === quality.criteriaRevision &&
            r.worktreeDigest === digest,
        )
        .at(-1);
      const ready =
        quality &&
        quality.criteria.length > 0 &&
        !missingVerification(quality, digest).length &&
        review?.independent &&
        review.verdict === "pass" &&
        !review.findings.length &&
        !goal.blockers.length;
      return [
        "pause",
        "cancel",
        "verify",
        ...(ready ? ["complete"] : []),
        "accept_unverified",
        "block",
      ];
    }
    case "paused":
      return ["resume", "cancel"];
    case "blocked":
      return ["resolve_blockers", "cancel"];
    case "failed":
    case "budget_exceeded":
      return ["cancel"];
    default:
      return [];
  }
}
export function readGoalQuality(store: RuntimeStore, goal: Goal): GoalQuality {
  const saved = store.getDocument?.<GoalQuality>("goal-quality", goal.id);
  return {
    ...saved,
    ...goalCriteria(goal),
    verifications: saved?.verifications ?? [],
    reviews: saved?.reviews ?? [],
    ...(goal.status === "completed" && !saved?.completionKind
      ? { completionKind: "legacy_unverified" as const }
      : {}),
  };
}
export function recordVerification(
  store: RuntimeStore,
  goal: Goal,
  record: VerificationRecord,
): GoalQuality {
  const quality = readGoalQuality(store, goal);
  if (
    !record ||
    [
      record.id,
      record.criterionId,
      record.criteriaRevision,
      record.runId,
      record.command,
      record.startedAt,
      record.endedAt,
      record.outputRef,
      record.summary,
      record.worktreeDigest,
      record.source,
    ].some((value) => typeof value !== "string") ||
    (record.exitCode !== null && !Number.isSafeInteger(record.exitCode))
  )
    throw new Error("Invalid verification metadata");
  if (
    !quality.criteria.some((c) => c.id === record.criterionId) ||
    record.criteriaRevision !== quality.criteriaRevision
  )
    throw new Error("Invalid or stale criterion evidence");
  const run = store.getRun(record.runId);
  if (!run || store.getSession(run.sessionId)?.projectId !== goal.projectId)
    throw new Error("Evidence run does not belong to goal project");
  if (
    !["pass", "fail", "not_run"].includes(record.result) ||
    !record.id ||
    !record.command ||
    !record.source ||
    !record.outputRef ||
    !record.worktreeDigest ||
    !Number.isFinite(Date.parse(record.startedAt)) ||
    !Number.isFinite(Date.parse(record.endedAt)) ||
    Date.parse(record.endedAt) < Date.parse(record.startedAt)
  )
    throw new Error("Verification requires attributable execution metadata");
  if (
    record.result === "pass" &&
    (record.exitCode !== 0 || run.status !== "succeeded")
  )
    throw new Error("Failed or unexecuted command cannot pass verification");
  if (quality.verifications.some((r) => r.id === record.id)) {
    if (
      JSON.stringify(quality.verifications.find((r) => r.id === record.id)) !==
      JSON.stringify(record)
    )
      throw new Error("Evidence ID conflict");
    return quality;
  }
  quality.verifications.push(record);
  store.saveDocument("goal-quality", goal.id, quality);
  return quality;
}
export function recordReview(
  store: RuntimeStore,
  goal: Goal,
  record: ReviewRecord,
): GoalQuality {
  const quality = readGoalQuality(store, goal);
  if (
    !record ||
    [
      record.id,
      record.reviewer,
      record.worktreeDigest,
      record.criteriaRevision,
      record.timestamp,
    ].some((value) => typeof value !== "string") ||
    typeof record.independent !== "boolean"
  )
    throw new Error("Invalid review metadata");
  if (
    !record.id ||
    !record.reviewer ||
    !record.worktreeDigest ||
    record.criteriaRevision !== quality.criteriaRevision ||
    !["pass", "needs_revision", "reject"].includes(record.verdict) ||
    !Array.isArray(record.findings) ||
    record.findings.some((finding) => typeof finding !== "string") ||
    !Number.isFinite(Date.parse(record.timestamp))
  )
    throw new Error("Invalid review record");
  if (quality.reviews.some((r) => r.id === record.id))
    throw new Error("Review ID already exists");
  quality.reviews.push(record);
  store.saveDocument("goal-quality", goal.id, quality);
  return quality;
}
export function missingVerification(
  quality: GoalQuality,
  digest: string,
): string[] {
  return quality.criteria
    .filter((c) => {
      const records = quality.verifications.filter(
        (r) =>
          r.criterionId === c.id &&
          r.criteriaRevision === quality.criteriaRevision &&
          r.worktreeDigest === digest,
      );
      return (
        records.at(-1)?.result !== "pass" || records.at(-1)?.exitCode !== 0
      );
    })
    .map((c) => c.id);
}
