import fs from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import {
  type SubagentResult,
  SubagentService,
} from "../src/runtime/subagent-service.js";
import { createSubagentToolProvider } from "../src/runtime/subagent-tools.js";
import { fakeRuns, setup } from "./subagent-fixture.js";

it("pages through owned full diffs and refuses to mix changed snapshots", async () => {
  const env = await setup();
  const content = Array.from(
    { length: 800 },
    (_, i) => `line-${i.toString().padStart(4, "0")} evidence\n`,
  ).join("");
  const service = new SubagentService({
    store: env.store,
    dataDir: env.dataDir,
    coordinator: env.coordinator,
    runs: fakeRuns(env.store, "done", async (cwd) => {
      await fs.writeFile(path.join(cwd, "large.txt"), content);
    }),
    emit: () => undefined,
    limits: { pollIntervalMs: 5 },
  });
  const parent = {
    sessionId: env.parentSession.id,
    permissionMode: "auto" as const,
  };
  const result = (await service.spawn(parent, {
    description: "large edit",
    prompt: "fixture",
    subagent_type: "general-purpose",
  })) as SubagentResult;
  expect(result.diffSummary).toContain("[truncated]");
  const first = await service.reviewDiff(parent.sessionId, result.id, 0, 5000);
  expect(first.diff.length).toBeLessThanOrEqual(5000);
  expect(first.verified).toBe(false);
  let assembled = first.diff;
  let next = first.nextOffset;
  while (next !== undefined) {
    const page = await service.reviewDiff(
      parent.sessionId,
      result.id,
      next,
      5000,
      first.currentTree,
    );
    expect(page.currentTree).toBe(first.currentTree);
    expect(page.diff.length).toBeLessThanOrEqual(5000);
    assembled += page.diff;
    next = page.nextOffset;
  }
  expect(assembled.length).toBe(first.totalCharacters);
  expect(assembled).toContain("line-0799 evidence");
  await expect(service.reviewDiff("other-parent", result.id)).rejects.toThrow(
    /not found/,
  );
  await expect(
    service.reviewDiff(parent.sessionId, result.id, 1),
  ).rejects.toThrow(/expected_tree/);
  await expect(
    service.reviewDiff(parent.sessionId, result.id, 0, 12001),
  ).rejects.toThrow(/limit/);
  const tools = createSubagentToolProvider(service, parent, env.repo);
  expect(
    await tools.callTool("review_agent", { id: result.id, limit: 100 }),
  ).toMatchObject({
    structuredContent: {
      agentId: result.id,
      currentTree: first.currentTree,
      nextOffset: 100,
      verified: false,
    },
  });
  await expect(
    tools.callTool("review_agent", { id: result.id, offset: "1" }),
  ).rejects.toThrow(/offset/);
  await fs.appendFile(
    path.join(result.worktreePath!, "large.txt"),
    "changed after review\n",
  );
  await expect(
    service.reviewDiff(
      parent.sessionId,
      result.id,
      first.nextOffset,
      5000,
      first.currentTree,
    ),
  ).rejects.toThrow(/snapshot changed/);
  const refreshed = await service.reviewDiff(parent.sessionId, result.id);
  expect(refreshed.currentTree).not.toBe(first.currentTree);
}, 30_000);
