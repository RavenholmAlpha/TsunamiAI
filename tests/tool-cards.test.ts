import { describe, expect, it } from "vitest";
import { lineDiff, parseToolCall } from "../src/renderer/toolCards.js";

describe("tool call cards", () => {
  it("parses the engine's `${tool} ${json}` message shape", () => {
    const view = parseToolCall(
      `bash ${JSON.stringify({ command: "npm test\necho done" })}`,
      "bash",
    );
    expect(view?.tool).toBe("bash");
    expect(view?.summary).toBe("npm test");
    expect(view?.diff).toBeUndefined();
  });

  it("falls back for text that is not a tool call", () => {
    expect(parseToolCall("hello world", "bash")).toBeUndefined();
    expect(parseToolCall("bash {not json", "bash")).toBeUndefined();
    expect(parseToolCall('bash ["array"]', "bash")).toBeUndefined();
    expect(parseToolCall("bash {}", undefined)).toBeUndefined();
  });

  it("builds an inline diff for edit calls, including stringified edits", () => {
    const edits = [{ oldText: "a\nb\nc", newText: "a\nB\nc" }];
    for (const payload of [
      { path: "src/x.ts", edits },
      { path: "src/x.ts", edits: JSON.stringify(edits) },
      { path: "src/x.ts", edits: edits[0] },
    ]) {
      const view = parseToolCall(`edit ${JSON.stringify(payload)}`, "edit");
      expect(view?.summary).toBe("src/x.ts");
      expect(view?.diff).toEqual([
        { kind: "ctx", text: "a" },
        { kind: "del", text: "b" },
        { kind: "add", text: "B" },
        { kind: "ctx", text: "c" },
      ]);
    }
  });

  it("shows written file content as added lines and caps long diffs", () => {
    const content = Array.from({ length: 450 }, (_, i) => `line ${i}`).join(
      "\n",
    );
    const view = parseToolCall(
      `write ${JSON.stringify({ path: "big.txt", content })}`,
      "write",
    );
    expect(view?.diff?.[0]).toEqual({ kind: "add", text: "line 0" });
    expect(view?.diff).toHaveLength(401);
    expect(view?.diff?.at(-1)?.text).toContain("50 more lines");
  });

  it("computes a minimal line diff", () => {
    expect(lineDiff("x\ny", "x\ny\nz")).toEqual([
      { kind: "ctx", text: "x" },
      { kind: "ctx", text: "y" },
      { kind: "add", text: "z" },
    ]);
  });
});
