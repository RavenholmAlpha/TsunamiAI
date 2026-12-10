export const VERIFICATION_OPERATION_EVENT =
  "tsunami:goal-verification-operation";
export interface PendingVerificationOperation {
  operationId: string;
  goalId: string;
  criterionId?: string;
  criteriaRevision?: string;
  criterionText?: string;
}
export function verificationOperationKey(goalId: string): string {
  return "tsunami.goal-verification-operation:" + goalId;
}
export function readVerificationOperation(
  goalId: string,
): PendingVerificationOperation | undefined {
  try {
    const key = verificationOperationKey(goalId);
    const operationId = window.localStorage.getItem(key);
    if (!operationId) return undefined;
    let context: Partial<PendingVerificationOperation> = {};
    try {
      context =
        JSON.parse(window.localStorage.getItem(key + ":context") ?? "null") ??
        {};
    } catch {}
    return context.goalId === goalId && context.operationId === operationId
      ? {
          operationId,
          goalId,
          criterionId:
            typeof context.criterionId === "string"
              ? context.criterionId
              : undefined,
          criteriaRevision:
            typeof context.criteriaRevision === "string"
              ? context.criteriaRevision
              : undefined,
          criterionText:
            typeof context.criterionText === "string"
              ? context.criterionText
              : undefined,
        }
      : { operationId, goalId };
  } catch {
    return undefined;
  }
}
export function persistVerificationOperation(
  value: PendingVerificationOperation,
): void {
  const key = verificationOperationKey(value.goalId);
  window.localStorage.setItem(key, value.operationId);
  window.localStorage.setItem(key + ":context", JSON.stringify(value));
  window.dispatchEvent(new Event(VERIFICATION_OPERATION_EVENT));
}
export function clearVerificationOperation(
  goalId: string,
  expectedOperationId: string,
): boolean {
  const key = verificationOperationKey(goalId);
  if (window.localStorage.getItem(key) !== expectedOperationId) return false;
  window.localStorage.removeItem(key);
  window.localStorage.removeItem(key + ":context");
  window.dispatchEvent(new Event(VERIFICATION_OPERATION_EVENT));
  return true;
}
