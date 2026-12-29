import fs from "node:fs/promises";
import path from "node:path";
import { samePath } from "./paths.js";

const MUTATING_BIFURCATION_TOOLS = new Set([
  "write",
  "edit",
  "write_file",
  "bash",
  "powershell",
  "run_command",
  "aitl_reg_intent",
  "sci_run_script",
]);

function entryCallsMutatingTool(entry: Record<string, unknown>): boolean {
  if (entry.type !== "message") return false;
  const msg = entry.message;
  if (!msg || typeof msg !== "object") return false;
  const record = msg as Record<string, unknown>;
  if (record.role !== "assistant") return false;
  const content = record.content;
  if (!Array.isArray(content)) return false;
  return content.some((block) => {
    if (!block || typeof block !== "object") return false;
    const item = block as Record<string, unknown>;
    const type = item.type;
    const name =
      typeof item.name === "string"
        ? item.name
        : typeof item.toolName === "string"
          ? item.toolName
          : "";
    return (
      (type === "toolCall" || type === "tool_use" || type === "tool-call") &&
      MUTATING_BIFURCATION_TOOLS.has(name)
    );
  });
}

function isAssistantMessage(entry: Record<string, unknown>): boolean {
  if (entry.type !== "message") return false;
  const msg = entry.message;
  if (!msg || typeof msg !== "object") return false;
  return (msg as Record<string, unknown>).role === "assistant";
}

function isToolResultEntry(entry: Record<string, unknown>): boolean {
  if (entry.type !== "message") return false;
  const msg = entry.message;
  if (!msg || typeof msg !== "object") return false;
  const record = msg as Record<string, unknown>;
  if (record.role === "toolResult" || record.role === "tool") return true;
  if (record.role === "user" && Array.isArray(record.content)) {
    return record.content.some((block) => {
      if (!block || typeof block !== "object") return false;
      const t = (block as Record<string, unknown>).type;
      return t === "tool_result" || t === "toolResult";
    });
  }
  return false;
}

function extractAssistantToolCalls(entry: Record<string, unknown>): {
  count: number;
  ids: string[];
} {
  if (!isAssistantMessage(entry)) return { count: 0, ids: [] };
  const record = entry.message as Record<string, unknown>;
  if (!Array.isArray(record.content)) return { count: 0, ids: [] };
  let count = 0;
  const ids: string[] = [];
  for (const block of record.content) {
    if (!block || typeof block !== "object") continue;
    const item = block as Record<string, unknown>;
    const type = item.type;
    if (type === "toolCall" || type === "tool_use" || type === "tool-call") {
      count += 1;
      const id =
        typeof item.id === "string" && item.id.trim()
          ? item.id.trim()
          : typeof item.toolCallId === "string" && item.toolCallId.trim()
            ? item.toolCallId.trim()
            : undefined;
      if (id) ids.push(id);
    }
  }
  return { count, ids };
}

function extractToolResultInfo(entry: Record<string, unknown>): {
  count: number;
  ids: string[];
} {
  if (!isToolResultEntry(entry)) return { count: 0, ids: [] };
  const record = entry.message as Record<string, unknown>;
  const ids: string[] = [];
  const directId =
    typeof record.toolCallId === "string" && record.toolCallId.trim()
      ? record.toolCallId.trim()
      : typeof record.tool_call_id === "string" && record.tool_call_id.trim()
        ? record.tool_call_id.trim()
        : typeof record.tool_use_id === "string" && record.tool_use_id.trim()
          ? record.tool_use_id.trim()
          : undefined;
  if (directId) ids.push(directId);

  let blockResultCount = 0;
  if (Array.isArray(record.content)) {
    for (const block of record.content) {
      if (!block || typeof block !== "object") continue;
      const item = block as Record<string, unknown>;
      if (item.type === "tool_result" || item.type === "toolResult") {
        blockResultCount += 1;
        const bid =
          typeof item.tool_use_id === "string" && item.tool_use_id.trim()
            ? item.tool_use_id.trim()
            : typeof item.toolCallId === "string" && item.toolCallId.trim()
              ? item.toolCallId.trim()
              : typeof item.id === "string" && item.id.trim()
                ? item.id.trim()
                : undefined;
        if (bid) ids.push(bid);
      }
    }
  }
  return { count: Math.max(1, blockResultCount), ids };
}

