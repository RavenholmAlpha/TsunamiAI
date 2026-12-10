import type {
  ApprovalSummary,
  AppSnapshot,
  RunEvent,
} from "../shared/contracts";
import { reduceApprovals } from "./approvalQueue";

export function approvalEvent(item: ApprovalSummary): RunEvent {
  return {
    eventId: item.id,
    sequence: 0,
    timestamp: item.createdAt,
    schemaVersion: 1,
    projectId: item.projectId,
    sessionId: item.sessionId,
    runId: item.runId,
    agentId: item.agentId,
    type: "approval.created",
    payload: { ...item, approvalId: item.id },
  };
}

/** Apply only events newer than the authoritative snapshot, including resolutions. */
export function recoverApprovals(
  snapshot: AppSnapshot,
  buffered: readonly RunEvent[],
): readonly RunEvent[] {
  if (snapshot.schemaVersion !== 2 || !snapshot.pendingApprovals) return [];
  return buffered
    .filter((event) => event.sequence > (snapshot.snapshotSequence ?? 0))
    .sort((a, b) => a.sequence - b.sequence)
    .reduce<readonly RunEvent[]>(
      (queue, event) => reduceApprovals(queue, event),
      snapshot.pendingApprovals.map(approvalEvent),
    );
}
