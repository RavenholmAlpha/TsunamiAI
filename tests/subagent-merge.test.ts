import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { GitService } from "../src/runtime/git.js";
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
  it("blocks concurrent workspace merges and releases the guard after denial or approval failure", async () => {
    const env = await setup();
    const svc = service(env, writeNew);
    const worker = await spawnWorker(env, svc);
    let reached!: () => void;
    const atApproval = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let answer!: (value: boolean) => void;
    const decision = new Promise<boolean>((resolve) => {
      answer = resolve;
    });
    const first = svc.merge(env.parentSession.id, worker.id, () => {
      reached();
      return decision;
    });
    try {
      await atApproval;
      let secondApprovals = 0;
      const second = await svc.merge(
        env.parentSession.id,
        worker.id,
        async () => {
          secondApprovals++;
          return true;
        },
      );
      expect(second).toMatchObject({
        merged: false,
        reason: expect.stringMatching(/merge is in progress/),
      });
      expect(secondApprovals).toBe(0);
      await expect(
        svc.cancel(env.parentSession.id, worker.id, true),
      ).rejects.toThrow(/merge.*cleanup.*in progress/i);
      expect(await fs.stat(worker.worktreePath ?? "")).toBeTruthy();
    } finally {
      answer(false);
      await first;
    }
    await expect(
      svc.merge(env.parentSession.id, worker.id, async () => {
        throw new Error("approval disconnected");
      }),
    ).resolves.toMatchObject({
      merged: false,
      reason: "approval disconnected",
    });
    expect(
      await svc.merge(env.parentSession.id, worker.id, async () => true),
    ).toMatchObject({ merged: true });
    expect(await fs.readFile(path.join(env.repo, "new.txt"), "utf8")).toBe(
      "x\n",
    );
  }, 30_000);

  it("reports applied merge with cleanup warning and does not reapply it after restart", async () => {
    const env = await setup();
    const svc = service(env, writeNew);
    const r = await spawnWorker(env, svc);
    const remove = vi
      .spyOn(GitService.prototype, "removeWorktree")
      .mockResolvedValue({
        ok: false,
        stdout: "",
        stderr: "fixture cleanup denied",
        exitCode: 1,
      });
    try {
      const result = await svc.merge(
        env.parentSession.id,
        r.id,
        async () => true,
      );
      expect(result).toMatchObject({
        merged: true,
        cleanupWarning: "fixture cleanup denied",
      });
      expect(await fs.readFile(path.join(env.repo, "new.txt"), "utf8")).toBe(
        "x\n",
      );
      const head = await git(env.repo, ["rev-parse", "HEAD"]);
      const restored = service(env);
      restored.recover(() => {
        throw new Error("must not resume");
      });
      let approvals = 0;
      const repeated = await restored.merge(
        env.parentSession.id,
        r.id,
        async () => {
          approvals++;
          return true;
        },
      );
      expect(repeated).toEqual(result);
      expect(approvals).toBe(0);
      expect(await git(env.repo, ["rev-parse", "HEAD"])).toBe(head);
      expect(remove).toHaveBeenCalledTimes(1);
      expect(await fs.stat(r.worktreePath!)).toBeTruthy();
    } finally {
      remove.mockRestore();
    }
  }, 30_000);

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
  }, 30_000);

  it("refuses when the parent tree is dirty or approval is denied", async () => {
    const env = await setup();
    const svc = service(env, writeNew);
    const r = await spawnWorker(env, svc);
    await fs.writeFile(path.join(env.repo, "dirty.txt"), "d", "utf8");
    const dirty = await svc.merge(env.parentSession.id, r.id, async () => true);
    expect(dirty).toMatchObject({ merged: false });
    expect(dirty.merged ? "" : dirty.reason).toMatch(/uncommitted/);
    await fs.rm(path.join(env.repo, "dirty.txt"));
    const workerPath = r.worktreePath!;
    const headBefore = await git(workerPath, ["rev-parse", "HEAD"]);
    const statusBefore = await git(workerPath, ["status", "--porcelain"]);
    const indexPath = (
      await git(workerPath, ["rev-parse", "--git-path", "index"])
    ).trim();
    const indexBefore = await fs.readFile(path.resolve(workerPath, indexPath));
    const denied = await svc.merge(
      env.parentSession.id,
      r.id,
      async () => false,
    );
    expect(denied.merged ? "" : denied.reason).toMatch(/denied/);
    expect(await git(workerPath, ["rev-parse", "HEAD"])).toBe(headBefore);
    expect(await fs.readFile(path.resolve(workerPath, indexPath))).toEqual(
      indexBefore,
    );
    expect(await git(workerPath, ["status", "--porcelain"])).toBe(statusBefore);
    expect(await fs.stat(r.worktreePath ?? "")).toBeTruthy();
  });

  it.each(["worker", "parent"] as const)(
    "rejects approval when the %s changes during the prompt",
    async (target) => {
      const env = await setup();
      const svc = service(env, writeNew);
      const r = await spawnWorker(env, svc);
      const workerPath = r.worktreePath!;
      const before = await git(workerPath, ["rev-parse", "HEAD"]);
      const out = await svc.merge(env.parentSession.id, r.id, async () => {
        await fs.writeFile(
          path.join(
            target === "worker" ? workerPath : env.repo,
            "changed-during-approval.txt",
          ),
          "changed",
        );
        return true;
      });
      expect(out).toMatchObject({ merged: false });
      expect(out.merged ? "" : out.reason).toMatch(
        /changed while awaiting approval/,
      );
      expect(await git(workerPath, ["rev-parse", "HEAD"])).toBe(before);
      expect(await fs.readFile(path.join(workerPath, "new.txt"), "utf8")).toBe(
        "x\n",
      );
    },
  );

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