interface ParsedTranscriptLine {
  line: string;
  entry: Record<string, unknown>;
}

/**
 * Trim any trailing dangling `assistant(tool_use)` or incomplete/orphaned
 * `toolResult` run so the rewound transcript never triggers HTTP 400
 * tool_use/tool_result pairing errors on resume.
 */
function trimIncompleteToolPairs(
  kept: ParsedTranscriptLine[],
  dropped: ParsedTranscriptLine[],
): boolean {
  let trimmed = false;
  while (kept.length > 0) {
    const tail = kept[kept.length - 1]!;
    if (tail.entry.type === "session") break;

    if (isToolResultEntry(tail.entry)) {
      let runStart = kept.length - 1;
      while (runStart > 0 && isToolResultEntry(kept[runStart - 1]!.entry)) {
        runStart -= 1;
      }
      const prev = runStart > 0 ? kept[runStart - 1] : undefined;
      const calls = prev
        ? extractAssistantToolCalls(prev.entry)
        : { count: 0, ids: [] };
      if (!prev || prev.entry.type === "session" || calls.count === 0) {
        kept.length = runStart;
        trimmed = true;
        continue;
      }
      const resultIds = new Set<string>();
      let resultCount = 0;
      for (let i = runStart; i < kept.length; i += 1) {
        const info = extractToolResultInfo(kept[i]!.entry);
        resultCount += info.count;
        for (const id of info.ids) resultIds.add(id);
      }
      const missingId =
        calls.ids.length > 0 && calls.ids.some((id) => !resultIds.has(id));
      const insufficientCount =
        calls.ids.length === 0 && resultCount < calls.count;
      if (missingId || insufficientCount) {
        kept.length = runStart - 1;
        trimmed = true;
        continue;
      }
      break;
    }

    const calls = extractAssistantToolCalls(tail.entry);
    if (calls.count > 0) {
      const nextDroppedIsToolResult =
        dropped.length > 0 && isToolResultEntry(dropped[0]!.entry);
      if (calls.ids.length > 0 || nextDroppedIsToolResult) {
        kept.pop();
        trimmed = true;
        continue;
      }
    }
    break;
  }
  return trimmed;
}

/**
 * Select the assistant message entry ID that initiates the current mutating turn
 * (skipping intermediate `toolResult` entries so a mixed `[read, write]` turn
 * cuts cleanly before the whole assistant message).
 */
export function selectBifurcationAssistantEntryId(
  entries: readonly Record<string, unknown>[],
): string | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]!;
    if (entryCallsMutatingTool(entry) && typeof entry.id === "string") {
      return entry.id;
    }
  }
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]!;
    if (isAssistantMessage(entry) && typeof entry.id === "string") {
      return entry.id;
    }
  }
  return undefined;
}

/**
 * Copy a Engine session file into a new session, keeping only the history before
 * the first user message that the new session leaves out, or before an explicit
 * AITL bifurcation entry (`t_bif - 1`). Engine appends entries linearly and
 * treats the last entry as the leaf, so truncating the file rewinds the
 * conversation while preserving the read-only exploration KV-cache prefix.
 */
