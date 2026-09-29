import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { readSessionContextUsage } from "../src/runtime/context-meter.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

it("accounts the latest Engine compaction branch without double counting archived turns", async () => {
  const dataDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-context-meter-"),
  );
  roots.push(dataDir);
  const sessionId = "sess_test";
  const cwd = path.join(dataDir, "project");
  const dir = path.join(dataDir, "engine", sessionId, "sessions");
  await fs.mkdir(dir, { recursive: true });
  const records = [
    { type: "session", id: sessionId, cwd },
    {
      type: "message",
      id: "a",
      parentId: null,
      message: { role: "user", content: "old input" },
    },
    {
      type: "message",
      id: "b",
      parentId: "a",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "old answer" }],
      },
    },
    {
      type: "message",
      id: "c",
      parentId: "b",
      message: { role: "user", content: "new input" },
    },
    {
      type: "compaction",
      id: "d",
      parentId: "c",
      summary: "archive",
      firstKeptEntryId: "c",
      systemMessage: { role: "system", content: "system prompt" },
    },
    {
      type: "message",
      id: "e",
      parentId: "d",
      message: {
        role: "toolResult",
        content: [{ type: "text", text: "tool response" }],
      },
    },
  ];
  await fs.writeFile(
    path.join(dir, "+_sess_test.jsonl"),
    records.map((item) => JSON.stringify(item)).join("\n") + "\n",
  );
  const usage = await readSessionContextUsage({
    dataDir,
    sessionId,
    cwd,
    contextWindow: 128000,
  });
  expect(usage.categories).toEqual({
    system: 4,
    user: 3,
    assistant: 0,
    tool: 4,
    summary: 2,
    slidingWindow: 0,
  });
  expect(usage.total).toBe(13);
  expect(usage.estimated).toBe(true);
});

it("returns empty estimates for a session without a transcript", async () => {
  const dataDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-context-meter-"),
  );
  roots.push(dataDir);
  const result = await readSessionContextUsage({
    dataDir,
    sessionId: "sess_missing",
    cwd: dataDir,
    contextWindow: null,
  });
  expect(result.total).toBe(0);
  expect(result.contextWindow).toBeNull();
});
