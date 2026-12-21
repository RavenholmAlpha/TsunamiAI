import { AGENT_MODES, type QueuedMessageInput } from "../shared/contracts.js";

export interface MessageSubmission extends QueuedMessageInput {
  projectId: string;
  clearInput: boolean;
}

const KEY = "tsunami.messageSubmissions.v1";
const PREFIX = "tsunami.messageSubmission.v2:";
export const SUBMISSION_LOCK_PREFIX = "tsunami-message-submission:";
type SubmissionReadStorage = Pick<Storage, "getItem"> &
  Partial<Pick<Storage, "key" | "length">>;

function parsed(storage: Pick<Storage, "getItem">, key: string): unknown {
  try {
    return JSON.parse(storage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function validSubmission(value: unknown): MessageSubmission | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const item = value as MessageSubmission;
  if (
    typeof item.sessionId !== "string" ||
    !item.sessionId ||
    typeof item.id !== "string" ||
    !item.id ||
    typeof item.projectId !== "string" ||
    typeof item.prompt !== "string" ||
    !item.prompt.trim() ||
    !AGENT_MODES.includes(item.mode) ||
    !["ask", "auto", "full", "yolo"].includes(item.permissionMode) ||
    typeof item.clearInput !== "boolean" ||
    (item.providerId !== undefined && typeof item.providerId !== "string") ||
    (item.providerVersion !== undefined &&
      typeof item.providerVersion !== "string") ||
    (item.goalId !== undefined && typeof item.goalId !== "string") ||
    !Array.isArray(item.attachmentIds) ||
    item.attachmentIds.length > 8 ||
    item.attachmentIds.some(
      (id) => typeof id !== "string" || !id.startsWith("att_"),
    )
  )
    return undefined;
  return item;
}

export function readMessageSubmissions(
  storage: SubmissionReadStorage,
): Record<string, MessageSubmission> {
  const raw = parsed(storage, KEY);
  const submissions: Record<string, MessageSubmission> = Object.create(null);
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [sessionId, value] of Object.entries(raw)) {
      const item = validSubmission(value);
      if (item?.sessionId === sessionId) submissions[item.id] = item;
    }
  }
  for (let index = 0; index < (storage.length ?? 0); index++) {
    const key = storage.key?.(index);
    if (!key?.startsWith(PREFIX)) continue;
    try {
      const id = decodeURIComponent(key.slice(PREFIX.length));
      const item = validSubmission(parsed(storage, key));
      if (item?.id === id) submissions[id] = item;
      else delete submissions[id];
    } catch {
      // Other request identities remain recoverable if one key is corrupt.
    }
  }
  return submissions;
}

/** The fate of an earlier message of the session has to be settled first. */
export class UnconfirmedSubmissionError extends Error {}

export function createMessageSubmission(
  storage: SubmissionReadStorage & Pick<Storage, "setItem">,
  input: Omit<MessageSubmission, "id">,
): MessageSubmission {
  const submissions = readMessageSubmissions(storage);
  const pending = Object.values(submissions).find(
    (item) => item.sessionId === input.sessionId,
  );
  if (pending) {
    const { id: _id, ...previous } = pending;
    if (JSON.stringify(previous) !== JSON.stringify(input))
      throw new UnconfirmedSubmissionError(
        "A previous submission is unconfirmed. Check, retry, or cancel it before sending another task.",
      );
    return pending;
  }
  const submission = { id: crypto.randomUUID(), ...input };
  storage.setItem(
    `${PREFIX}${encodeURIComponent(submission.id)}`,
    JSON.stringify(submission),
  );
  return submission;
}

export async function createLockedMessageSubmission(
  input: Omit<MessageSubmission, "id">,
): Promise<MessageSubmission> {
  if (!navigator.locks)
    throw new Error(
      "This environment cannot safely coordinate message submissions.",
    );
  return navigator.locks.request(
    `${SUBMISSION_LOCK_PREFIX}${input.sessionId}`,
    () => createMessageSubmission(window.localStorage, input),
  );
}

export function removeMessageSubmission(
  storage: SubmissionReadStorage & Pick<Storage, "setItem">,
  submission: MessageSubmission,
): void {
  const submissions = readMessageSubmissions(storage);
  if (submissions[submission.id]?.sessionId !== submission.sessionId) return;
  storage.setItem(`${PREFIX}${encodeURIComponent(submission.id)}`, "null");
}
