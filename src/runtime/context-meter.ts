import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type {
  ContextUsage,
  ContextUsageCategories,
} from "../shared/contracts.js";

type Entry = {
  type?: string;
  id?: string;
  parentId?: string | null;
  cwd?: string;
  message?: {
    role?: string;
    timestamp?: number;
    content?: unknown;
    sections?: Record<string, string | null>;
    toolsAdded?: unknown;
    command?: string;
    output?: string;
    summary?: string;
  };
  summary?: string;
  content?: unknown;
  systemMessage?: Entry["message"];
  firstKeptEntryId?: string;
  firstKeptEntryIndex?: number;
  targetId?: string;
  replacement?: { content?: unknown } | null;
};

function estimate(value: unknown): number {
  if (typeof value === "string") return Math.ceil(value.length / 4);
  if (Array.isArray(value))
    return value.reduce<number>((sum, item) => sum + estimate(item), 0);
  if (value && typeof value === "object") {
    const item = value as Record<string, unknown>;
    if (item.type === "image") return 1200;
    if (item.type === "toolCall")
      return (
        estimate(item.name) + estimate(JSON.stringify(item.arguments ?? {}))
      );
    if (typeof item.text === "string") return estimate(item.text);
    if (typeof item.thinking === "string") return estimate(item.thinking);
  }
  return 0;
}

function account(
  message: NonNullable<Entry["message"]>,
  result: ContextUsageCategories,
): void {
  let tokens = estimate(message.content);
  if (message.role === "assistant" && Array.isArray(message.content)) {
    const calls = message.content.filter(
      (block) =>
        block &&
        typeof block === "object" &&
        "type" in block &&
        block.type === "toolCall",
    );
    const toolTokens = estimate(calls);
    result.tool += toolTokens;
    tokens -= toolTokens;
  }
  if (message.role === "bashExecution")
    tokens += estimate((message.command ?? "") + (message.output ?? ""));
  if (message.role === "branchSummary" || message.role === "compactionSummary")
    tokens += estimate(message.summary ?? "");
  if (message.role === "system") {
    tokens += estimate(
      Object.values(message.sections ?? {})
        .filter(Boolean)
        .join(""),
    );
    if (message.toolsAdded)
      tokens += estimate(JSON.stringify(message.toolsAdded));
    result.system += tokens;
  } else if (message.role === "user" || message.role === "custom")
    result.user += tokens;
  else if (message.role === "assistant") result.assistant += tokens;
  else if (message.role === "toolResult" || message.role === "bashExecution")
    result.tool += tokens;
  else if (
    message.role === "compactionSummary" ||
    message.role === "branchSummary"
  )
    result.summary += tokens;
}

/** Estimates the active Engine branch, not accumulated billing or UI messages. */
export async function readSessionContextUsage(input: {
  dataDir: string;
  sessionId: string;
  cwd: string;
  contextWindow: number | null;
  mode?: "native" | "smooth";
  systemPromptTokens?: number;
  smooth?: {
    phase: "global" | "transition";
    summary: string;
    cutoffTimestamp?: number;
  };
}): Promise<ContextUsage> {
  const categories: ContextUsageCategories = {
    system: 0,
    user: 0,
    tool: 0,
    assistant: 0,
    summary: 0,
    slidingWindow: 0,
  };
  const base: ContextUsage = {
    sessionId: input.sessionId,
    mode: input.mode ?? "native",
    contextWindow: input.contextWindow,
    estimated: true,
    categories,
    total: 0,
    source: "engine-session-estimate",
  };
  const dir = path.join(input.dataDir, "engine", input.sessionId, "sessions");
  let files: string[];
  try {
    files = (await readdir(dir)).filter((file) => file.endsWith(".jsonl"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return base;
    throw error;
  }
  const matches: Entry[][] = [];
  for (const file of files) {
    const raw = await readFile(path.join(dir, file), "utf8");
    const records: Entry[] = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        records.push(JSON.parse(line) as Entry);
      } catch {
        break;
      }
    }
    if (records[0]?.type !== "session" || records[0].id !== input.sessionId)
      continue;
    if (
      path.resolve(records[0].cwd ?? "").toLowerCase() !==
      path.resolve(input.cwd).toLowerCase()
    )
      throw new Error(
        "Engine session cwd differs from this project's root; refusing silent history reset",
      );
    matches.push(records);
  }
  if (matches.length === 0) return base;
  if (matches.length !== 1)
    throw new Error(
      "Ambiguous Engine session ID: multiple matching transcripts",
    );
  const records = matches[0];
  if (!records) return base;
  const entries = records
    .slice(1)
    .filter((entry) => typeof entry.id === "string");
  const byId = new Map<string, Entry>(
    entries.map((entry) => [entry.id!, entry]),
  );
  const branch: Entry[] = [];
  const seen = new Set<string>();
  let id: string | null | undefined = entries.at(-1)?.id;
  while (id && byId.has(id) && !seen.has(id)) {
    seen.add(id);
    const entry: Entry = byId.get(id)!;
    branch.push(entry);
    id = entry.parentId;
  }
  branch.reverse();
  const index = branch.map((entry) => entry.type).lastIndexOf("compaction");
  let visible = branch;
  if (index >= 0) {
    const compact = branch[index]!;
    const kept = compact.firstKeptEntryId
      ? branch.findIndex((entry) => entry.id === compact.firstKeptEntryId)
      : (compact.firstKeptEntryIndex ?? -1);
    visible = [
      compact,
      ...(kept >= 0 && kept < index
        ? branch
            .slice(kept, index)
            .filter((entry) => entry.message?.role !== "system")
        : []),
      ...branch.slice(index + 1),
    ];
  }
  const edits = new Map(
    visible
      .filter((entry) => entry.type === "context_edit")
      .map((entry) => [entry.targetId, entry.replacement]),
  );
  for (const entry of visible) {
    if (entry.type === "compaction") {
      if (entry.systemMessage) account(entry.systemMessage, categories);
      categories.summary += estimate(entry.summary ?? "");
    } else if (entry.type === "branch_summary") {
      categories.summary += estimate(entry.summary ?? "");
    } else if (entry.type === "custom_message") {
      categories.user += estimate(entry.content);
    } else if (entry.type === "message" && entry.message) {
      if (
        input.smooth?.cutoffTimestamp !== undefined &&
        entry.message.role !== "system" &&
        typeof entry.message.timestamp === "number" &&
        entry.message.timestamp < input.smooth.cutoffTimestamp
      )
        continue;
      const replacement = edits.get(entry.id);
      if (replacement === null) continue;
      account(
        replacement
          ? { ...entry.message, content: replacement.content }
          : entry.message,
        categories,
      );
    }
  }
  if (categories.system === 0 && input.systemPromptTokens)
    categories.system = input.systemPromptTokens;
  if (input.smooth || input.mode === "smooth") {
    if (input.smooth) {
      categories.summary = estimate(input.smooth.summary);
    }
    categories.slidingWindow =
      categories.user + categories.tool + categories.assistant;
  }
  const total =
    categories.system +
    categories.user +
    categories.tool +
    categories.assistant +
    categories.summary;
  return {
    ...base,
    categories,
    total,
    ...(input.smooth ? { phase: input.smooth.phase } : {}),
    source: "Engine JSONL estimate; system/tools may be partial",
  };
}
