const PREFIX = "tsunami.branchOperation.v1:";
const VERSION = 1;
export interface PendingBranch {
  version: 1;
  sourceProjectId: string;
  sourceSessionId: string;
  sourceMessageId: string;
  bodySha256: string;
  text: string;
  keepUserTurns: number;
  operationId: string;
  outcome: "prepared" | "unknown" | "not_started" | "failed" | "succeeded";
  target?: { id: string; projectId: string; parentSessionId?: string };
}
export type BranchStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export function branchOperationKey(
  sourceSessionId: string,
  sourceMessageId: string,
): string {
  return (
    PREFIX +
    encodeURIComponent(sourceSessionId) +
    ":" +
    encodeURIComponent(sourceMessageId)
  );
}
export function readPendingBranch(
  storage: Pick<Storage, "getItem">,
  sourceSessionId: string,
  sourceMessageId: string,
): PendingBranch | undefined {
  const raw = storage.getItem(
    branchOperationKey(sourceSessionId, sourceMessageId),
  );
  if (raw === null) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(
      "A saved branch operation is unreadable; no new fork was started.",
    );
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(
      "A saved branch operation is invalid; no new fork was started.",
    );
  const item = value as PendingBranch;
  if (
    item.version !== VERSION ||
    item.sourceSessionId !== sourceSessionId ||
    item.sourceMessageId !== sourceMessageId ||
    typeof item.sourceProjectId !== "string" ||
    !item.sourceProjectId ||
    typeof item.bodySha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(item.bodySha256) ||
    typeof item.text !== "string" ||
    typeof item.operationId !== "string" ||
    !item.operationId ||
    !Number.isSafeInteger(item.keepUserTurns) ||
    item.keepUserTurns < 0 ||
    !["prepared", "unknown", "not_started", "failed", "succeeded"].includes(
      item.outcome,
    )
  )
    throw new Error(
      "A saved branch operation is invalid; no new fork was started.",
    );
  if (
    item.target &&
    (!item.target.id ||
      !item.target.projectId ||
      item.target.parentSessionId !== sourceSessionId)
  )
    throw new Error(
      "A saved branch target is invalid; no new fork was started.",
    );
  return item;
}
export async function branchBodySha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}
export function readPendingBranches(
  storage: Pick<Storage, "length" | "key" | "getItem"> &
    Partial<Pick<Storage, "removeItem">>,
): PendingBranch[] {
  const records: PendingBranch[] = [];
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key?.startsWith(PREFIX)) keys.push(key);
  }
  for (const key of keys) {
    try {
      const parsed = JSON.parse(
        storage.getItem(key) ?? "null",
      ) as PendingBranch | null;
      if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        parsed.version === VERSION &&
        typeof parsed.sourceSessionId === "string" &&
        parsed.sourceSessionId &&
        typeof parsed.sourceMessageId === "string" &&
        parsed.sourceMessageId
      ) {
        const record = readPendingBranch(
          storage,
          parsed.sourceSessionId,
          parsed.sourceMessageId,
        );
        if (record) records.push(record);
      } else {
        storage.removeItem?.(key);
      }
    } catch {
      try {
        storage.removeItem?.(key);
      } catch {
        // Ignore storage removal errors in restricted environments.
      }
    }
  }
  return records;
}
export function persistPendingBranch(
  storage: BranchStorage,
  item: PendingBranch,
): void {
  storage.setItem(
    branchOperationKey(item.sourceSessionId, item.sourceMessageId),
    JSON.stringify(item),
  );
}
export function clearPendingBranch(
  storage: BranchStorage,
  item: Pick<PendingBranch, "sourceSessionId" | "sourceMessageId">,
): void {
  storage.removeItem(
    branchOperationKey(item.sourceSessionId, item.sourceMessageId),
  );
}
export function parseForkTarget(
  value: unknown,
  sourceSessionId: string,
): PendingBranch["target"] | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const result = value as Record<string, unknown>;
  if (
    typeof result.id !== "string" ||
    typeof result.projectId !== "string" ||
    result.parentSessionId !== sourceSessionId
  )
    return undefined;
  return {
    id: result.id,
    projectId: result.projectId,
    parentSessionId: sourceSessionId,
  };
}
