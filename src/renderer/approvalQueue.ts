import type { RunEvent } from "../shared/contracts";

const TERMINAL = new Set([
  "run.finished",
  "run.failed",
  "run.cancelled",
  "run.interrupted",
  "run.unknown",
]);

/**
 * Pending approvals, oldest first. Concurrent runs can each wait on an
 * approval; keeping a queue means a second request never hides the first.
 */
export function reduceApprovals(
  queue: readonly RunEvent[],
  event: RunEvent,
): readonly RunEvent[] {
  if (event.type === "approval.created") {
    const id = event.payload.approvalId;
    if (queue.some((item) => item.payload.approvalId === id)) return queue;
    return [...queue, event];
  }
  if (event.type === "approval.resolved")
    return removeApproval(queue, event.payload.approvalId);
  if (TERMINAL.has(event.type) && event.runId) {
    const next = queue.filter((item) => item.runId !== event.runId);
    return next.length === queue.length ? queue : next;
  }
  return queue;
}

export function removeApproval(
  queue: readonly RunEvent[],
  approvalId: unknown,
): readonly RunEvent[] {
  const next = queue.filter((item) => item.payload.approvalId !== approvalId);
  return next.length === queue.length ? queue : next;
}

/** Distance from the bottom (px) within which the view keeps following. */
export const STICK_THRESHOLD_PX = 80;

export function isNearBottom(el: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_THRESHOLD_PX;
}
