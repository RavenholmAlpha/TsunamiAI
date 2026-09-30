import { describe, expect, it } from "vitest";
import {
  type SubagentResult,
  SubagentService,
} from "../src/runtime/subagent-service.js";
import { setup } from "./subagent-fixture.js";

type Env = Awaited<ReturnType<typeof setup>>;

function service(env: Env) {
  return new SubagentService({
    store: env.store,
    dataDir: env.dataDir,
    coordinator: env.coordinator,
    runs: { start: () => ({ runId: "" }), abort: async () => {} },
    emit: () => {},
    limits: { pollIntervalMs: 5 },
  });
}

/** What a crashed Host leaves behind: a persisted running background agent. */
function seedCrashed(env: Env, runStatus: "interrupted" | "unknown") {
  const session = env.store.createSession(
    env.parent.id,
    "child",
    "execute",
    undefined,
    env.parentSession.id,
  );
  const run = env.store.createRun(session.id);
  env.store.updateRun(run.id, runStatus);
  const record = {
    id: "agent_crashed",
    parentSessionId: env.parentSession.id,
    role: "explore",
    description: "a",
    sessionId: session.id,
    runId: run.id,
    projectId: env.parent.id,
    status: "running",
    permissionMode: "auto",
    readOnly: true,
    background: true,
  };
  env.store.saveSubagent(record);
  return record;
}

async function settled(svc: SubagentService, id: string) {
  for (let i = 0; i < 200 && svc.get(id)?.status === "running"; i += 1)
    await new Promise((resolve) => setTimeout(resolve, 5));
}

describe("SubagentService.recover", () => {
  it("restores records, resumes interrupted runs and still notifies the parent", async () => {
    const env = await setup();
    const record = seedCrashed(env, "interrupted");
    const svc = service(env);
    const resumed: string[] = [];
    expect(
      svc.recover((runId) => {
        resumed.push(runId);
        env.store.addMessage(record.sessionId, "assistant", "resumed");
        env.store.updateRun(runId, "succeeded");
      }),
    ).toEqual([record.id]);
    expect(resumed).toEqual([record.runId]);
    await settled(svc, record.id);
    const notes = svc.drainNotifications(env.parentSession.id);
    expect(notes.join("\n")).toContain("resumed");
    const [result] = (await svc.wait(env.parentSession.id, [
      record.id,
    ])) as SubagentResult[];
    expect(result).toMatchObject({ answer: "resumed", status: "succeeded" });
  });

  it("marks runs stuck mid-tool as failed without resuming", async () => {
    const env = await setup();
    const record = seedCrashed(env, "unknown");
    const svc = service(env);
    const resumed: string[] = [];
    svc.recover((runId) => resumed.push(runId));
    expect(resumed).toEqual([]);
    await settled(svc, record.id);
    expect(svc.get(record.id)?.status).toBe("failed");
    expect(svc.drainNotifications(env.parentSession.id).join("\n")).toMatch(
      /outcome is uncertain/,
    );
    expect(env.store.listSubagents({ status: "running" })).toEqual([]);
  });
});
