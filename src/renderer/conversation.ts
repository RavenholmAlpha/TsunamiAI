import type { Message, RunChange, RunSummary } from "../shared/contracts";
import { parseToolCall } from "./toolCards";

export interface FileChange {
  path: string;
  added: number;
  removed: number;
}

export type TurnBlock =
  | { kind: "message"; message: Message }
  | { kind: "changes"; id: string; changes: RunChange[] }
  | {
      kind: "activity";
      id: string;
      calls: { call: Message; result?: Message }[];
      changes: FileChange[];
    };

const EDIT_TOOLS = new Set(["edit", "write", "write_file", "apply_patch"]);

/**
 * Fold a transcript so each assistant turn shows its final answer, with the
 * tool calls that produced it collapsed into one activity block. File edits
 * inside that block are summarised as added/removed lines.
 */
export function groupTranscript(
  messages: readonly Message[],
  runs: readonly RunSummary[] = [],
): TurnBlock[] {
  const blocks: TurnBlock[] = [];
  const runsByMessage = new Map(
    runs
      .filter((run) => run.userMessageId)
      .map((run) => [run.userMessageId, run]),
  );
  let currentRun: RunSummary | undefined;
  let activity: Extract<TurnBlock, { kind: "activity" }> | undefined;
  const flush = () => {
    if (activity && activity.calls.length > 0) blocks.push(activity);
    activity = undefined;
  };
  const finishTurn = () => {
    flush();
    if (currentRun?.changes !== undefined)
      blocks.push({
        kind: "changes",
        id: currentRun.id,
        changes: currentRun.changes,
      });
  };
  for (const message of messages) {
    if (message.role === "user") {
      finishTurn();
      currentRun = runsByMessage.get(message.id);
    }
    if (message.role === "tool") {
      // Calls of one answer run side by side and end in any order: the id says
      // which call a result answers. Without one, the order of the calls has to.
      const answered = (pair: { call: Message; result?: Message }) =>
        !pair.result &&
        (message.toolCallId
          ? pair.call.toolCallId === message.toolCallId
          : !message.toolName || pair.call.toolName === message.toolName);
      let pending = activity?.calls.find(answered);
      // A stopped run keeps what it had said before the calls that the stop ended have
      // answered: their rows are above that text.
      for (let at = blocks.length - 1; !pending && at >= 0; at--) {
        const above = blocks[at]!;
        if (above.kind === "message" && above.message.role === "user") break;
        if (above.kind === "activity") pending = above.calls.find(answered);
      }
      if (pending) pending.result = message;
      else {
        activity ??= emptyActivity(message.id);
        activity.calls.push({
          call: {
            ...message,
            role: "assistant",
            toolState: "prepared",
            text: message.toolName ?? "tool",
          },
          result: message,
        });
      }
      continue;
    }
    if (message.role === "assistant" && message.toolState === "prepared") {
      activity ??= emptyActivity(message.id);
      activity.calls.push({ call: message });
      const change = changeFor(message);
      if (change && currentRun?.changes === undefined)
        mergeChange(activity.changes, change);
      continue;
    }
    flush();
    blocks.push({ kind: "message", message });
  }
  finishTurn();
  return blocks;
}

function emptyActivity(id: string): Extract<TurnBlock, { kind: "activity" }> {
  return { kind: "activity", id, calls: [], changes: [] };
}

function changeFor(message: Message): FileChange | undefined {
  if (!message.toolName || !EDIT_TOOLS.has(message.toolName)) return undefined;
  const parsed = parseToolCall(message.text, message.toolName);
  if (!parsed) return undefined;
  const path =
    stringArg(parsed.args, "path") ??
    stringArg(parsed.args, "filePath") ??
    stringArg(parsed.args, "target") ??
    parsed.summary;
  if (!path) return undefined;
  const diff = parsed.diff ?? [];
  return {
    path,
    added: diff.filter((line) => line.kind === "add").length,
    removed: diff.filter((line) => line.kind === "del").length,
  };
}

function stringArg(
  args: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = args[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function mergeChange(changes: FileChange[], next: FileChange): void {
  const existing = changes.find((change) => change.path === next.path);
  if (existing) {
    existing.added += next.added;
    existing.removed += next.removed;
  } else changes.push({ ...next });
}
