import fs from "node:fs/promises";
import path from "node:path";

/**
 * Copy a Engine session file into a new session, keeping only the history before
 * the (keepUserTurns + 1)-th user message. Engine appends entries linearly and
 * treats the last entry as the leaf, so truncating the file rewinds the
 * conversation to that point. Returns the new file path, or undefined when the
 * source session has no Engine history yet (the fork then starts empty in Engine).
 */
export async function forkEngineSessionFile(options: {
  sourceDir: string;
  sourceSessionId: string;
  targetDir: string;
  targetSessionId: string;
  keepUserTurns: number;
}): Promise<string | undefined> {
  const source = await findSessionFile(
    options.sourceDir,
    options.sourceSessionId,
  );
  if (!source) return undefined;
  const lines = (await fs.readFile(source, "utf8"))
    .split("\n")
    .filter((line) => line.trim());
  const kept: string[] = [];
  let userTurns = 0;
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
    if (isUserMessage(entry)) {
      if (userTurns >= options.keepUserTurns) break;
      userTurns += 1;
    }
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

async function findSessionFile(
  dir: string,
  sessionId: string,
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
      if (header.type === "session" && header.id === sessionId) return full;
    } catch {
      /* not a session file */
    }
  }
  return undefined;
}
