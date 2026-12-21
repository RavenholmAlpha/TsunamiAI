import { types } from "node:util";

export class McpResponseLimitError extends Error {}

/** Estimate exact compact JSON UTF-8 size while stringify is producing values. */
export function stringifyBounded(value: unknown, maxBytes: number): string {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
    throw new RangeError(
      "Response byte limit must be a non-negative safe integer",
    );
  let bytes = 0;
  let nodes = 0;
  let root = true;
  const children = new WeakMap<object, number>();
  const stringBytes = (text: string): number => {
    let size = Buffer.byteLength(text, "utf8") + 2;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === 0x22 || code === 0x5c) size++;
      else if (code < 0x20) size += [8, 9, 10, 12, 13].includes(code) ? 1 : 5;
      else if (code >= 0xd800 && code <= 0xdbff) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) i++;
        else size += 3;
      } else if (code >= 0xdc00 && code <= 0xdfff) size += 3;
    }
    return size;
  };
  const serialized = JSON.stringify(value, function (key, item: unknown) {
    if (++nodes > 1_000_000)
      throw new McpResponseLimitError(
        "Tool result exceeds the response item limit",
      );
    if (typeof item === "object" && item !== null) {
      if (types.isNumberObject(item)) item = +(item as number);
      else if (types.isStringObject(item)) item = String(item);
      else if (types.isBooleanObject(item))
        item = Boolean.prototype.valueOf.call(item);
    }
    const isRoot = root;
    root = false;
    if (!isRoot && Array.isArray(this)) {
      const index = Number(key);
      if (index > 0) bytes++;
    }
    if (
      item === undefined ||
      typeof item === "function" ||
      typeof item === "symbol"
    ) {
      if (Array.isArray(this)) bytes += 4;
      if (bytes > maxBytes)
        throw new McpResponseLimitError(
          "Tool result exceeds the response byte limit",
        );
      return item;
    }
    if (!isRoot) {
      if (!Array.isArray(this)) {
        const count = children.get(this) ?? 0;
        if (count > 0) bytes++;
        children.set(this, count + 1);
        bytes += stringBytes(key) + 1;
      }
    }
    if (item === null) bytes += 4;
    else if (typeof item === "string") bytes += stringBytes(item);
    else if (typeof item === "boolean") bytes += item ? 4 : 5;
    else if (typeof item === "number") bytes += JSON.stringify(item).length;
    else if (Array.isArray(item)) bytes += 2;
    else if (typeof item === "object") {
      bytes += 2;
      children.set(item, 0);
    }
    if (bytes > maxBytes)
      throw new McpResponseLimitError(
        "Tool result exceeds the response byte limit",
      );
    return item;
  });
  if (serialized === undefined)
    throw new Error("Tool result is not JSON serializable");
  if (Buffer.byteLength(serialized, "utf8") > maxBytes)
    throw new McpResponseLimitError(
      "Tool result exceeds the response byte limit",
    );
  return serialized;
}
