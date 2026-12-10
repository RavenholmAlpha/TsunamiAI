const SECRET_KEY =
  /^(?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|password|client[_-]?secret|secret|token|credentials?)$/i;
const MASK = "[redacted]";
export const MAX_RAW_DIAGNOSTIC_BYTES = 64 * 1024;
const MAX_DIAGNOSTIC_WORK = 64 * 1024;
const OMITTED = "[diagnostic omitted: input or processing limit]";
interface WorkBudget {
  remaining: number;
}
function spend(budget: WorkBudget, amount = 1): void {
  budget.remaining -= amount;
  if (budget.remaining < 0) throw new RangeError("Diagnostic processing limit");
}
export function diagnosticInputFits(text: string): boolean {
  return (
    text.length <= MAX_RAW_DIAGNOSTIC_BYTES &&
    new TextEncoder().encode(text).length <= MAX_RAW_DIAGNOSTIC_BYTES
  );
}
function closingDelimiter(
  text: string,
  start: number,
  budget: WorkBudget,
): number {
  const stack = [text[start] === "{" ? "}" : "]"];
  let quoted = false;
  let escaped = false;
  for (let index = start + 1; index < text.length; index++) {
    spend(budget);
    const char = text[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{" || char === "[") stack.push(char === "{" ? "}" : "]");
    else if (char === "}" || char === "]") {
      if (stack.pop() !== char) return -1;
      if (!stack.length) return index + 1;
    }
  }
  return -1;
}
function redactValue(
  value: unknown,
  depth: number,
  budget: WorkBudget,
): unknown {
  spend(budget);
  if (depth > 16) return "[redacted diagnostic nesting limit]";
  if (typeof value === "string") return redactText(value, depth + 1, budget);
  if (Array.isArray(value))
    return value.map((item) => redactValue(item, depth + 1, budget));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        SECRET_KEY.test(key) ? MASK : redactValue(item, depth + 1, budget),
      ]),
    );
  return value;
}
function redactAssignments(text: string, budget: WorkBudget): string {
  // Cap native regexp work too; the shared scanner budget cannot interrupt RegExp.
  if (text.length > 8192) throw new RangeError("Diagnostic fallback limit");
  spend(budget, text.length);
  const ambiguous =
    /\\+["'](?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|password|client[_-]?secret|secret|token|credentials?)\\+["']\s*[:=]/i.exec(
      text,
    );
  if (ambiguous)
    text =
      text.slice(0, ambiguous.index) +
      "[redacted malformed escaped diagnostic]";
  text = text.replace(/\b((?:Bearer|Basic)\s+)[^\s"'\\,;}]+/gi, "$1" + MASK);
  const fields =
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Za-z_][\w-]*)\s*[:=]\s*/g;
  let output = "";
  let copied = 0;
  for (let match = fields.exec(text); match; match = fields.exec(text)) {
    let key = match[1]!;
    if (key.startsWith('"')) {
      try {
        key = JSON.parse(key) as string;
      } catch {
        continue;
      }
    } else if (key.startsWith("'")) key = key.slice(1, -1);
    if (!SECRET_KEY.test(key)) continue;
    const start = fields.lastIndex;
    let end = start;
    const quote = text[start];
    if (quote === '"' || quote === "'") {
      end++;
      let escaped = false;
      while (end < text.length) {
        const char = text[end++]!;
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === quote) break;
      }
    } else if (quote === "{" || quote === "[") {
      end = closingDelimiter(text, start, budget);
      if (end < 0) end = text.length;
    } else {
      // An unquoted secret may contain spaces; only an explicit delimiter is safe.
      while (end < text.length && !/[,;\r\n}]/.test(text[end]!)) end++;
    }
    output += text.slice(copied, start) + JSON.stringify(MASK);
    copied = end;
    fields.lastIndex = end;
  }
  return output + text.slice(copied);
}
function redactText(text: string, depth: number, budget: WorkBudget): string {
  spend(budget, text.length);
  if (depth > 16) return "[redacted diagnostic nesting limit]";
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "string")
      return JSON.stringify(redactText(parsed, depth + 1, budget));
    if (parsed && typeof parsed === "object")
      return JSON.stringify(redactValue(parsed, depth + 1, budget));
  } catch {
    /* Mixed prose or malformed JSON use the conservative text fallback. */
  }
  let output = "";
  let copied = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] !== "{" && text[index] !== "[") continue;
    const end = closingDelimiter(text, index, budget);
    if (end < 0) continue;
    try {
      const parsed: unknown = JSON.parse(text.slice(index, end));
      output +=
        text.slice(copied, index) +
        JSON.stringify(redactValue(parsed, depth + 1, budget));
      copied = end;
      index = end - 1;
    } catch {
      /* Invalid fragments still have sensitive fields masked below. */
    }
  }
  return redactAssignments(output + text.slice(copied), budget);
}
/** Browser-only: display and Copy must share this sanitized result. */
export function redactDiagnosticText(text: string): string {
  if (!diagnosticInputFits(text)) return OMITTED;
  try {
    return redactText(text, 0, { remaining: MAX_DIAGNOSTIC_WORK });
  } catch {
    return OMITTED;
  }
}
export function boundDiagnostic(text: string, maxBytes = 2400): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= maxBytes) return text;
  const suffix = "\n[diagnostic truncated]";
  const remaining = Math.max(
    0,
    maxBytes - new TextEncoder().encode(suffix).length,
  );
  return (
    new TextDecoder().decode(bytes.slice(0, remaining), { stream: true }) +
    suffix
  );
}
