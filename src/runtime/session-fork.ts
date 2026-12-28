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
  const kept: string[] = [];
  for (const line of lines) {
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (entry.type === "session") {
      const timestamp = new Date().toISOString();
      kept.push(
        JSON.stringify({
          ...entry,
          id: options.targetSessionId,
          timestamp,
          parentSession: source,
        }),
      );
      continue;
    }
    if (beforeEntryId && String(entry.id ?? "") === beforeEntryId) break;
    if (beforeFirstWriteTool && entryCallsMutatingTool(entry)) break;
    if (before && isUserMessage(entry) && String(entry.timestamp) >= before)
      break;
    kept.push(line);
  }
  if (kept.length === 0) return undefined;
  await fs.mkdir(options.targetDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = path.join(
    options.targetDir,
    `${stamp}_${options.targetSessionId}.jsonl`,
  );
  await fs.writeFile(target, `${kept.join("\n")}\n`, "utf8");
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
  const kept: string[] = [];
  let cutFound = false;
  let readPrefixMessages = 0;

  for (const line of lines) {
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (entry.type === "session") {
      if (
        options.targetSessionId &&
        options.targetSessionId !== options.sourceSessionId
      ) {
        kept.push(
          JSON.stringify({
            ...entry,
            id: options.targetSessionId,
            timestamp: new Date().toISOString(),
            parentSession: source,
          }),
        );
      } else {
        kept.push(line);
      }
      continue;
    }
    if (
      options.beforeEntryId &&
      String(entry.id ?? "") === options.beforeEntryId
    ) {
      cutFound = true;
      break;
    }
    if (
      options.beforeTimestamp &&
      typeof entry.timestamp === "string" &&
      entry.timestamp >= options.beforeTimestamp
    ) {
      cutFound = true;
      break;
    }
    if (
      !options.beforeEntryId &&
      !options.beforeTimestamp &&
      entryCallsMutatingTool(entry)
    ) {
      cutFound = true;
      break;
    }
    if (entry.type === "message") readPrefixMessages += 1;
    kept.push(line);
  }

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
  await fs.writeFile(tmpFile, `${kept.join("\n")}\n`, "utf8");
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
