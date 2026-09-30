import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  type SubagentResult,
  SubagentService,
} from "../src/runtime/subagent-service.js";
import { fakeRuns, git, setup } from "./subagent-fixture.js";

type Env = Awaited<ReturnType<typeof setup>>;

function service(env: Env, edit?: (cwd: string) => Promise<void>) {
  return new SubagentService({
    store: env.store,
    dataDir: env.dataDir,
    coordinator: env.coordinator,
    runs: fakeRuns(env.store, "ok", edit),
    emit: () => {},
    limits: { pollIntervalMs: 5 },
  });
}

async function spawnWorker(env: Env, svc: SubagentService) {
  return (await svc.spawn(
    { sessionId: env.parentSession.id, permissionMode: "full" },
    { description: "w", prompt: "p", subagent_type: "general-purpose" },
  )) as SubagentResult;
}

const writeNew = async (cwd: string) =>
  fs.writeFile(path.join(cwd, "new.txt"), "x\n", "utf8");

describe("SubagentService.merge", () => {
  it("merges a clean worker branch and removes the worktree", async () => {
    const env = await setup();
    const svc = service(env, writeNew);
    const r = await spawnWorker(env, svc);
    expect(r.changedFiles).toContain("new.txt");
    const out = await svc.merge(env.parentSession.id, r.id, async () => true);
    expect(out.merged).toBe(true);
    expect(await fs.readFile(path.join(env.repo, "new.txt"), "utf8")).toBe(
      "x\n",
    );
    await expect(fs.stat(r.worktreePath ?? "")).rejects.toThrow();
    expect(
      (await git(env.repo, ["branch", "--list", r.branch ?? ""])).trim(),
    ).toBe("");
  });

  it("refuses when the parent tree is dirty or approval is denied", async () => {
    const env = await setup();
    const svc = service(env, writeNew);
    const r = await spawnWorker(env, svc);
    await fs.writeFile(path.join(env.repo, "dirty.txt"), "d", "utf8");
    const dirty = await svc.merge(env.parentSession.id, r.id, async () => true);
    expect(dirty).toMatchObject({ merged: false });
    expect(dirty.merged ? "" : dirty.reason).toMatch(/uncommitted/);
    await fs.rm(path.join(env.repo, "dirty.txt"));
    const denied = await svc.merge(
      env.parentSession.id,
      r.id,
      async () => false,
    );
    expect(denied.merged ? "" : denied.reason).toMatch(/denied/);
    expect(await fs.stat(r.worktreePath ?? "")).toBeTruthy();
  });

  it("aborts on conflict and reports files", async () => {
    const env = await setup();
    const svc = service(env, async (cwd) =>
      fs.writeFile(path.join(cwd, "README.md"), "worker\n", "utf8"),
    );
    const r = await spawnWorker(env, svc);
    await fs.writeFile(path.join(env.repo, "README.md"), "parent\n", "utf8");
    await git(env.repo, ["commit", "-qam", "parent change"]);
    const out = await svc.merge(env.parentSession.id, r.id, async () => true);
    expect(out).toMatchObject({ merged: false, conflicts: ["README.md"] });
    expect((await git(env.repo, ["status", "--porcelain"])).trim()).toBe("");
  });

  it("rejects merging read-only agents and other parents' agents", async () => {
    const env = await setup();
    const svc = service(env);
    const r = (await svc.spawn(
      { sessionId: env.parentSession.id, permissionMode: "auto" },
      { description: "e", prompt: "p", subagent_type: "explore" },
    )) as SubagentResult;
    const out = await svc.merge(env.parentSession.id, r.id, async () => true);
    expect(out.merged ? "" : out.reason).toMatch(/worktree/);
    await expect(svc.merge("other", r.id, async () => true)).rejects.toThrow(
      /not found/,
    );
  });

  it("discard removes worktree and branch", async () => {
    const env = await setup();
    const svc = service(env, writeNew);
    const r = await spawnWorker(env, svc);
    await svc.cancel(env.parentSession.id, r.id, true);
    await expect(fs.stat(r.worktreePath ?? "")).rejects.toThrow();
    expect(
      (await git(env.repo, ["branch", "--list", r.branch ?? ""])).trim(),
    ).toBe("");
  });
});
