import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { forkEngineSessionFile } from "../src/runtime/session-fork.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await fs.rm(dir, { recursive: true, force: true });
});

/** When a message of the fixture was written. */
const at = (minute: number) => `2026-01-01T00:0${minute}:00.000Z`;

const entry = (id: string, role: string, text: string, minute: number) =>
  JSON.stringify({
    type: "message",
    id,
    parentId: null,
    timestamp: at(minute),
    message: { role, content: [{ type: "text", text }] },
  });

const TWO_TURNS = [
  entry("1", "user", "first", 1),
  entry("2", "assistant", "answer one", 1),
  entry("3", "user", "second", 2),
  entry("4", "assistant", "answer two", 2),
];

async function source(
  entries = TWO_TURNS,
): Promise<{ dir: string; target: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-fork-"));
  dirs.push(root);
  const dir = path.join(root, "src");
  await fs.mkdir(dir);
  await fs.writeFile(
    path.join(dir, "2026-01-01_old.jsonl"),
    [
      JSON.stringify({ type: "session", id: "old", version: 3, cwd: root }),
      ...entries,
    ].join("\n"),
  );
  return { dir, target: path.join(root, "dst") };
}

describe("Engine session fork", () => {
  it("keeps history before the chosen user turn under a new session id", async () => {
    const { dir, target } = await source();
    const file = await forkEngineSessionFile({
      sourceDir: dir,
      sourceSessionId: "old",
      targetDir: target,
      targetSessionId: "new",
      before: at(2),
    });
    expect(file).toBeDefined();
    const lines = (await fs.readFile(file!, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines[0]).toMatchObject({ type: "session", id: "new" });
    expect(lines[0].parentSession).toContain("old.jsonl");
    expect(lines.slice(1).map((line) => line.id)).toEqual(["1", "2"]);
    expect(path.basename(file!)).toMatch(/_new\.jsonl$/);
  });

  it("forking before the first turn keeps only the header", async () => {
    const { dir, target } = await source();
    const file = await forkEngineSessionFile({
      sourceDir: dir,
      sourceSessionId: "old",
      targetDir: target,
      targetSessionId: "new",
      before: at(1),
    });
    const lines = (await fs.readFile(file!, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(1);
  });

  it("returns undefined when the source has no Engine history", async () => {
    const { dir, target } = await source();
    expect(
      await forkEngineSessionFile({
        sourceDir: dir,
        sourceSessionId: "missing",
        targetDir: target,
        targetSessionId: "new",
      }),
    ).toBeUndefined();
  });

  it("keeps an answer whole that went on after an interruption", async () => {
    // The run that went on gave the Engine a message of its own.
    const { dir, target } = await source([
      entry("1", "user", "first", 1),
      entry("2", "assistant", "answer", 1),
      entry("3", "user", "The previous run was interrupted. Go on.", 2),
      entry("4", "assistant", "answer goes on", 2),
      entry("5", "user", "second", 3),
      entry("6", "assistant", "answer two", 3),
    ]);
    const file = await forkEngineSessionFile({
      sourceDir: dir,
      sourceSessionId: "old",
      targetDir: target,
      targetSessionId: "new",
      before: at(3),
    });
    const ids = (await fs.readFile(file!, "utf8"))
      .trim()
      .split("\n")
      .slice(1)
      .map((line) => JSON.parse(line).id);
    expect(ids).toEqual(["1", "2", "3", "4"]);
  });
});
