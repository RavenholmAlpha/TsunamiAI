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

it("shows compressed summary and verbatim window without counting the window twice", async () => {
  const dataDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-meter-smooth-"),
  );
  roots.push(dataDir);
  const sessionId = "sess_meter";
  const dir = path.join(dataDir, "engine", sessionId, "sessions");
  await fs.mkdir(dir, { recursive: true });
  const records = [
    { type: "session", id: sessionId, cwd: dataDir },
    {
      type: "message",
      id: "a",
      parentId: null,
      message: { role: "user", timestamp: 10, content: "archived first user" },
    },
    {
      type: "message",
      id: "b",
      parentId: "a",
      message: {
        role: "assistant",
        timestamp: 11,
        content: [{ type: "text", text: "archived first answer" }],
      },
    },
    {
      type: "message",
      id: "c",
      parentId: "b",
      message: { role: "user", timestamp: 30, content: "recent user" },
    },
    {
      type: "message",
      id: "d",
      parentId: "c",
      message: {
        role: "assistant",
        timestamp: 31,
        content: [{ type: "text", text: "recent answer" }],
      },
    },
  ];
  await fs.writeFile(
    path.join(dir, "one.jsonl"),
    records.map((x) => JSON.stringify(x)).join("\n") + "\n",
  );
  const result = await readSessionContextUsage({
    dataDir,
    sessionId,
    cwd: dataDir,
    contextWindow: 32_000,
    mode: "smooth",
    systemPromptTokens: 7,
    smooth: { phase: "transition", summary: "past facts", cutoffTimestamp: 20 },
  });
  expect(result.categories.system).toBe(7);
  expect(result.categories.summary).toBe(3);
  expect(result.categories.user).toBe(3);
  expect(result.categories.assistant).toBe(4);
  expect(result.categories.slidingWindow).toBe(7);
  expect(result.total).toBe(17);
  expect(result.phase).toBe("transition");
});

it("counts assistant tool calls with tools rather than AI prose", async () => {
  const dataDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-meter-calls-"),
  );
  roots.push(dataDir);
  const sessionId = "sess_calls";
  const dir = path.join(dataDir, "engine", sessionId, "sessions");
  await fs.mkdir(dir, { recursive: true });
  const entries = [
    { type: "session", id: sessionId, cwd: dataDir },
    {
      type: "message",
      id: "u",
      parentId: null,
      message: { role: "user", content: "hello" },
    },
    {
      type: "message",
      id: "a",
      parentId: "u",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "yes" },
          {
            type: "toolCall",
            id: "tc1",
            name: "bash",
            arguments: { command: "echo hi" },
          },
        ],
      },
    },
    {
      type: "message",
      id: "t",
      parentId: "a",
      message: {
        role: "toolResult",
        content: [{ type: "text", text: "done" }],
      },
    },
  ];
  await fs.writeFile(
    path.join(dir, "calls.jsonl"),
    entries.map((x) => JSON.stringify(x)).join("\n") + "\n",
  );
  const usage = await readSessionContextUsage({
    dataDir,
    sessionId,
    cwd: dataDir,
    contextWindow: 32_000,
  });
  expect(usage.categories.assistant).toBe(1);
  expect(usage.categories.tool).toBeGreaterThan(1);
  expect(usage.total).toBe(
    usage.categories.user + usage.categories.assistant + usage.categories.tool,
  );
});
