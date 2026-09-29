import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approvalDetail } from "../src/renderer/App.js";
import { normalizeTaskSpecs } from "../src/runtime/multi-agent.js";
import { RuntimeStore } from "../src/runtime/store.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("normalizeTaskSpecs", () => {
  it("derives ids and titles for prompt-only UI tasks", () => {
    const specs = normalizeTaskSpecs([
      { prompt: "Write the parser" },
      "Add tests for the parser",
    ]);
    expect(specs.map((spec) => spec.id)).toEqual(["task-1", "task-2"]);
    expect(specs[0]?.title).toBe("Write the parser");
    expect(specs[1]?.prompt).toBe("Add tests for the parser");
  });

  it("keeps explicit ids, titles and string dependencies", () => {
    const [spec] = normalizeTaskSpecs([
      {
        id: "b",
        title: "B",
        prompt: "do b",
        dependsOn: ["a", 3],
        role: "tester",
      },
    ]);
    expect(spec).toEqual({
      id: "b",
      title: "B",
      prompt: "do b",
      role: "tester",
      dependsOn: ["a"],
    });
  });

  it("truncates long first lines into a title", () => {
    const [spec] = normalizeTaskSpecs([{ prompt: "x".repeat(100) }]);
    expect(spec?.title.length).toBe(60);
    expect(spec?.title.endsWith("...")).toBe(true);
  });
});

describe("approvalDetail", () => {
  it("prefers the command, then the path, then JSON", () => {
    expect(approvalDetail({ command: "git push" })).toBe("git push");
    expect(approvalDetail({ path: "../x.txt" })).toBe("../x.txt");
    expect(approvalDetail({ a: 1 })).toBe('{"a":1}');
    expect(approvalDetail({})).toBe("");
    expect(approvalDetail(undefined)).toBe("");
  });

  it("bounds very long arguments", () => {
    expect(approvalDetail({ command: "a".repeat(1000) }).length).toBe(400);
  });
});

describe("RuntimeStore event sequence", () => {
  it("allocates strictly increasing sequences across two store handles", async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-seq-"));
    roots.push(dataDir);
    const first = new RuntimeStore(dataDir);
    const second = new RuntimeStore(dataDir);
    try {
      const sequences: number[] = [];
      for (let index = 0; index < 20; index += 1) {
        const store = index % 2 === 0 ? first : second;
        sequences.push(store.emit({ type: "test.tick", payload: {} }).sequence);
      }
      expect(new Set(sequences).size).toBe(sequences.length);
      expect([...sequences].sort((a, b) => a - b)).toEqual(sequences);
    } finally {
      first.close();
      second.close();
    }
  });
});
