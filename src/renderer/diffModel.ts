/** One hunk of a unified diff for a single file. */
export interface DiffHunk {
  header: string;
  lines: string[];
}

export interface ParsedFileDiff {
  /** "diff --git", "---", "+++" and similar lines before the first hunk. */
  fileHeader: string[];
  hunks: DiffHunk[];
}

export function parseFileDiff(diffText: string): ParsedFileDiff {
  const fileHeader: string[] = [];
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | undefined;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith("@@")) {
      current = { header: line, lines: [] };
      hunks.push(current);
    } else if (current) {
      // A trailing empty string from the final newline is not a diff line.
      if (line === "") continue;
      current.lines.push(line);
    } else if (line) fileHeader.push(line);
  }
  return { fileHeader, hunks };
}

/** A patch containing only one hunk, suitable for `git apply --cached`. */
export function hunkPatch(diff: ParsedFileDiff, index: number): string {
  const hunk = diff.hunks[index];
  if (!hunk || diff.fileHeader.length === 0) return "";
  return `${[...diff.fileHeader, hunk.header, ...hunk.lines].join("\n")}\n`;
}

export interface SideBySideRow {
  left?: { num: number; text: string; kind: "ctx" | "del" };
  right?: { num: number; text: string; kind: "ctx" | "add" };
}

export interface UnifiedRow {
  oldNum?: number;
  newNum?: number;
  prefix: "+" | "-" | " ";
  text: string;
  kind: "add" | "del" | "ctx";
}

/** Compute old & new line numbers for every line in a unified diff hunk. */
export function unifiedLines(hunk: DiffHunk): UnifiedRow[] {
  const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(hunk.header);
  let oldNum = Number(match?.[1] ?? 1);
  let newNum = Number(match?.[2] ?? 1);
  const rows: UnifiedRow[] = [];
  for (const line of hunk.lines) {
    if (line.startsWith("\\")) continue;
    if (line.startsWith("+")) {
      rows.push({
        newNum: newNum++,
        prefix: "+",
        text: line.slice(1),
        kind: "add",
      });
    } else if (line.startsWith("-")) {
      rows.push({
        oldNum: oldNum++,
        prefix: "-",
        text: line.slice(1),
        kind: "del",
      });
    } else {
      rows.push({
        oldNum: oldNum++,
        newNum: newNum++,
        prefix: " ",
        text: line.startsWith(" ") ? line.slice(1) : line,
        kind: "ctx",
      });
    }
  }
  return rows;
}

/** Count total added and removed lines across all hunks. */
export function diffStats(diff: ParsedFileDiff): {
  added: number;
  removed: number;
  hunks: number;
} {
  let added = 0;
  let removed = 0;
  for (const hunk of diff.hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
      else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
    }
  }
  return { added, removed, hunks: diff.hunks.length };
}

/**
 * Pair deletions with the additions that follow them so a changed line shows
 * old and new side by side; unmatched lines leave the other side empty.
 */
export function sideBySide(hunk: DiffHunk): SideBySideRow[] {
  const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(hunk.header);
  let oldNum = Number(match?.[1] ?? 1);
  let newNum = Number(match?.[2] ?? 1);
  const rows: SideBySideRow[] = [];
  let dels: string[] = [];
  let adds: string[] = [];
  const flush = () => {
    const n = Math.max(dels.length, adds.length);
    for (let i = 0; i < n; i += 1) {
      const row: SideBySideRow = {};
      const d = dels[i];
      const a = adds[i];
      if (d !== undefined) row.left = { num: oldNum++, text: d, kind: "del" };
      if (a !== undefined) row.right = { num: newNum++, text: a, kind: "add" };
      rows.push(row);
    }
    dels = [];
    adds = [];
  };
  for (const line of hunk.lines) {
    if (line.startsWith("\\")) continue; // "\ No newline at end of file"
    if (line.startsWith("-")) dels.push(line.slice(1));
    else if (line.startsWith("+")) adds.push(line.slice(1));
    else {
      flush();
      const text = line.slice(1);
      rows.push({
        left: { num: oldNum++, text, kind: "ctx" },
        right: { num: newNum++, text, kind: "ctx" },
      });
    }
  }
  flush();
  return rows;
}