export async function forkEngineSessionFile(options: {
  sourceDir: string;
  sourceSessionId: string;
  targetDir: string;
  targetSessionId: string;
  /**
   * When that message was written. Counting does not find it: a run that was stopped early has not
   * given its message to the Engine, and one that was interrupted has given it a second one.
   */
  before?: string;
  /** Explicit Engine entry ID (`t_bif`); entries from this ID onward are dropped. */
  beforeEntryId?: string;
  /** When true, stops immediately before the first assistant message invoking a mutating tool. */
  beforeFirstWriteTool?: boolean;
}): Promise<string | undefined> {
  const source = await findSessionFile(
    options.sourceDir,
    options.sourceSessionId,
  );
  if (!source) return undefined;
  const lines = (await fs.readFile(source, "utf8"))
    .split("\n")
    .filter((line) => line.trim());
  const { before, beforeEntryId, beforeFirstWriteTool } = options;
  const parsed: ParsedTranscriptLine[] = [];
  for (const line of lines) {
    try {
      parsed.push({ line, entry: JSON.parse(line) as Record<string, unknown> });
    } catch {
      // skip malformed line
    }
  }
  const kept: ParsedTranscriptLine[] = [];
  let cutIndex = parsed.length;
  for (let i = 0; i < parsed.length; i += 1) {
    const item = parsed[i]!;
    const { entry } = item;
    if (entry.type === "session") {
      const timestamp = new Date().toISOString();
      const rewritten = {
        ...entry,
        id: options.targetSessionId,
        timestamp,
        parentSession: source,
      };
      kept.push({ line: JSON.stringify(rewritten), entry: rewritten });
      continue;
    }
    if (beforeEntryId && String(entry.id ?? "") === beforeEntryId) {
      cutIndex = i;
      break;
    }
    if (beforeFirstWriteTool && entryCallsMutatingTool(entry)) {
      cutIndex = i;
      break;
    }
    if (before && isUserMessage(entry) && String(entry.timestamp) >= before) {
      cutIndex = i;
      break;
    }
    kept.push(item);
  }
  if (cutIndex < parsed.length) {
    trimIncompleteToolPairs(kept, parsed.slice(cutIndex));
  }
  if (kept.length === 0) return undefined;
  await fs.mkdir(options.targetDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = path.join(
    options.targetDir,
    `${stamp}_${options.targetSessionId}.jsonl`,
  );
  await fs.writeFile(
    target,
    `${kept.map((item) => item.line).join("\n")}\n`,
    "utf8",
  );
  return target;
}

export interface BifurcationRewindResult {
  rewound: boolean;
  sessionFile?: string;
  keptEntries: number;
  droppedEntries: number;
  preservedReadPrefix: boolean;
}

/**
 * Prefix-Preserving Bifurcation Rewind (`t_bif - 1`) for AITL Tier-2 recovery.
 *
 * Slices an Engine JSONL transcript in-place (or into a new target session)
 * right before the first mutating tool call (or explicit `beforeEntryId` /
 * `beforeTimestamp`), preserving the read-only exploration prefix (`read`,
 * `grep`, `find`, `ls`, `sci_route`, `sci_show`) so the resumed attempt hits
 * the prompt KV-cache without re-reading the codebase or literature.
 */
export async function truncateSessionBeforeBifurcation(options: {
  sourceDir: string;
  sourceSessionId: string;
  targetDir?: string;
  targetSessionId?: string;
  beforeEntryId?: string;
  beforeTimestamp?: string;
  projectRoot?: string;
}): Promise<BifurcationRewindResult> {
  const source = await findSessionFile(
    options.sourceDir,
    options.sourceSessionId,
    options.projectRoot,
  );
  if (!source) {
    return {
      rewound: false,
      keptEntries: 0,
      droppedEntries: 0,
      preservedReadPrefix: false,
    };
  }
  const lines = (await fs.readFile(source, "utf8"))
    .split("\n")
    .filter((line) => line.trim());
  const parsed: ParsedTranscriptLine[] = [];
  for (const line of lines) {
    try {
      parsed.push({ line, entry: JSON.parse(line) as Record<string, unknown> });
    } catch {
      // skip malformed line
    }
  }
  const kept: ParsedTranscriptLine[] = [];
  let cutFound = false;
  let cutIndex = parsed.length;

  for (let i = 0; i < parsed.length; i += 1) {
    const item = parsed[i]!;
    const { entry } = item;
    if (entry.type === "session") {
      if (
        options.targetSessionId &&
        options.targetSessionId !== options.sourceSessionId
      ) {
        const rewritten = {
          ...entry,
          id: options.targetSessionId,
          timestamp: new Date().toISOString(),
          parentSession: source,
        };
        kept.push({ line: JSON.stringify(rewritten), entry: rewritten });
      } else {
        kept.push(item);
      }
      continue;
    }
    if (
      options.beforeEntryId &&
      String(entry.id ?? "") === options.beforeEntryId
    ) {
      cutFound = true;
      cutIndex = i;
      break;
    }
    // Always cut before the first assistant message invoking a mutating tool,
    // even when beforeTimestamp is also provided (timestamps captured inside
    // tool hooks are often strictly later than the assistant entry's timestamp).
    if (entryCallsMutatingTool(entry)) {
      cutFound = true;
      cutIndex = i;
      break;
    }
    if (
      options.beforeTimestamp &&
      typeof entry.timestamp === "string" &&
      entry.timestamp >= options.beforeTimestamp
    ) {
      cutFound = true;
      cutIndex = i;
      break;
    }
    kept.push(item);
  }

  if (trimIncompleteToolPairs(kept, parsed.slice(cutIndex))) {
    cutFound = true;
  }

  const readPrefixMessages = kept.filter(
    (item) => item.entry.type === "message",
  ).length;
  const droppedEntries = Math.max(0, lines.length - kept.length);
  if (kept.length === 0) {
    return {
      rewound: false,
      keptEntries: 0,
      droppedEntries,
      preservedReadPrefix: false,
    };
  }

  const targetDir = options.targetDir ?? options.sourceDir;
  const targetSessionId = options.targetSessionId ?? options.sourceSessionId;
  await fs.mkdir(targetDir, { recursive: true });
  const targetFile =
    targetSessionId === options.sourceSessionId &&
    targetDir === options.sourceDir
      ? source
      : path.join(
          targetDir,
          `${new Date().toISOString().replace(/[:.]/g, "-")}_${targetSessionId}.jsonl`,
        );

  const tmpFile = `${targetFile}.rewind.tmp`;
  await fs.writeFile(
    tmpFile,
    `${kept.map((item) => item.line).join("\n")}\n`,
    "utf8",
  );
  await fs.rename(tmpFile, targetFile);
  return {
    rewound: cutFound || droppedEntries > 0,
    sessionFile: targetFile,
    keptEntries: kept.length,
    droppedEntries,
    preservedReadPrefix: readPrefixMessages > 0,
  };
}

function isUserMessage(entry: Record<string, unknown>): boolean {
  const message = entry.message;
  return (
    entry.type === "message" &&
    Boolean(message) &&
    typeof message === "object" &&
    (message as Record<string, unknown>).role === "user"
  );
}

/**
 * Whether the Engine knows a message that was sent to it since a time. The first message of a
 * conversation it writes down only with its complete answer, before it runs the tools of that.
 */
export async function knowsUserMessage(options: {
  dir: string;
  sessionId: string;
  projectRoot: string;
  /** Without it, any message counts that the Engine has got from then until the given time. */
  text?: string;
  since: string;
  until?: string;
}): Promise<boolean> {
  const file = await findSessionFile(
    options.dir,
    options.sessionId,
    options.projectRoot,
  );
  if (!file) return false;
  return (await fs.readFile(file, "utf8")).split("\n").some((line) => {
    try {
      const entry = JSON.parse(line) as Record<string, unknown>;
      return (
        isUserMessage(entry) &&
        String(entry.timestamp) >= options.since &&
        (options.text === undefined
          ? !options.until || String(entry.timestamp) < options.until
          : messageText(entry.message as Record<string, unknown>).includes(
              options.text,
            ))
      );
    } catch {
      return false;
    }
  });
}

function messageText({ content }: Record<string, unknown>): string {
  if (!Array.isArray(content)) return String(content);
  return (content as Array<{ text?: string }>)
    .map(({ text }) => text ?? "")
    .join("");
}

/** The newest transcript of a session; with a root, only one of that folder. */
export async function findSessionFile(
  dir: string,
  sessionId: string,
  projectRoot?: string,
): Promise<string | undefined> {
  let files: string[];
  try {
    files = (await fs.readdir(dir)).filter((file) => file.endsWith(".jsonl"));
  } catch {
    return undefined;
  }
  for (const file of files.sort().reverse()) {
    const full = path.join(dir, file);
    const first = (await fs.readFile(full, "utf8")).split("\n", 1)[0] ?? "";
    try {
      const header = JSON.parse(first) as Record<string, unknown>;
      if (
        header.type === "session" &&
        header.id === sessionId &&
        (projectRoot === undefined ||
          (typeof header.cwd === "string" && samePath(header.cwd, projectRoot)))
      )
        return full;
    } catch {
      /* not a session file */
    }
  }
  return undefined;
}
