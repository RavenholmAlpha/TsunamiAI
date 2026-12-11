/** Structured view of a tool call, parsed from the persisted tool messages. */
export interface ToolCallView {
  tool: string;
  /** One-line summary: the path, command or query the tool acted on. */
  summary: string;
  args: Record<string, unknown>;
  /** Line diff for edit/write calls, rendered inline in the transcript. */
  diff?: DiffLine[];
}

export interface DiffLine {
  kind: "add" | "del" | "ctx";
  text: string;
}

const MAX_DIFF_LINES = 400;

/**
 * The engine stores a tool start as `${tool} ${JSON.stringify(args)}` on an
 * assistant message with toolState "prepared". Returns undefined for any
 * message that is not in that shape, so it falls back to plain rendering.
 */
export function parseToolCall(
  text: string,
  toolName: string | undefined,
): ToolCallView | undefined {
  if (!toolName || !text.startsWith(`${toolName} `)) return undefined;
  let args: unknown;
  try {
    args = JSON.parse(text.slice(toolName.length + 1));
  } catch {
    return undefined;
  }
  if (!args || typeof args !== "object" || Array.isArray(args))
    return undefined;
  const record = args as Record<string, unknown>;
  const diff = toolDiff(toolName, record);
  return {
    tool: toolName,
    summary: toolSummary(record),
    args: record,
    ...(diff ? { diff } : {}),
  };
}

function toolSummary(args: Record<string, unknown>): string {
  const taskObj =
    args.task && typeof args.task === "object" && !Array.isArray(args.task)
      ? (args.task as Record<string, unknown>)
      : undefined;
  if (taskObj && typeof taskObj.operation === "string") {
    const detail =
      taskObj.expression ??
      taskObj.equation ??
      taskObj.left ??
      taskObj.target ??
      taskObj.title;
    const suffix =
      typeof detail === "string" && detail.trim()
        ? `: ${detail.split("\n")[0]}`
        : "";
    return `${taskObj.operation}${suffix}`.slice(0, 200);
  }
  for (const key of [
    "path",
    "filePath",
    "target",
    "command",
    "cmd",
    "pattern",
    "query",
    "abstract_query",
    "expression",
    "title",
    "block_id",
    "run_id",
    "document_id",
    "source",
    "url",
  ]) {
    const value = args[key];
    if (typeof value === "string" && value.trim())
      return value.split("\n")[0]!.slice(0, 200);
  }
  return "";
}

function toolDiff(
  tool: string,
  args: Record<string, unknown>,
): DiffLine[] | undefined {
  if (tool === "edit") {
    const edits = editsOf(args);
    if (edits.length === 0) return undefined;
    const lines: DiffLine[] = [];
    edits.forEach((edit, index) => {
      if (index > 0) lines.push({ kind: "ctx", text: "…" });
      lines.push(...lineDiff(edit.oldText, edit.newText));
    });
    return cap(lines);
  }
  if (tool === "write" || tool === "write_file") {
    const content = args.content;
    if (typeof content !== "string") return undefined;
    return cap(
      content.split("\n").map((text) => ({ kind: "add" as const, text })),
    );
  }
  return undefined;
}

function editsOf(
  args: Record<string, unknown>,
): { oldText: string; newText: string }[] {
  let edits: unknown = args.edits;
  // Some models send edits as a JSON string or a single object.
  if (typeof edits === "string") {
    try {
      edits = JSON.parse(edits);
    } catch {
      return [];
    }
  }
  if (edits && !Array.isArray(edits)) edits = [edits];
  if (!Array.isArray(edits)) {
    if (typeof args.oldText === "string" && typeof args.newText === "string")
      return [{ oldText: args.oldText, newText: args.newText }];
    return [];
  }
  return edits.filter(
    (edit): edit is { oldText: string; newText: string } =>
      Boolean(edit) &&
      typeof edit.oldText === "string" &&
      typeof edit.newText === "string",
  );
}

/**
 * Minimal LCS line diff. Edit hunks are small by construction (Engine asks for the
 * smallest unique oldText), so the quadratic table stays cheap; oversized
 * inputs fall back to a plain delete/add block.
 */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length * b.length > 250_000)
    return [
      ...a.map((text) => ({ kind: "del" as const, text })),
      ...b.map((text) => ({ kind: "add" as const, text })),
    ];
  const table: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i]![j] =
        a[i] === b[j]
          ? table[i + 1]![j + 1]! + 1
          : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: "ctx", text: a[i]! });
      i++;
      j++;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      out.push({ kind: "del", text: a[i++]! });
    } else {
      out.push({ kind: "add", text: b[j++]! });
    }
  }
  while (i < a.length) out.push({ kind: "del", text: a[i++]! });
  while (j < b.length) out.push({ kind: "add", text: b[j++]! });
  return out;
}

function cap(lines: DiffLine[]): DiffLine[] {
  if (lines.length <= MAX_DIFF_LINES) return lines;
  return [
    ...lines.slice(0, MAX_DIFF_LINES),
    { kind: "ctx", text: `… ${lines.length - MAX_DIFF_LINES} more lines` },
  ];
}
