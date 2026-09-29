import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { forkEngineSessionFile } from "../src/runtime/session-fork.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await fs.rm(dir, { recursive: true, force: true });
});

const entry = (id: string, role: string, text: string) =>
  JSON.stringify({
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: { role, content: [{ type: "text", text }] },
  });

async function source(): Promise<{ dir: string; target: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-fork-"));
  dirs.push(root);
  const dir = path.join(root, "src");
  await fs.mkdir(dir);
  await fs.writeFile(
    path.join(dir, "2026-01-01_old.jsonl"),
    [
      JSON.stringify({ type: "session", id: "old", version: 3, cwd: root }),
      entry("1", "user", "first"),
      entry("2", "assistant", "answer one"),
      entry("3", "user", "second"),
      entry("4", "assistant", "answer two"),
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
      keepUserTurns: 1,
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
      keepUserTurns: 0,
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
        keepUserTurns: 1,
      }),
    ).toBeUndefined();
  });
});
