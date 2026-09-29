import { describe, expect, it } from "vitest";
import {
  bytesToBase64,
  MAX_HISTORY,
  pushHistory,
  stepHistory,
} from "../src/renderer/composerInput.js";

describe("composer prompt history", () => {
  it("dedupes, trims and caps history", () => {
    let history = pushHistory([], " a ");
    history = pushHistory(history, "b");
    history = pushHistory(history, "a");
    expect(history).toEqual(["b", "a"]);
    expect(pushHistory(history, "  ")).toBe(history);
    let big: readonly string[] = [];
    for (let i = 0; i < MAX_HISTORY + 5; i += 1)
      big = pushHistory(big, `p${i}`);
    expect(big).toHaveLength(MAX_HISTORY);
  });

  it("steps like a shell and restores the draft", () => {
    const history = ["one", "two"];
    let step = stepHistory(history, undefined, "up", "draft");
    expect(step).toEqual({ index: 1, text: "two" });
    step = stepHistory(history, step.index, "up", "draft");
    expect(step).toEqual({ index: 0, text: "one" });
    step = stepHistory(history, step.index, "up", "draft");
    expect(step.index).toBe(0);
    step = stepHistory(history, 1, "down", "draft");
    expect(step).toEqual({ index: undefined, text: "draft" });
  });

  it("base64-encodes bytes", () => {
    expect(bytesToBase64(new Uint8Array([104, 105]))).toBe("aGk=");
  });
});
