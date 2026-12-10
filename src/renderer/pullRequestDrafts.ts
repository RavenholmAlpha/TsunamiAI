export interface PullRequestDraft {
  title: string;
  body: string;
  base: string;
  draft: boolean;
}
export const EMPTY_PR_DRAFT: PullRequestDraft = {
  title: "",
  body: "",
  base: "",
  draft: false,
};
const key = (projectId: string) =>
  `tsunami.prDraft.v1:${encodeURIComponent(projectId)}`;
function valid(value: unknown): value is PullRequestDraft {
  if (!value || typeof value !== "object") return false;
  const item = value as PullRequestDraft;
  return (
    typeof item.title === "string" &&
    item.title.length <= 2000 &&
    typeof item.body === "string" &&
    item.body.length <= 200000 &&
    typeof item.base === "string" &&
    item.base.length <= 1000 &&
    typeof item.draft === "boolean"
  );
}
export function readPrDraft(
  storage: Pick<Storage, "getItem">,
  projectId: string,
): PullRequestDraft {
  const raw = storage.getItem(key(projectId));
  if (!raw) return { ...EMPTY_PR_DRAFT };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Saved PR draft is invalid");
  }
  if (!valid(parsed)) throw new Error("Saved PR draft is invalid");
  return {
    title: parsed.title,
    body: parsed.body,
    base: parsed.base,
    draft: parsed.draft,
  };
}
export function writePrDraft(
  storage: Pick<Storage, "setItem">,
  projectId: string,
  draft: PullRequestDraft,
): void {
  if (!valid(draft)) throw new Error("PR draft exceeds storage limits");
  storage.setItem(key(projectId), JSON.stringify(draft));
}
export function clearMatchingPrDraft(
  storage: Pick<Storage, "getItem" | "removeItem">,
  projectId: string,
  submitted: PullRequestDraft,
): boolean {
  if (
    JSON.stringify(readPrDraft(storage, projectId)) !==
    JSON.stringify(submitted)
  )
    return false;
  storage.removeItem(key(projectId));
  return true;
}
