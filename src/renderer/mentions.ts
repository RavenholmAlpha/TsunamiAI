/** The `@token` being typed at the caret, or undefined when there is none. */
export interface MentionQuery {
  /** Index of the `@` in the input. */
  start: number;
  query: string;
}

export function parseMentionQuery(
  input: string,
  caret: number,
): MentionQuery | undefined {
  const before = input.slice(0, caret);
  const match = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return undefined;
  return { start: caret - (match[2]?.length ?? 0) - 1, query: match[2] ?? "" };
}

/**
 * Rank project paths for a mention query: basename prefix beats basename
 * substring beats path substring beats in-order subsequence. Stable within a
 * tier, shorter paths first.
 */
export function rankFiles(
  files: readonly string[],
  query: string,
  limit = 8,
): string[] {
  const q = query.toLowerCase().replace(/\\/g, "/");
  const scored: Array<{ file: string; score: number }> = [];
  for (const file of files) {
    const lower = file.toLowerCase();
    const base = lower.slice(lower.lastIndexOf("/") + 1);
    let score: number;
    if (!q) score = 3;
    else if (base.startsWith(q)) score = 0;
    else if (base.includes(q)) score = 1;
    else if (lower.includes(q)) score = 2;
    else if (isSubsequence(q, lower)) score = 3;
    else continue;
    scored.push({ file, score });
  }
  scored.sort((a, b) => a.score - b.score || a.file.length - b.file.length);
  return scored.slice(0, limit).map((item) => item.file);
}

function isSubsequence(needle: string, haystack: string): boolean {
  let i = 0;
  for (const ch of haystack) if (ch === needle[i]) i += 1;
  return i === needle.length;
}

/**
 * Rank project paths and scientific anchors (`@block:<id>`, `@doc:<id>`,
 * `@card:<id>`, `@run:<id>`) together for composer `@` completion.
 */
export function rankMentions(
  files: readonly string[],
  sciAnchors: readonly string[],
  query: string,
  limit = 10,
): string[] {
  const q = query.toLowerCase();
  const isSciNamespace =
    q.startsWith("block:") ||
    q.startsWith("doc:") ||
    q.startsWith("card:") ||
    q.startsWith("run:");
  if (isSciNamespace) {
    return rankFiles(sciAnchors, query, limit);
  }
  const combined = [...sciAnchors, ...files];
  return rankFiles(combined, query, limit);
}

/** Replace the `@query` token with `@path ` and return the new caret. */
export function applyMention(
  input: string,
  mention: MentionQuery,
  file: string,
): { text: string; caret: number } {
  const end = mention.start + 1 + mention.query.length;
  const inserted = `@${file} `;
  return {
    text: input.slice(0, mention.start) + inserted + input.slice(end),
    caret: mention.start + inserted.length,
  };
}
