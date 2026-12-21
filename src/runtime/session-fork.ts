import fs from "node:fs/promises";
import path from "node:path";
import { samePath } from "./paths.js";

/**
 * Copy a Engine session file into a new session, keeping only the history before
 * the first user message that the new session leaves out. Engine appends entries
 * linearly and treats the last entry as the leaf, so truncating the file rewinds
 * the conversation to that point. Returns the new file path, or undefined when the
 * source session has no Engine history yet (the fork then starts empty in Engine).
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
}): Promise<string | undefined> {
  const source = await findSessionFile(
    options.sourceDir,
    options.sourceSessionId,
  );
  if (!source) return undefined;
  const lines = (await fs.readFile(source, "utf8"))
    .split("\n")
    .filter((line) => line.trim());
  const { before } = options;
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
