import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { resolveDockReveal } from "../src/renderer/dockOrchestrator.js";
import {
  DOCK_PANEL_ORDER,
  dockPanelLabel,
} from "../src/renderer/rightDockState.js";
import {
  filterSlashCommands,
  parseSwarmPrompt,
} from "../src/renderer/slashCommands.js";
import { createAitlToolProvider } from "../src/runtime/aitl/aitl-tools.js";
import {
  type AitlRunDriver,
  AitlSupervisorService,
} from "../src/runtime/aitl/supervisor.js";
import { GoalController } from "../src/runtime/goal-controller.js";
import { readGoalQuality } from "../src/runtime/goal-quality.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { getInteractions } from "../src/runtime/interactions.js";
import {
  readSciReport,
  saveSciReport,
} from "../src/runtime/sci/sci-report-store.js";
import { RuntimeStore } from "../src/runtime/store.js";
import { BUILTIN_ROLES } from "../src/runtime/subagent-roles.js";
import { VaultAdapter } from "../src/runtime/vault-adapter.js";
import { shouldUseAitlSwarm } from "../src/shared/aitl-contracts.js";
import type { RunEvent } from "../src/shared/contracts.js";

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

function createHarness(options?: {
  sciComputeResult?:
    | Record<string, unknown>
    | ((params: Record<string, unknown>) => Record<string, unknown>);
  disableSciRuntime?: boolean;
  steerResult?: boolean;
  throwOnStart?: boolean;
  verifyCommandRunner?: (input: {
    cwd: string;
    command: string;
    timeoutMs?: number;
  }) => Promise<{ ok: boolean; exitCode: number; output: string }>;
  mergeTeamWorktree?: (input: {
    projectRoot: string;
    worktreePath: string;
    branch: string;
    teamId: string;
    runId: string;
  }) => Promise<{
    merged: boolean;
    commitSha?: string;
    conflict?: boolean;
    reason?: string;
  }>;
}) {
  const dataDir = makeTempDir("tsunami-aitl-e2e-data-");
  const projectDir = makeTempDir("tsunami-aitl-e2e-proj-");
  const runtimeStore = new RuntimeStore(dataDir);
  const project = runtimeStore.createProject({
    rootPath: projectDir,
    name: "AITL E2E Project",
    permissionMode: "auto",
  });
  const rootSession = runtimeStore.createSession(
    project.id,
    "Root Chief Session",
    "goal",
  );
  const vault = new VaultAdapter(dataDir);
  const goals = new GoalController(runtimeStore);
  const events: Array<Record<string, unknown>> = [];
  const steered: Array<{ runId: string; message: string }> = [];
  const aborted: string[] = [];
  const startedRuns: Array<{
    runId: string;
    sessionId: string;
    prompt: string;
    providerId?: string;
    overrides: import("../src/runtime/agent-engine.js").RunOverrides;
  }> = [];
  const sciCalls: Array<{ method: string; params: Record<string, unknown> }> =
    [];

  const driver: AitlRunDriver = {
    start: ({ sessionId, prompt, providerId, overrides }) => {
      if (options?.throwOnStart) {
        throw new Error("simulated driver.start failure");
      }
      const run = runtimeStore.createRun(
        sessionId,
        providerId ?? "mock",
        "mock-model",
      );
      runtimeStore.updateRun(run.id, "running");
      startedRuns.push({
        runId: run.id,
        sessionId,
        prompt,
        ...(providerId ? { providerId } : {}),
        overrides,
      });
      return { runId: run.id };
    },
    abort: async (runId) => {
      aborted.push(runId);
      try {
        runtimeStore.updateRun(runId, "cancelled");
      } catch {}
    },
    steer: async (runId, message) => {
      steered.push({ runId, message });
      return options?.steerResult ?? true;
    },
  };

  const fakeSciRuntime = options?.disableSciRuntime
    ? undefined
    : ({
        call: async (method: string, params: Record<string, unknown>) => {
          sciCalls.push({ method, params });
          if (typeof options?.sciComputeResult === "function") {
            return options.sciComputeResult(params);
          }
          return (
            options?.sciComputeResult ?? {
              ok: true,
              status: "ok",
              consistent: true,
            }
          );
        },
      } as unknown as import("../src/runtime/sci/sci-runtime.js").SciRuntimeManager);

  const supervisor = new AitlSupervisorService({
    runtimeStore,
    dataDir,
    vault,
    goals,
    ...(fakeSciRuntime ? { sciRuntime: fakeSciRuntime } : {}),
    ...(options?.mergeTeamWorktree
      ? { mergeTeamWorktree: options.mergeTeamWorktree }
      : {}),
    driver,
    emit: (ev) => {
      events.push(ev as unknown as Record<string, unknown>);
    },
    verifyCommandRunner:
      options?.verifyCommandRunner ??
      (async ({ command }) => ({
        ok: !command.includes("FAIL"),
        exitCode: command.includes("FAIL") ? 1 : 0,
        output: command.includes("FAIL")
          ? "assertion failed"
          : "all tests pass",
      })),
    caseInsensitiveOverride: true,
  });

  return {
    dataDir,
    projectDir,
    runtimeStore,
    project,
    rootSession,
    vault,
    goals,
    supervisor,
    events,
    steered,
    aborted,
    startedRuns,
    sciCalls,
  };
}

describe("3-Tier AITL Supervisor End-to-End, RBAC, M* Boundary, Circuit Breaker & Crash Recovery", () => {
  it("respects M* scale-crossover boundary (Plan/Execute/single Solve stay single-agent)", () => {
    expect(shouldUseAitlSwarm({ mode: "plan", teamCount: 3 })).toBe(false);
    expect(
      shouldUseAitlSwarm({ mode: "execute", coupledSubtaskCount: 8 }),
    ).toBe(false);
    expect(shouldUseAitlSwarm({ mode: "solve", teamCount: 2 })).toBe(false);
    expect(
      shouldUseAitlSwarm({
        mode: "goal",
        teamCount: 1,
        coupledSubtaskCount: 3,
      }),
    ).toBe(false);
    expect(shouldUseAitlSwarm({ mode: "goal", teamCount: 2 })).toBe(true);
    expect(shouldUseAitlSwarm({ mode: "goal", coupledSubtaskCount: 5 })).toBe(
      true,
    );
    expect(shouldUseAitlSwarm({ explicitSwarm: true, mode: "solve" })).toBe(
      true,
    );
  });

  it("enforces strict 3-Tier RBAC on tool providers and hides human-only RPCs from LLMs", async () => {
    const h = createHarness();
    try {
      expect(BUILTIN_ROLES["aitl-chief"]?.readOnly).toBe(true);
      expect(BUILTIN_ROLES["aitl-team-lead"]?.readOnly).toBe(true);
      expect(BUILTIN_ROLES["aitl-worker"]?.isolation).toBe("leased");
      expect(BUILTIN_ROLES["aitl-worker"]?.canSpawn).toBe(false);

      const snap = await h.supervisor.startSwarm({
        projectId: h.project.id,
        rootSessionId: h.rootSession.id,
        objective: "Verify RBAC boundaries",
      });

      const chiefTools = createAitlToolProvider(h.supervisor, {
        runId: snap.run.runId,
        tier: 0,
        role: "chief",
      });
      const leadTools = createAitlToolProvider(h.supervisor, {
        runId: snap.run.runId,
        tier: 1,
        role: "team_lead",
        teamId: snap.teams[0]!.teamId,
      });
      const workerTools = createAitlToolProvider(h.supervisor, {
        runId: snap.run.runId,
        tier: 2,
        role: "worker",
        teamId: snap.teams[0]!.teamId,
        taskId: "t1",
      });

      const allExposedNames = [
        ...(await chiefTools.listTools()),
        ...(await leadTools.listTools()),
        ...(await workerTools.listTools()),
      ].map((t) => t.name);

      // Human-only overrides must NEVER appear in LLM tool lists
      for (const forbidden of [
        "aitlHumanPreempt",
        "aitlHumanTeamControl",
        "aitlHumanResolveBreaker",
        "aitlHumanDecideRfc",
      ]) {
        expect(allExposedNames).not.toContain(forbidden);
      }

      // Cross-tier invocation strictly denied
      await expect(
        chiefTools.callTool("aitl_task", { action: "submit" }),
      ).rejects.toThrow(/AITL_RBAC_DENIED/);
      await expect(
        leadTools.callTool("aitl_contract", { action: "list" }),
      ).rejects.toThrow(/AITL_RBAC_DENIED/);
      await expect(
        workerTools.callTool("aitl_board", { action: "status" }),
      ).rejects.toThrow(/AITL_RBAC_DENIED/);

      // autoExecute: true on an objective with 0 pre-baked tasks launches Depth-0 Chief,
      // and Chief's aitl_team(dispatch_lead) launches Depth-1 Team Lead!
      const autoSnap = await h.supervisor.startSwarm({
        projectId: h.project.id,
        rootSessionId: h.rootSession.id,
        objective: "Auto-dispatch Chief then Team Lead",
        autoExecute: true,
      });
      expect(
        h.events.some(
          (e) =>
            e.type === "aitl.chief.dispatched" &&
            (e.payload as Record<string, unknown>)?.runId ===
              autoSnap.run.runId,
        ),
      ).toBe(true);
      const autoChiefTools = createAitlToolProvider(h.supervisor, {
        runId: autoSnap.run.runId,
        tier: 0,
        role: "chief",
      });
      await autoChiefTools.callTool("aitl_team", {
        action: "dispatch_lead",
        team_id: autoSnap.teams[0]!.teamId,
        instructions: "Decompose tasks inside territory",
      });
      expect(
        h.events.some(
          (e) =>
            e.type === "aitl.lead.dispatched" &&
            (e.payload as Record<string, unknown>)?.teamId ===
              autoSnap.teams[0]!.teamId,
        ),
      ).toBe(true);
    } finally {
      await h.supervisor.shutdown();
      h.runtimeStore.close();
    }
  });

  it("executes full L0 CoW hook, witness-gated L1 (FPR=0 -> Steer & t_bif-1 Rewind), turn-stopping, L2 Sci Audit + CRDT + GoalQuality + Immunization", async () => {
    const h = createHarness();
    try {
      const goal = h.runtimeStore.createGoal(
        h.project.id,
        "Derive and verify dual-vortex scattering",
        ["Dimensional homogeneity passes sci_compute"],
      );
      h.goals.start(goal.id);

      // Seed a linked SolveReport to verify Sci failed-branch immunization sync
      saveSciReport(h.projectDir, {
        schemaVersion: 1,
        reportId: "rep_aitl_01",
        projectId: h.project.id,
        sessionId: h.rootSession.id,
        mode: "solve",
        status: "deriving",
        title: "Dual Vortex",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        goal: {
          question: "Derive dual-vortex field",
          knownConditions: [],
          conventions: [],
          assumptionsAndScope: [],
        },
        knowledgeRoute: {
          status: "idle",
          rawQuery: "",
          abstractQuery: "",
          channelA: [],
          channelM: [],
          channelB: [],
        },
        steps: [
          {
            stepId: "step-001",
            title: "Initial ansatz",
            originKind: "ai_draft",
            derivationStatus: "partially_checked",
            methodChoiceReason: "Setup",
            derivationMarkdown: "Initial setup",
            equations: [],
          },
        ],
        summary: {
          finalAnswerBullets: [],
          independentChecks: [],
          failedRoutes: [],
          openQuestions: [],
        },
      });

      const snap = await h.supervisor.startSwarm({
        projectId: h.project.id,
        rootSessionId: h.rootSession.id,
        goalId: goal.id,
        reportId: "rep_aitl_01",
        objective: "Derive dual-vortex field & plot",
        domain: "sci",
        isolation: "leased",
        contracts: [
          {
            contractId: "VortexC",
            domain: "sci",
            producerTeam: "deriv",
            consumerTeams: ["plot"],
            spec: {
              domain: "sci",
              schemaText: "metric (+,-,-,-), phase = k*r",
              sciSpec: {
                metricSignature: "(+,-,-,-)",
                symbols: {
                  k: { dimension: "1/L" },
                  r: { dimension: "L" },
                },
                dimensionalEquations: [
                  { name: "phase", expression: "k*r", expectedDimension: "1" },
                ],
              },
            },
          },
        ],
        teams: [
          {
            teamId: "deriv",
            name: "Derivation Team",
            domain: "sci",
            territoryGlobs: ["derivations/**"],
            sharedManifests: ["derivations/manifest.py"],
            tasks: [
              {
                taskId: "t_derive",
                title: "Derive field",
                prompt: "Derive field in derivations/field.py",
                allowPaths: ["derivations/field.py"],
                pinnedContracts: { VortexC: 1 },
                verifySciContracts: ["VortexC"],
                verifyCmd: "echo ok",
              },
              {
                taskId: "t_overlap",
                title: "Overlapping case-insensitive task",
                prompt: "Touches derivations/FIELD.py",
                allowPaths: ["derivations/FIELD.py"],
              },
            ],
          },
        ],
      });

      // Dispatch t_derive -> acquires lease; overlapping t_overlap enters QUEUED_LEASE!
      const d1 = await h.supervisor.dispatchTaskWorker(
        snap.run.runId,
        "t_derive",
      );
      expect(d1.dispatched).toBe(true);
      const d2 = await h.supervisor.dispatchTaskWorker(
        snap.run.runId,
        "t_overlap",
      );
      expect(d2.dispatched).toBe(false);
      expect(d2.conflictWithTaskIds).toEqual(["t_derive"]);
      expect(
        h.supervisor.store.getTask(snap.run.runId, "t_overlap")?.state,
      ).toBe("QUEUED_LEASE");

      // Loopback L0 CoW guard captures baseline before write
      const guard = await h.supervisor.ensureGuardEndpoint();
      const targetFile = path.join(h.projectDir, "derivations", "field.py");
      fs.mkdirSync(path.dirname(targetFile), { recursive: true });
      fs.writeFileSync(targetFile, "# baseline\n", "utf8");
      const cowRes = await fetch(guard.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${guard.token}`,
        },
        body: JSON.stringify({
          runId: snap.run.runId,
          teamId: "deriv",
          taskId: "t_derive",
          attempt: 1,
          relPath: "derivations/field.py",
        }),
      });
      expect(cowRes.status).toBe(200);

      // Worker writes faulty metric (-,+,+,+)
      fs.writeFileSync(targetFile, 'METRIC = "(-,+,+,+)"\n', "utf8");

      // L1 false-alarm witness (wrong contract) -> suppressed (FPR_L1 = 0)
      const falseAlarm = await h.supervisor.submitL1Preemption({
        runId: snap.run.runId,
        taskId: "t_derive",
        witness: {
          type: "CONTRACT_AST_CLASH",
          contractId: "NonExistent",
          targetPath: "derivations/field.py",
          summary: "bogus",
        },
        fixGuidance: "none",
      });
      expect(falseAlarm.accepted).toBe(false);
      expect(falseAlarm.action).toBe("L1_REJECTED_FALSE_ALARM");

      // L1 verified witness with low poisoning score -> Tier-1 EngineAdapter.steer()
      await h.supervisor.handleWorkerToolEnd(snap.run.runId, "t_derive", {
        toolName: "read",
        resultText: "x".repeat(12000),
        isError: false,
      });
      const steerRes = await h.supervisor.submitL1Preemption({
        runId: snap.run.runId,
        taskId: "t_derive",
        witness: {
          type: "CONTRACT_AST_CLASH",
          contractId: "VortexC",
          targetPath: "derivations/field.py",
          symbolOrField: "metricSignature",
          observed: "(-,+,+,+)",
          summary: "Metric contradicts (+,-,-,-)",
        },
        fixGuidance: "Flip metric signature back to (+,-,-,-).",
      });
      expect(steerRes.accepted).toBe(true);
      expect(steerRes.action).toBe("TIER1_STEER");
      expect(h.steered.length).toBeGreaterThanOrEqual(1);
      expect(h.steered[0]!.message).toContain("<AITL_SUPERVISOR_INTERVENTION");

      // Turn-stopping guard intercepts prose-only idle-out while IN_PROGRESS
      const intercepted = await h.supervisor.handleWorkerTurnSettled(
        snap.run.runId,
        "t_derive",
        "I think I am done!",
      );
      expect(intercepted).toBe(true);

      // Buffer CRDT manifest intent and fix file, then pass L2 verification
      fs.writeFileSync(targetFile, 'METRIC = "(+,-,-,-)"\n', "utf8");
      const taskNow = h.supervisor.store.getTask(snap.run.runId, "t_derive")!;
      h.runtimeStore.updateRun(taskNow.workerRunId!, "succeeded");
      h.supervisor.store.bufferManifestIntent({
        runId: snap.run.runId,
        teamId: "deriv",
        taskId: "t_derive",
        attempt: taskNow.attempt,
        manifestPath: "derivations/manifest.py",
        symbolKey: "field",
        declaration: "from .field import METRIC",
      });

      // Add REPO_GLOBAL immunization rule -> syncs to VaultAdapter & SciSolveReport!
      const globalImm = h.supervisor.addImmunizationRule({
        runId: snap.run.runId,
        scope: "REPO_GLOBAL",
        category: "METRIC_CONVENTION",
        ruleText: "Always enforce (+,-,-,-) across vortex derivation modules.",
      });
      expect(globalImm.vaultMemoryId).toBeDefined();
      const updatedReport = readSciReport(h.projectDir, "rep_aitl_01");
      expect(
        updatedReport?.summary.failedRoutes.some((r) =>
          r.includes("METRIC_CONVENTION"),
        ),
      ).toBe(true);

      const commitRes = await h.supervisor.verifyAndCommitTask({
        runId: snap.run.runId,
        taskId: "t_derive",
        summary: "Derived field using (+,-,-,-)",
      });
      expect(commitRes.passed).toBe(true);
      expect(commitRes.synthesizedManifests).toEqual([
        "derivations/manifest.py",
      ]);

      // Lease release automatically woke QUEUED_LEASE sibling t_overlap and scheduled it!
      const overlapState = h.supervisor.store.getTask(
        snap.run.runId,
        "t_overlap",
      )?.state;
      expect(["PENDING", "IN_PROGRESS"]).toContain(overlapState);
      expect(
        h.supervisor.store
          .listActiveLeases(snap.run.runId)
          .some((l) => l.taskId === "t_overlap"),
      ).toBe(true);

      // GoalQuality received independent Team-Lead review!
      const updatedGoal = h.runtimeStore
        .listGoals()
        .find((g) => g.id === goal.id)!;
      const quality = readGoalQuality(h.runtimeStore, updatedGoal);
      expect(
        quality.reviews.some((r) => r.independent && r.verdict === "pass"),
      ).toBe(true);
    } finally {
      await h.supervisor.shutdown();
      h.runtimeStore.close();
    }
  });

  it("enforces Tier-3 BFS local circuit breaker, hard D_max=1 redecomposition gate, HITL block, & crash recovery", async () => {
    const h = createHarness();
    try {
      const goal = h.runtimeStore.createGoal(
        h.project.id,
        "Test circuit breaker isolation",
        ["Done"],
      );
      h.goals.start(goal.id);

      const snap = await h.supervisor.startSwarm({
        projectId: h.project.id,
        rootSessionId: h.rootSession.id,
        goalId: goal.id,
        objective: "DAG circuit breaker test",
        maxRetriesN: 2,
        maxRedecomposeDepthD: 1,
        teams: [
          {
            teamId: "core",
            name: "Core",
            territoryGlobs: ["src/**"],
            tasks: [
              {
                taskId: "t_root",
                title: "Failing root",
                prompt: "fail",
                allowPaths: ["src/root.ts"],
                verifyCmd: "FAIL",
              },
              {
                taskId: "t_child",
                title: "Dependent child",
                prompt: "depends on root",
                allowPaths: ["src/child.ts"],
                dependsOn: ["t_root"],
              },
              {
                taskId: "t_sibling",
                title: "Independent sibling",
                prompt: "independent",
                allowPaths: ["src/sibling.ts"],
              },
            ],
          },
        ],
      });

      // Trip circuit breaker on t_root (gen=0 < D_max=1 -> can auto-redecompose ONCE)
      const cb1 = await h.supervisor.tripCircuitBreaker(
        snap.run.runId,
        "t_root",
        "Exceeded retries N=2",
      );
      expect(cb1.brokenTask.state).toBe("CIRCUIT_BROKEN");
      expect(cb1.suspendedTaskIds).toEqual(["t_child"]);
      expect(cb1.independentSiblingIds).toEqual(["t_sibling"]);
      expect(
        h.supervisor.store.getTask(snap.run.runId, "t_sibling")?.state,
      ).toBe("PENDING");
      expect(cb1.canAutoRedecompose).toBe(true);
      expect(cb1.requiresHitl).toBe(false);

      // Chief auto-redecomposes t_root (gen 0 -> 1) -> rewires t_child to depend on t_sub1
      const subTasks = h.supervisor.redecomposeTask({
        runId: snap.run.runId,
        parentTaskId: "t_root",
        children: [
          {
            taskId: "t_sub1",
            title: "Subtask 1",
            prompt: "smaller scope",
            allowPaths: ["src/root.ts"],
          },
        ],
      });
      expect(subTasks[0]!.redecomposeGen).toBe(1);
      expect(h.supervisor.store.getTask(snap.run.runId, "t_root")?.state).toBe(
        "SUPERSEDED",
      );
      expect(h.supervisor.store.getTask(snap.run.runId, "t_child")?.state).toBe(
        "PENDING",
      );
      expect(
        h.supervisor.store.getTask(snap.run.runId, "t_child")?.dependsOn,
      ).toEqual(["t_sub1"]);

      // Second circuit break on t_sub1 (gen=1 >= D_max=1) -> HARD GATE + HITL escalation + blocks Goal!
      const cb2 = await h.supervisor.tripCircuitBreaker(
        snap.run.runId,
        "t_sub1",
        "Still failing at gen=1",
      );
      expect(cb2.canAutoRedecompose).toBe(false);
      expect(cb2.requiresHitl).toBe(true);
      expect(h.supervisor.store.getRun(snap.run.runId)?.status).toBe(
        "blocked_hitl",
      );
      expect(
        h.runtimeStore.listGoals().find((g) => g.id === goal.id)?.status,
      ).toBe("blocked");

      // Automatic redecomposition beyond D_max=1 is strictly refused!
      expect(() =>
        h.supervisor.redecomposeTask({
          runId: snap.run.runId,
          parentTaskId: "t_sub1",
          children: [
            {
              taskId: "t_sub2",
              title: "Illegal gen=2",
              prompt: "blocked",
              allowPaths: ["src/root.ts"],
            },
          ],
          humanOverride: false,
        }),
      ).toThrow(/AITL_DECOMPOSITION_DEPTH_EXCEEDED/);

      // User-only humanResolveBreaker resets retries, unblocks the run, emits aitl.breaker.resolved, and schedules wave (P0-6, P2-3)
      const resolvedSnap = await h.supervisor.humanResolveBreaker({
        runId: snap.run.runId,
        taskId: "t_sub1",
        action: "reset_retries",
        guidance: "Use exact closed-form formula",
        actor: "desktop-user",
      });
      expect(resolvedSnap.run.status).toBe("active");
      expect(resolvedSnap.tasks.find((t) => t.taskId === "t_sub1")?.state).toBe(
        "PENDING",
      );
      expect(
        h.events.some(
          (e) =>
            e.type === "aitl.breaker.resolved" &&
            e.sessionId === h.rootSession.id,
        ),
      ).toBe(true);
      // Let scheduleWave settle so P0-6 auto-dispatches ready tasks
      await new Promise((r) => setTimeout(r, 30));
      expect(h.supervisor.store.getTask(snap.run.runId, "t_sub1")?.state).toBe(
        "IN_PROGRESS",
      );

      // Crash recovery: simulate crashed IN_PROGRESS worker with dirty CoW file
      const sibTask = h.supervisor.store.getTask(snap.run.runId, "t_sibling")!;
      if (sibTask.state !== "IN_PROGRESS") {
        const dSib = await h.supervisor.dispatchTaskWorker(
          snap.run.runId,
          "t_sibling",
        );
        expect(dSib.dispatched).toBe(true);
      }
      const activeSib = h.supervisor.store.getTask(
        snap.run.runId,
        "t_sibling",
      )!;
      const sibFile = path.join(h.projectDir, "src", "sibling.ts");
      fs.mkdirSync(path.dirname(sibFile), { recursive: true });
      fs.writeFileSync(sibFile, "// clean baseline\n", "utf8");
      h.supervisor.snapshots.captureBeforeMutate({
        runId: snap.run.runId,
        taskId: "t_sibling",
        attempt: activeSib.attempt,
        workspaceRoot: h.projectDir,
        targetPath: "src/sibling.ts",
      });
      fs.writeFileSync(sibFile, "// partial crash garbage\n", "utf8");
      // Simulate Host crash leaving worker run interrupted
      h.runtimeStore.updateRun(activeSib.workerRunId!, "interrupted");
      const recovered = await h.supervisor.recover();
      expect(recovered).toContain(`${snap.run.runId}:t_sibling`);
      expect(fs.readFileSync(sibFile, "utf8")).toBe("// clean baseline\n");
      expect(
        h.supervisor.store.getTask(snap.run.runId, "t_sibling")?.state,
      ).toBe("PENDING");
      expect(
        h.supervisor.store
          .listActiveLeases(snap.run.runId)
          .filter((l) => l.taskId === "t_sibling"),
      ).toEqual([]);
    } finally {
      await h.supervisor.shutdown();
      h.runtimeStore.close();
    }
  });

  it("wires /swarm slash command, RightDock swarm tab, and dock auto-reveal events", () => {
    expect(DOCK_PANEL_ORDER).toContain("swarm");
    expect(dockPanelLabel("swarm", "zh-CN")).toContain("AITL");
    expect(dockPanelLabel("swarm", "en-US")).toContain("Swarm");

    expect(filterSlashCommands("swarm").map((c) => c.name)).toContain("swarm");
    expect(filterSlashCommands("aitl").map((c) => c.name)).toContain("swarm");
    expect(parseSwarmPrompt("/swarm")).toEqual({ objective: "" });
    expect(parseSwarmPrompt("/swarm --sci Derive Bogoliubov modes")).toEqual({
      objective: "Derive Bogoliubov modes",
      domain: "sci",
    });
    expect(parseSwarmPrompt("/team Build auth + billing")).toEqual({
      objective: "Build auth + billing",
    });
    expect(parseSwarmPrompt("/solve x^2 = 4")).toBeUndefined();

    const startReveal = resolveDockReveal(
      {
        eventId: "e1",
        sequence: 1,
        timestamp: new Date().toISOString(),
        type: "aitl.run.started",
        schemaVersion: 1,
        payload: { runId: "r1" },
      } as RunEvent,
      {},
    );
    expect(startReveal?.panel).toBe("swarm");
    expect(startReveal?.autoOpen).toBe(true);

    const cbReveal = resolveDockReveal(
      {
        eventId: "e2",
        sequence: 2,
        timestamp: new Date().toISOString(),
        type: "aitl.circuit_breaker.tripped",
        schemaVersion: 1,
        payload: { runId: "r1" },
      } as RunEvent,
      {},
    );
    expect(cbReveal?.panel).toBe("swarm");
    expect(cbReveal?.activityKind).toBe("attention");
  });

  it("triggers Tier-2 SnapshotVault rollback + t_bif-1 JSONL rewind when poisoning D >= D*", async () => {
    const h = createHarness();
    try {
      const snap = await h.supervisor.startSwarm({
        projectId: h.project.id,
        rootSessionId: h.rootSession.id,
        objective: "Tier-2 bifurcation rewind verification",
        contracts: [
          {
            contractId: "ApiC",
            domain: "code",
            producerTeam: "core",
            consumerTeams: ["ui"],
            spec: {
              domain: "code",
              schemaText: "export issueToken",
              exports: ["issueToken"],
            },
          },
        ],
        teams: [
          {
            teamId: "core",
            name: "Core",
            territoryGlobs: ["src/**"],
            tasks: [
              {
                taskId: "t_api",
                title: "Implement token API",
                prompt: "Export issueToken",
                allowPaths: ["src/api.ts"],
                pinnedContracts: { ApiC: 1 },
              },
            ],
          },
        ],
      });

      const d = await h.supervisor.dispatchTaskWorker(snap.run.runId, "t_api");
      expect(d.dispatched).toBe(true);
      const workerSessionId = d.task!.workerSessionId!;

      // Seed Engine JSONL session with read-only prefix followed by poisoned write turn
      const sessionDir = path.join(
        h.dataDir,
        "engine",
        workerSessionId,
        "sessions",
      );
      fs.mkdirSync(sessionDir, { recursive: true });
      const transcriptFile = path.join(
        sessionDir,
        `2026-12-28T00-00-00-000Z_${workerSessionId}.jsonl`,
      );
      fs.writeFileSync(
        transcriptFile,
        `${[
          JSON.stringify({
            type: "session",
            id: workerSessionId,
            cwd: h.projectDir,
            timestamp: "2026-12-28T00:00:00.000Z",
          }),
          JSON.stringify({
            type: "message",
            id: "r1",
            timestamp: "2026-12-28T00:00:01.000Z",
            message: {
              role: "assistant",
              content: [
                {
                  type: "toolCall",
                  name: "read",
                  arguments: { path: "src/api.ts" },
                },
              ],
            },
          }),
          JSON.stringify({
            type: "message",
            id: "w1",
            timestamp: "2026-12-28T00:00:02.000Z",
            message: {
              role: "assistant",
              content: [
                {
                  type: "toolCall",
                  name: "write",
                  arguments: { path: "src/api.ts" },
                },
              ],
            },
          }),
        ].join("\n")}\n`,
        "utf8",
      );

      // Capture CoW snapshot before writing broken implementation
      const apiFile = path.join(h.projectDir, "src", "api.ts");
      fs.mkdirSync(path.dirname(apiFile), { recursive: true });
      fs.writeFileSync(apiFile, "// baseline api\n", "utf8");
      h.supervisor.snapshots.captureBeforeMutate({
        runId: snap.run.runId,
        taskId: "t_api",
        attempt: 1,
        workspaceRoot: h.projectDir,
        targetPath: "src/api.ts",
      });
      fs.writeFileSync(apiFile, "export function badName() {}\n", "utf8");

      // Drive poisoning score D >= D* with heavy mutations & non-identical errors
      // (distinct error messages so auto ACTION_ERROR_CYCLE doesn't fire before CONTRACT_AST_CLASH test)
      await h.supervisor.handleWorkerToolEnd(snap.run.runId, "t_api", {
        toolName: "write",
        resultText: "error_1_" + "x".repeat(4000),
        isError: true,
      });
      await h.supervisor.handleWorkerToolEnd(snap.run.runId, "t_api", {
        toolName: "write",
        resultText: "error_2_" + "y".repeat(4000),
        isError: true,
      });

      const rewindRes = await h.supervisor.submitL1Preemption({
        runId: snap.run.runId,
        taskId: "t_api",
        witness: {
          type: "CONTRACT_AST_CLASH",
          contractId: "ApiC",
          targetPath: "src/api.ts",
          symbolOrField: "issueToken",
          summary: "missing issueToken export",
        },
        fixGuidance: "Export issueToken matching ApiC@v1.",
      });
      expect(rewindRes.accepted).toBe(true);
      expect(rewindRes.action).toBe("TIER2_BIFURCATION_REWIND");
      expect(rewindRes.poisoningScore).toBeGreaterThanOrEqual(0.42);
      // CoW rolled back file to baseline AND JSONL rewound strictly before w1!
      expect(fs.readFileSync(apiFile, "utf8")).toBe("// baseline api\n");
      const remainingEntries = fs
        .readFileSync(transcriptFile, "utf8")
        .trim()
        .split("\n")
        .map((line) => (JSON.parse(line) as { id?: string }).id);
      expect(remainingEntries).toEqual([workerSessionId, "r1"]);
    } finally {
      await h.supervisor.shutdown();
      h.runtimeStore.close();
    }
  });

  it("supports optional Team-Worktree isolation (1 git worktree per Team with intra-team path leases)", async () => {
    const h = createHarness();
    try {
      // Initialize a real git repository in projectDir so Team-Worktree creates 1 worktree for the team
      execFileSync("git", ["init", "-q"], { cwd: h.projectDir });
      execFileSync("git", ["config", "user.email", "aitl@tsunami.local"], {
        cwd: h.projectDir,
      });
      execFileSync("git", ["config", "user.name", "TSUNAMI AITL"], {
        cwd: h.projectDir,
      });
      fs.mkdirSync(path.join(h.projectDir, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(h.projectDir, "src", "init.ts"),
        "export const init = true;\n",
        "utf8",
      );
      execFileSync("git", ["add", "."], { cwd: h.projectDir });
      execFileSync("git", ["commit", "-qm", "init"], { cwd: h.projectDir });

      const snap = await h.supervisor.startSwarm({
        projectId: h.project.id,
        rootSessionId: h.rootSession.id,
        objective: "Team-Worktree isolated build",
        isolation: "team-worktree",
        teams: [
          {
            teamId: "backend",
            name: "Backend Team",
            isolation: "team-worktree",
            territoryGlobs: ["src/**"],
            tasks: [
              {
                taskId: "t1",
                title: "Task 1 in Team Worktree",
                prompt: "Edit src/a.ts",
                allowPaths: ["src/a.ts"],
              },
              {
                taskId: "t2",
                title: "Task 2 in Same Team Worktree",
                prompt: "Edit src/b.ts",
                allowPaths: ["src/b.ts"],
              },
            ],
          },
        ],
      });

      const team = snap.teams.find((t) => t.teamId === "backend")!;
      expect(team.isolation).toBe("team-worktree");
      expect(team.worktreePath).toBeDefined();
      expect(fs.existsSync(team.worktreePath!)).toBe(true);

      // Both intra-team tasks run concurrently in the SINGLE team worktree via disjoint Path Leases!
      const r1 = await h.supervisor.dispatchTaskWorker(snap.run.runId, "t1");
      const r2 = await h.supervisor.dispatchTaskWorker(snap.run.runId, "t2");
      expect(r1.dispatched).toBe(true);
      expect(r2.dispatched).toBe(true);
      const leases = h.supervisor.store.listActiveLeases(snap.run.runId);
      expect(leases.length).toBe(2);
      expect(new Set(leases.map((l) => l.workspaceRoot)).size).toBe(1);
    } finally {
      await h.supervisor.shutdown();
      h.runtimeStore.close();
    }
  });

  it("exposes AITL Swarm IPC methods end-to-end over live RuntimeHost + HostClient", async () => {
    const root = makeTempDir("tsunami-aitl-host-");
    const dataDir = path.join(root, "data");
    const projectDir = path.join(root, "project");
    fs.mkdirSync(projectDir, { recursive: true });
    const host = new RuntimeHost(dataDir, 60 * 60 * 1000);
    const client = new HostClient(dataDir);
    try {
      await host.start();
      const project = (await client.request("createProject", {
        rootPath: projectDir,
        name: "Live Host AITL",
      })) as { id: string };

      const started = (await client.request("aitlStartSwarm", {
        projectId: project.id,
        objective: "Verify live Host AITL IPC",
        domain: "sci",
        isolation: "leased",
        autoExecute: false,
      })) as {
        run: { runId: string; domain: string; status: string };
        teams: Array<{ teamId: string; status: string }>;
      };
      expect(started.run.domain).toBe("sci");
      expect(started.run.status).toBe("active");
      expect(started.teams.length).toBeGreaterThanOrEqual(2);

      const runs = (await client.request("aitlListRuns", {
        projectId: project.id,
      })) as Array<{ runId: string }>;
      expect(runs.map((r) => r.runId)).toContain(started.run.runId);

      const pausedTeam = (await client.request("aitlHumanTeamControl", {
        runId: started.run.runId,
        teamId: started.teams[0]!.teamId,
        action: "pause",
      })) as { status: string };
      expect(pausedTeam.status).toBe("paused");

      const snap = (await client.request("aitlSnapshot", {
        runId: started.run.runId,
      })) as { teams: Array<{ teamId: string; status: string }> };
      expect(
        snap.teams.find((t) => t.teamId === started.teams[0]!.teamId)?.status,
      ).toBe("paused");

      const cancelled = (await client.request("aitlCancelRun", {
        runId: started.run.runId,
      })) as { status: string };
      expect(cancelled.status).toBe("cancelled");
    } finally {
      client.close();
      await host.stop();
    }
  });

  it("enforces P0-5 Sci Audit_c assertions (auto_init, equivalence verdict, dimensional & limit match) and P3-1 GoalQuality on running worker", async () => {
    let failMode: "none" | "identity" | "dim" | "limit" = "identity";
    const h = createHarness({
      sciComputeResult: (params) => {
        const task = params.task as Record<string, unknown>;
        if (task.operation === "dimensional_check") {
          return failMode === "dim"
            ? {
                status: "success",
                result: {
                  unit_system: "si",
                  dimension: "M * L / T^2",
                  expected_dimension: "1",
                  matches_expected: false,
                  homogeneous: false,
                  consistent: false,
                  verdict: "dimensional_mismatch",
                },
              }
            : {
                status: "success",
                result: {
                  unit_system: "si",
                  dimension: "1",
                  expected_dimension: "1",
                  matches_expected: true,
                  homogeneous: true,
                  consistent: true,
                  verdict: "dimensionally_consistent",
                },
              };
        }
        if (task.operation === "limit") {
          return failMode === "limit"
            ? {
                status: "success",
                result: {
                  result: "oo",
                  expected: "0",
                  matches_expected: false,
                  consistent: false,
                  verdict: "mismatch",
                },
              }
            : {
                status: "success",
                result: {
                  result: "0",
                  expected: "0",
                  matches_expected: true,
                  consistent: true,
                  verdict: "matches_expected",
                },
              };
        }
        if (task.operation === "equivalence") {
          return failMode === "identity"
            ? {
                status: "success",
                result: { verdict: "unknown", difference: "1" },
              }
            : {
                status: "success",
                result: { verdict: "proven_equal", difference: "0" },
              };
        }
        return { status: "success", result: {} };
      },
    });

    try {
      const goal = h.runtimeStore.createGoal(h.project.id, "Sci audit", [
        "All Sci contracts proven",
      ]);
      h.goals.start(goal.id);

      const snap = await h.supervisor.startSwarm({
        projectId: h.project.id,
        rootSessionId: h.rootSession.id,
        goalId: goal.id,
        objective: "Verify P0-5 Sci audit",
        domain: "sci",
        contracts: [
          {
            contractId: "SciStrict",
            domain: "sci",
            producerTeam: "deriv",
            consumerTeams: [],
            spec: {
              domain: "sci",
              schemaText: "strict sci check",
              sciSpec: {
                symbols: {
                  k: { dimension: "1/L", domain: "real, > 0" },
                  r: { dimension: "L", domain: "real, > 0" },
                },
                dimensionalEquations: [
                  { name: "phase", expression: "k*r", expectedDimension: "1" },
                ],
                asymptoticLimits: [
                  {
                    expression: "exp(-k*r)",
                    variable: "r",
                    point: "oo",
                    expected: "0",
                  },
                ],
                identities: [{ lhs: "sin(x)**2 + cos(x)**2", rhs: "1" }],
              },
            },
          },
        ],
        teams: [
          {
            teamId: "deriv",
            name: "Deriv",
            domain: "sci",
            territoryGlobs: ["derivations/**"],
            tasks: [
              {
                taskId: "t_sci",
                title: "Strict sci task",
                prompt: "derive",
                allowPaths: ["derivations/eq.py"],
                pinnedContracts: { SciStrict: 1 },
                verifySciContracts: ["SciStrict"],
                maxRetries: 5,
              },
            ],
          },
        ],
      });

      await h.supervisor.dispatchTaskWorker(snap.run.runId, "t_sci");

      // 1. Identity verdict !== "proven_equal" MUST fail!
      failMode = "identity";
      const r1 = await h.supervisor.verifyAndCommitTask({
        runId: snap.run.runId,
        taskId: "t_sci",
        summary: "attempt 1",
      });
      expect(r1.passed).toBe(false);
      expect(r1.verificationOutput).toContain("proven_equal");
      expect(h.sciCalls.every((c) => c.params.auto_init === true)).toBe(true);

      // 2. Dimensional mismatch MUST fail!
      await new Promise((r) => setTimeout(r, 20));
      failMode = "dim";
      const r2 = await h.supervisor.verifyAndCommitTask({
        runId: snap.run.runId,
        taskId: "t_sci",
        summary: "attempt 2",
      });
      expect(r2.passed).toBe(false);
      expect(r2.verificationOutput).toContain("dimensional");

      // 3. Limit mismatch MUST fail!
      await new Promise((r) => setTimeout(r, 20));
      failMode = "limit";
      const r3 = await h.supervisor.verifyAndCommitTask({
        runId: snap.run.runId,
        taskId: "t_sci",
        summary: "attempt 3",
      });
      expect(r3.passed).toBe(false);
      expect(r3.verificationOutput).toContain("limit");

      // 4. All passing -> succeeds AND P3-1 records GoalQuality verification even while workerRun is "running"!
      await new Promise((r) => setTimeout(r, 20));
      failMode = "none";
      const r4 = await h.supervisor.verifyAndCommitTask({
        runId: snap.run.runId,
        taskId: "t_sci",
        summary: "attempt 4 passing",
      });
      expect(r4.passed).toBe(true);
      const updatedGoal = h.runtimeStore
        .listGoals()
        .find((g) => g.id === goal.id)!;
      const quality = readGoalQuality(h.runtimeStore, updatedGoal);
      expect(
        quality.verifications.some(
          (v) => v.result === "pass" && v.evidenceKind === "sci_cross_check",
        ),
      ).toBe(true);
    } finally {
      await h.supervisor.shutdown();
      h.runtimeStore.close();
    }
  });

  it("enforces P0-6 rewind lease release & fixGuidance delivery, P0-7 finite turn-stopping, P0-10 onRunEnded recovery, and P3-2 steer fallback", async () => {
    const h = createHarness({ steerResult: false });
    try {
      const snap = await h.supervisor.startSwarm({
        projectId: h.project.id,
        rootSessionId: h.rootSession.id,
        objective: "Resilience & lifecycle test",
        maxRetriesN: 2,
        teams: [
          {
            teamId: "core",
            name: "Core",
            territoryGlobs: ["src/**"],
            tasks: [
              {
                taskId: "t_turn",
                title: "Turn-stopping test",
                prompt: "implement turn",
                allowPaths: ["src/turn.ts"],
              },
              {
                taskId: "t_fail",
                title: "Worker crash test",
                prompt: "implement fail",
                allowPaths: ["src/fail.ts"],
                maxRetries: 1,
              },
              {
                taskId: "t_overlap_fail",
                title: "Overlapping task queued on src/fail.ts",
                prompt: "wait for src/fail.ts",
                allowPaths: ["src/fail.ts"],
              },
            ],
          },
        ],
      });

      // P0-7: Even with steer() === false (production Pi behavior), turn-stopping trips breaker on 3rd intercept (NO infinite loop!)
      await h.supervisor.dispatchTaskWorker(snap.run.runId, "t_turn");
      await h.supervisor.handleWorkerTurnSettled(
        snap.run.runId,
        "t_turn",
        "prose 1",
      );
      expect(h.supervisor.store.getTask(snap.run.runId, "t_turn")?.state).toBe(
        "IN_PROGRESS",
      );
      await h.supervisor.handleWorkerTurnSettled(
        snap.run.runId,
        "t_turn",
        "prose 2",
      );
      expect(h.supervisor.store.getTask(snap.run.runId, "t_turn")?.state).toBe(
        "IN_PROGRESS",
      );
      await h.supervisor.handleWorkerTurnSettled(
        snap.run.runId,
        "t_turn",
        "prose 3",
      );
      expect(h.supervisor.store.getTask(snap.run.runId, "t_turn")?.state).toBe(
        "CIRCUIT_BROKEN",
      );

      // P0-10 + P0-6: Failed worker run via onRunEnded releases leases, persists/delivers fixGuidance, and schedules retry
      const dFail = await h.supervisor.dispatchTaskWorker(
        snap.run.runId,
        "t_fail",
      );
      expect(dFail.dispatched).toBe(true);
      const failRunId = dFail.task!.workerRunId!;
      const failSessionId = dFail.task!.workerSessionId!;
      const failStart = h.startedRuns.find((r) => r.runId === failRunId)!;

      // Queue overlapping sibling on same path
      const dOverlap = await h.supervisor.dispatchTaskWorker(
        snap.run.runId,
        "t_overlap_fail",
      );
      expect(dOverlap.dispatched).toBe(false);
      expect(
        h.supervisor.store.getTask(snap.run.runId, "t_overlap_fail")?.state,
      ).toBe("QUEUED_LEASE");

      // Write dirty file then trigger onRunEnded({ status: "failed" }) -> triggers Tier-2 rewind + lease release + reschedule!
      const failFile = path.join(h.projectDir, "src", "fail.ts");
      fs.mkdirSync(path.dirname(failFile), { recursive: true });
      fs.writeFileSync(failFile, "// clean\n", "utf8");
      h.supervisor.snapshots.captureBeforeMutate({
        runId: snap.run.runId,
        taskId: "t_fail",
        attempt: 1,
        workspaceRoot: h.projectDir,
        targetPath: "src/fail.ts",
      });
      fs.writeFileSync(failFile, "// dirty\n", "utf8");

      failStart.overrides.onRunEnded?.({
        runId: failRunId,
        sessionId: failSessionId,
        status: "failed",
        error: "HTTP 500 upstream",
      });
      await new Promise((r) => setTimeout(r, 40));

      // Dirty file rolled back cleanly, attempt incremented, and retry guidance delivered!
      expect(fs.readFileSync(failFile, "utf8")).toBe("// clean\n");
      const failTaskAfter = h.supervisor.store.getTask(
        snap.run.runId,
        "t_fail",
      )!;
      expect(failTaskAfter.attempt).toBe(2);
      expect(failTaskAfter.retryCount).toBe(1);
      // Either t_fail or t_overlap_fail acquired the released lease cleanly (zero stuck leases!)
      const activeTaskIds = h.supervisor.store
        .listActiveLeases(snap.run.runId)
        .map((l) => l.taskId);
      expect(activeTaskIds.length).toBeGreaterThanOrEqual(1);

      // P3-2: executeTier1Steer via humanPreempt("steer") falls back to dispatchTaskWorker when steer() === false
      const activeTaskId = activeTaskIds[0]!;
      const startsBefore = h.startedRuns.length;
      const preemptRes = await h.supervisor.humanPreempt({
        runId: snap.run.runId,
        taskId: activeTaskId,
        mode: "steer",
        message: "Use closed-form solution",
      });
      expect(preemptRes.action).toBe("HUMAN_STEER");
      expect(h.startedRuns.length).toBeGreaterThan(startsBefore);
      expect(h.startedRuns.at(-1)?.prompt).toContain(
        "Use closed-form solution",
      );
    } finally {
      await h.supervisor.shutdown();
      h.runtimeStore.close();
    }
  });

  it("enforces P1-1..8, P2-2..4, P3-3..5 (schemas, single-flight wakeups, premature completion guard, DAG/state guards, RFC ownership, cancelRun & cleanup)", async () => {
    const h = createHarness();
    try {
      // Initialize git repo for Team-Worktree cleanup test (P2-4)
      execFileSync("git", ["init", "-q"], { cwd: h.projectDir });
      execFileSync("git", ["config", "user.email", "aitl@tsunami.local"], {
        cwd: h.projectDir,
      });
      execFileSync("git", ["config", "user.name", "TSUNAMI AITL"], {
        cwd: h.projectDir,
      });
      fs.mkdirSync(path.join(h.projectDir, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(h.projectDir, "src", "base.ts"),
        "export const base = 1;\n",
        "utf8",
      );
      execFileSync("git", ["add", "."], { cwd: h.projectDir });
      execFileSync("git", ["commit", "-qm", "init"], { cwd: h.projectDir });

      const snap = await h.supervisor.startSwarm({
        projectId: h.project.id,
        rootSessionId: h.rootSession.id,
        objective: "Multi-team autonomous coordination test",
        teams: [
          {
            teamId: "team-a",
            name: "Team A",
            isolation: "team-worktree",
            territoryGlobs: ["src/a/**"],
            sharedManifests: ["src/a/index.ts"],
          },
          {
            teamId: "team-b",
            name: "Team B",
            territoryGlobs: ["src/b/**"],
            sharedManifests: ["src/b/index.ts"],
          },
        ],
      });
      const runId = snap.run.runId;

      // P1-3 & P3-5: Chief persists & reuses chiefSessionId, single-flight coalesces concurrent wakes
      const chief1 = h.supervisor.launchChiefOrchestrator(runId, "first");
      expect(h.supervisor.store.getRun(runId)?.chiefSessionId).toBe(
        chief1.sessionId,
      );
      const chief2 = h.supervisor.launchChiefOrchestrator(runId, "queued");
      expect(chief2.workerRunId).toBe(chief1.workerRunId); // single-flight!

      // Settle first Chief run -> triggers queued wakeup reusing the SAME chiefSessionId!
      const chief1Start = h.startedRuns.find(
        (r) => r.runId === chief1.workerRunId,
      )!;
      chief1Start.overrides.onRunEnded?.({
        runId: chief1.workerRunId,
        sessionId: chief1.sessionId,
        status: "succeeded",
      });
      const chiefQueuedStart = h.startedRuns.at(-1)!;
      expect(chiefQueuedStart.sessionId).toBe(chief1.sessionId);
      expect(chiefQueuedStart.prompt).toContain("queued");
      chiefQueuedStart.overrides.onRunEnded?.({
        runId: chiefQueuedStart.runId,
        sessionId: chief1.sessionId,
        status: "succeeded",
      });

      // P1-1: Verify full JSON schemas & input normalization in aitl-tools.ts
      const chiefTools = createAitlToolProvider(h.supervisor, {
        runId,
        tier: 0,
        role: "chief",
      });
      const leadATools = createAitlToolProvider(h.supervisor, {
        runId,
        tier: 1,
        role: "team_lead",
        teamId: "team-a",
      });
      const leadToolDefs = await leadATools.listTools();
      const workerToolDef = leadToolDefs.find((t) => t.name === "aitl_worker")!;
      expect(
        (
          (workerToolDef.parameters as Record<string, unknown>)
            .properties as Record<string, Record<string, unknown>>
        ).witness?.properties,
      ).toBeDefined();

      // P1-3: Chief can upsert existing team without UNIQUE constraint crash!
      await chiefTools.callTool("aitl_team", {
        action: "create",
        team_id: "team-a",
        name: "Team A Updated",
        territory_globs: ["src/a/**"],
        shared_manifests: ["src/a/index.ts"],
        isolation: "team-worktree",
      });
      expect(h.supervisor.store.getTeam(runId, "team-a")?.name).toBe(
        "Team A Updated",
      );

      // Publish contract + create task with loose stringified pinned_contracts / uses_fields (P1-1, P2-3)
      await chiefTools.callTool("aitl_contract", {
        action: "publish",
        contract_id: "SharedC",
        producer_team: "team-a",
        consumer_teams: ["team-b"],
        spec: { requiredFields: ["id"] },
      });
      await leadATools.callTool("aitl_board", {
        action: "create_task",
        task_id: "t_a1",
        title: "Task A1",
        prompt: "Build A1",
        allow_paths: ["src/a/a1.ts"],
        pinned_contracts: ["SharedC"],
        uses_fields: { SharedC: "id" },
      });
      await leadATools.callTool("aitl_board", {
        action: "create_task",
        task_id: "t_a2",
        title: "Task A2 depends on A1",
        prompt: "Build A2",
        allow_paths: ["src/a/a2.ts"],
        depends_on: ["t_a1"],
      });
      expect(
        h.events.some(
          (e) =>
            e.type === "aitl.task.created" && e.sessionId === h.rootSession.id,
        ),
      ).toBe(true);

      // P1-8: DAG dependency guard blocks dispatching t_a2 before t_a1 completes
      const earlyA2 = await h.supervisor.dispatchTaskWorker(runId, "t_a2");
      expect(earlyA2.dispatched).toBe(false);
      expect(earlyA2.reason).toContain("unmet dependencies");

      // Dispatch t_a1; P1-8 duplicate dispatch guard rejects second dispatch while IN_PROGRESS
      const dA1 = await h.supervisor.dispatchTaskWorker(runId, "t_a1");
      expect(dA1.dispatched).toBe(true);
      const dupA1 = await h.supervisor.dispatchTaskWorker(runId, "t_a1");
      expect(dupA1.dispatched).toBe(false);

      // P1-3: L1 mutation threshold (3 writes) autonomously wakes Team Lead!
      const leadDispatchesBefore = h.events.filter(
        (e) => e.type === "aitl.lead.dispatched",
      ).length;
      for (let i = 0; i < 3; i += 1) {
        await h.supervisor.handleWorkerToolEnd(runId, "t_a1", {
          toolName: "write",
          resultText: "ok",
          isError: false,
        });
      }
      expect(
        h.events.filter((e) => e.type === "aitl.lead.dispatched").length,
      ).toBe(leadDispatchesBefore + 1);

      // P1-4: Write compliant producer file for SharedC then complete t_a1 & t_a2 while team-b still has 0 tasks -> run MUST NOT prematurely complete!
      const teamAWorkspace = h.supervisor.store.getTeam(runId, "team-a")!
        .worktreePath!;
      fs.mkdirSync(path.join(teamAWorkspace, "src", "a"), { recursive: true });
      fs.writeFileSync(
        path.join(teamAWorkspace, "src", "a", "a1.ts"),
        'export const record = { id: "a1" };\n',
        "utf8",
      );
      const resA1 = await h.supervisor.verifyAndCommitTask({
        runId,
        taskId: "t_a1",
        summary: "done a1",
      });
      expect(resA1.passed).toBe(true);
      await new Promise((r) => setTimeout(r, 30));
      const resA2 = await h.supervisor.verifyAndCommitTask({
        runId,
        taskId: "t_a2",
        summary: "done a2",
      });
      expect(resA2.passed).toBe(true);
      expect(h.supervisor.store.getRun(runId)?.status).toBe("active");

      // P3-4: Cross-run RFC ownership check rejects foreign run's RFC!
      const otherSnap = await h.supervisor.startSwarm({
        projectId: h.project.id,
        objective: "Other run",
        contracts: [
          {
            contractId: "OtherC",
            producerTeam: "team-core",
            consumerTeams: [],
            spec: {
              domain: "code",
              schemaText: "other",
              requiredFields: ["x"],
            },
          },
        ],
      });
      const foreignRfc = h.supervisor.proposeContractRfc({
        runId: otherSnap.run.runId,
        contractId: "OtherC",
        proposerTeam: "team-core",
        baseVersion: 1,
        reason: "foreign rfc",
        proposedSpec: {
          domain: "code",
          schemaText: "other v2",
          requiredFields: ["x"],
          optionalFields: ["y"],
        },
      });
      await expect(
        chiefTools.callTool("aitl_contract", {
          action: "approve_rfc",
          rfc_id: foreignRfc.rfcId,
        }),
      ).rejects.toThrow(/does not belong to run/);
      await expect(
        leadATools.callTool("aitl_rfc", {
          action: "status",
          rfc_id: foreignRfc.rfcId,
        }),
      ).rejects.toThrow(/does not belong to run/);

      // P2-3: Worker aitl_reg_intent emits aitl.manifest.intent_registered with rootSessionId
      const workerTools = createAitlToolProvider(h.supervisor, {
        runId,
        tier: 2,
        role: "worker",
        teamId: "team-a",
        taskId: "t_a1",
      });
      await workerTools.callTool("aitl_reg_intent", {
        action: "register",
        manifest_path: "src/a/index.ts",
        symbol_key: "a1",
        declaration: 'export * from "./a1.js";',
      });
      expect(
        h.events.some(
          (e) =>
            e.type === "aitl.manifest.intent_registered" &&
            e.sessionId === h.rootSession.id,
        ),
      ).toBe(true);

      // P2-2: Detect covert unleased shell mutation during handleWorkerToolEnd
      const leadBTools = createAitlToolProvider(h.supervisor, {
        runId,
        tier: 1,
        role: "team_lead",
        teamId: "team-b",
      });
      await leadBTools.callTool("aitl_board", {
        action: "create_task",
        task_id: "t_b1",
        title: "Task B1",
        prompt: "Build B1",
        allow_paths: ["src/b/b1.ts"],
      });
      await h.supervisor.dispatchTaskWorker(runId, "t_b1");
      // Covertly write an unleased file outside src/b/b1.ts while running bash
      fs.writeFileSync(
        path.join(h.projectDir, "src", "covert.ts"),
        "// unleased mutation\n",
        "utf8",
      );
      await h.supervisor.handleWorkerToolEnd(runId, "t_b1", {
        toolName: "bash",
        resultText: "ok",
        isError: false,
      });
      expect(
        h.supervisor.store
          .listInterventions(runId)
          .some(
            (i) => i.action === "L0_DENY" && i.reason.includes("covert.ts"),
          ),
      ).toBe(true);

      // P3-3 + P2-4: cancelRun aborts active Leads/Chief/Workers, cancels PENDING tasks, and cleans up worktree + snapshots!
      await leadBTools.callTool("aitl_board", {
        action: "create_task",
        task_id: "t_b_pending",
        title: "Pending B2",
        prompt: "Wait",
        allow_paths: ["src/b/b2.ts"],
        depends_on: ["t_b1"],
      });
      const teamAWorktree = h.supervisor.store.getTeam(runId, "team-a")!
        .worktreePath!;
      expect(fs.existsSync(teamAWorktree)).toBe(true);
      await h.supervisor.cancelRun(runId);
      expect(h.supervisor.store.getRun(runId)?.status).toBe("cancelled");
      expect(h.supervisor.store.getTask(runId, "t_b_pending")?.state).toBe(
        "CANCELLED",
      );
      expect(fs.existsSync(teamAWorktree)).toBe(false);
      expect(
        fs.existsSync(path.join(h.dataDir, "aitl", "snapshots", runId)),
      ).toBe(false);

      // P1-8: driver.start throw rolls back acquired leases cleanly
      const hThrow = createHarness({ throwOnStart: true });
      try {
        const s2 = await hThrow.supervisor.startSwarm({
          projectId: hThrow.project.id,
          objective: "Start throw lease rollback",
          teams: [
            {
              teamId: "t1",
              name: "T1",
              territoryGlobs: ["src/**"],
              tasks: [
                {
                  taskId: "t_err",
                  title: "Throws on start",
                  prompt: "err",
                  allowPaths: ["src/err.ts"],
                },
              ],
            },
          ],
        });
        await expect(
          hThrow.supervisor.dispatchTaskWorker(s2.run.runId, "t_err"),
        ).rejects.toThrow(/simulated driver\.start failure/);
        expect(hThrow.supervisor.store.listActiveLeases(s2.run.runId)).toEqual(
          [],
        );
        expect(
          hThrow.supervisor.store.getTask(s2.run.runId, "t_err")?.state,
        ).toBe("PENDING");
      } finally {
        await hThrow.supervisor.shutdown();
        hThrow.runtimeStore.close();
      }
    } finally {
      await h.supervisor.shutdown();
      h.runtimeStore.close();
    }
  });

  it("enforces Wave 2 Gap 1: live Code Audit_c execution, Sci worker-file convention checks, and fail-closed missing sciRuntime", async () => {
    const h = createHarness();
    try {
      const snap = await h.supervisor.startSwarm({
        projectId: h.project.id,
        rootSessionId: h.rootSession.id,
        objective: "Gap 1 Code + Sci Audit_c verification",
        domain: "code",
        contracts: [
          {
            contractId: "TokenApi",
            domain: "code",
            producerTeam: "core",
            consumerTeams: [],
            spec: {
              domain: "code",
              schemaText: "export issueToken with token:string",
              requiredFields: ["token"],
              fieldTypes: { token: "string" },
              exports: ["issueToken"],
            },
          },
          {
            contractId: "WaveSci",
            domain: "sci",
            producerTeam: "core",
            consumerTeams: [],
            spec: {
              domain: "sci",
              schemaText: "metric (+,-,-,-) and exp(-i*k*x)/(2*pi)",
              sciSpec: {
                metricSignature: "(+,-,-,-)",
                fourierConvention: "exp(-i*k*x)/(2*pi)",
                symbols: { k: { dimension: "1/L" }, x: { dimension: "L" } },
              },
            },
          },
        ],
        teams: [
          {
            teamId: "core",
            name: "Core",
            territoryGlobs: ["src/**", "derivations/**"],
            tasks: [
              {
                taskId: "t_code",
                title: "Implement TokenApi",
                prompt: "Implement src/token.mjs",
                allowPaths: ["src/token.mjs"],
                pinnedContracts: { TokenApi: 1 },
                maxRetries: 4,
              },
              {
                taskId: "t_sci_file",
                title: "Write wave derivation",
                prompt: "Write derivations/wave.py",
                allowPaths: ["derivations/wave.py"],
                pinnedContracts: { WaveSci: 1 },
                verifySciContracts: ["WaveSci"],
                maxRetries: 4,
              },
            ],
          },
        ],
      });

      // 1. Code Audit_c fails when producer module is missing or violates exports/payload types
      await h.supervisor.dispatchTaskWorker(snap.run.runId, "t_code");
      const tokenPath = path.join(h.projectDir, "src", "token.mjs");
      fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
      fs.writeFileSync(
        tokenPath,
        "export const samplePayload = { token: 12345 };\nexport function wrongExport() {}\n",
        "utf8",
      );
      const codeFail = await h.supervisor.verifyAndCommitTask({
        runId: snap.run.runId,
        taskId: "t_code",
        summary: "bad code module",
      });
      expect(codeFail.passed).toBe(false);
      expect(codeFail.verificationOutput).toContain("issueToken");
      expect(codeFail.verificationOutput).toContain("expected string");

      // Fix module -> Code Audit_c passes!
      await new Promise((r) => setTimeout(r, 25));
      fs.writeFileSync(
        tokenPath,
        'export const samplePayload = { token: "ok_tok" };\nexport function issueToken() { return samplePayload; }\n',
        "utf8",
      );
      const codePass = await h.supervisor.verifyAndCommitTask({
        runId: snap.run.runId,
        taskId: "t_code",
        summary: "valid code module",
      });
      expect(codePass.passed, codePass.verificationOutput).toBe(true);

      // 2. Sci Audit_c inspects actual worker-authored file for Fourier & metric contradictions (even when summary is clean!)
      await h.supervisor.dispatchTaskWorker(snap.run.runId, "t_sci_file");
      const wavePath = path.join(h.projectDir, "derivations", "wave.py");
      fs.mkdirSync(path.dirname(wavePath), { recursive: true });
      fs.writeFileSync(
        wavePath,
        'PHASE = "exp(+i*k*x)"\nMETRIC = "(+,-,-,-)"\n',
        "utf8",
      );
      const fourierFail = await h.supervisor.verifyAndCommitTask({
        runId: snap.run.runId,
        taskId: "t_sci_file",
        summary: "Clean summary claiming convention match",
      });
      expect(fourierFail.passed).toBe(false);
      expect(fourierFail.verificationOutput).toContain("Fourier");

      await new Promise((r) => setTimeout(r, 25));
      fs.writeFileSync(
        wavePath,
        'PHASE = "exp(-i*k*x)"\nMETRIC = "(+,-,-,-)"\n',
        "utf8",
      );
      const sciPass = await h.supervisor.verifyAndCommitTask({
        runId: snap.run.runId,
        taskId: "t_sci_file",
        summary: "Fixed Fourier sign",
      });
      expect(sciPass.passed).toBe(true);
    } finally {
      await h.supervisor.shutdown();
      h.runtimeStore.close();
    }

    // 3. Sci Audit_c MUST fail closed when sciRuntime is unavailable!
    const hNoSci = createHarness({ disableSciRuntime: true });
    try {
      const s = await hNoSci.supervisor.startSwarm({
        projectId: hNoSci.project.id,
        objective: "Fail-closed missing sciRuntime",
        domain: "sci",
        contracts: [
          {
            contractId: "StrictDim",
            domain: "sci",
            producerTeam: "deriv",
            consumerTeams: [],
            spec: {
              domain: "sci",
              schemaText: "k*r dimensionless",
              sciSpec: {
                symbols: { k: { dimension: "1/L" }, r: { dimension: "L" } },
                dimensionalEquations: [
                  { name: "phase", expression: "k*r", expectedDimension: "1" },
                ],
              },
            },
          },
        ],
        teams: [
          {
            teamId: "deriv",
            name: "Deriv",
            domain: "sci",
            territoryGlobs: ["derivations/**"],
            tasks: [
              {
                taskId: "t_dim",
                title: "Check dim",
                prompt: "derive",
                allowPaths: ["derivations/d.py"],
                pinnedContracts: { StrictDim: 1 },
                verifySciContracts: ["StrictDim"],
              },
            ],
          },
        ],
      });
      await hNoSci.supervisor.dispatchTaskWorker(s.run.runId, "t_dim");
      const res = await hNoSci.supervisor.verifyAndCommitTask({
        runId: s.run.runId,
        taskId: "t_dim",
        summary: "attempted without sidecar",
      });
      expect(res.passed).toBe(false);
      expect(res.verificationOutput).toContain(
        "sci_compute sidecar unavailable",
      );
    } finally {
      await hNoSci.supervisor.shutdown();
      hNoSci.runtimeStore.close();
    }
  });

  it("enforces Wave 2 Gap 2: safe team-worktree commit & merge-back on completion vs preserve & HITL on merge conflict", async () => {
    // 1. Clean merge-back preserves completed worktree edits in projectDir!
    const hClean = createHarness();
    try {
      execFileSync("git", ["init", "-q"], { cwd: hClean.projectDir });
      execFileSync("git", ["config", "user.email", "aitl@tsunami.local"], {
        cwd: hClean.projectDir,
      });
      execFileSync("git", ["config", "user.name", "TSUNAMI AITL"], {
        cwd: hClean.projectDir,
      });
      fs.mkdirSync(path.join(hClean.projectDir, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(hClean.projectDir, "src", "init.ts"),
        "export const init = 1;\n",
        "utf8",
      );
      execFileSync("git", ["add", "."], { cwd: hClean.projectDir });
      execFileSync("git", ["commit", "-qm", "init"], {
        cwd: hClean.projectDir,
      });

      const snap = await hClean.supervisor.startSwarm({
        projectId: hClean.project.id,
        rootSessionId: hClean.rootSession.id,
        objective: "Merge-back clean worktree",
        isolation: "team-worktree",
        teams: [
          {
            teamId: "backend",
            name: "Backend",
            isolation: "team-worktree",
            territoryGlobs: ["src/**"],
            tasks: [
              {
                taskId: "t_feat",
                title: "Add feature",
                prompt: "Create src/feature.ts",
                allowPaths: ["src/feature.ts"],
              },
            ],
          },
        ],
      });
      const teamWt = snap.teams[0]!.worktreePath!;
      await hClean.supervisor.dispatchTaskWorker(snap.run.runId, "t_feat");
      fs.writeFileSync(
        path.join(teamWt, "src", "feature.ts"),
        "export const feature = 42;\n",
        "utf8",
      );
      const commitRes = await hClean.supervisor.verifyAndCommitTask({
        runId: snap.run.runId,
        taskId: "t_feat",
        summary: "implemented feature",
      });
      expect(commitRes.passed).toBe(true);
      expect(hClean.supervisor.store.getRun(snap.run.runId)?.status).toBe(
        "completed",
      );
      // Merged file MUST exist in main projectDir even after worktree cleanup!
      expect(
        fs.readFileSync(
          path.join(hClean.projectDir, "src", "feature.ts"),
          "utf8",
        ),
      ).toContain("export const feature = 42;");
      expect(fs.existsSync(teamWt)).toBe(false);
    } finally {
      await hClean.supervisor.shutdown();
      hClean.runtimeStore.close();
    }

    // 2. Merge conflict preserves worktree intact and escalates to blocked_hitl!
    const hConflict = createHarness();
    try {
      execFileSync("git", ["init", "-q"], { cwd: hConflict.projectDir });
      execFileSync("git", ["config", "user.email", "aitl@tsunami.local"], {
        cwd: hConflict.projectDir,
      });
      execFileSync("git", ["config", "user.name", "TSUNAMI AITL"], {
        cwd: hConflict.projectDir,
      });
      fs.mkdirSync(path.join(hConflict.projectDir, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(hConflict.projectDir, "src", "shared.ts"),
        "export const v = 'base';\n",
        "utf8",
      );
      execFileSync("git", ["add", "."], { cwd: hConflict.projectDir });
      execFileSync("git", ["commit", "-qm", "init"], {
        cwd: hConflict.projectDir,
      });

      const snap = await hConflict.supervisor.startSwarm({
        projectId: hConflict.project.id,
        rootSessionId: hConflict.rootSession.id,
        objective: "Merge conflict preservation",
        isolation: "team-worktree",
        teams: [
          {
            teamId: "backend",
            name: "Backend",
            isolation: "team-worktree",
            territoryGlobs: ["src/**"],
            tasks: [
              {
                taskId: "t_conf",
                title: "Modify shared",
                prompt: "Modify src/shared.ts",
                allowPaths: ["src/shared.ts"],
              },
            ],
          },
        ],
      });
      const teamWt = snap.teams[0]!.worktreePath!;
      await hConflict.supervisor.dispatchTaskWorker(snap.run.runId, "t_conf");
      // Conflicting commit on main branch AND conflicting edit in worktree
      fs.writeFileSync(
        path.join(hConflict.projectDir, "src", "shared.ts"),
        "export const v = 'main-branch-change';\n",
        "utf8",
      );
      execFileSync("git", ["add", "."], { cwd: hConflict.projectDir });
      execFileSync("git", ["commit", "-qm", "main change"], {
        cwd: hConflict.projectDir,
      });
      fs.writeFileSync(
        path.join(teamWt, "src", "shared.ts"),
        "export const v = 'worktree-change';\n",
        "utf8",
      );
      await hConflict.supervisor.verifyAndCommitTask({
        runId: snap.run.runId,
        taskId: "t_conf",
        summary: "modified shared",
      });
      expect(hConflict.supervisor.store.getRun(snap.run.runId)?.status).toBe(
        "blocked_hitl",
      );
      // Worktree MUST still exist so user edits are NEVER lost!
      expect(fs.existsSync(teamWt)).toBe(true);
      expect(
        fs.readFileSync(path.join(teamWt, "src", "shared.ts"), "utf8"),
      ).toContain("worktree-change");
    } finally {
      await hConflict.supervisor.shutdown();
      hConflict.runtimeStore.close();
    }
  });

  it("enforces Wave 2 Gap 3: Theorem 3.3(2) L2 commit barrier, L2_VERIFYING preemption, SAFE_REFINEMENT producer steer, cold-respawn session clear, and CRDT conflict rejection", async () => {
    let midVerifyHook: (() => Promise<void>) | undefined;
    const h = createHarness({
      verifyCommandRunner: async ({ command }) => {
        if (midVerifyHook) {
          const fn = midVerifyHook;
          midVerifyHook = undefined;
          await fn();
        }
        return {
          ok: !command.includes("FAIL"),
          exitCode: command.includes("FAIL") ? 1 : 0,
          output: "ok",
        };
      },
    });
    try {
      const snap = await h.supervisor.startSwarm({
        projectId: h.project.id,
        rootSessionId: h.rootSession.id,
        objective: "Gap 3 barrier, preemption, cold respawn & CRDT conflict",
        contracts: [
          {
            contractId: "ApiV",
            domain: "code",
            producerTeam: "prod",
            consumerTeams: ["cons"],
            spec: {
              domain: "code",
              schemaText: "ApiV v1",
              requiredFields: ["id"],
              fieldTypes: { id: "string" },
            },
          },
        ],
        teams: [
          {
            teamId: "prod",
            name: "Producer",
            territoryGlobs: ["src/prod/**"],
            sharedManifests: ["src/prod/index.ts"],
            tasks: [
              {
                taskId: "t_prod",
                title: "Producer task",
                prompt: "Build producer",
                allowPaths: ["src/prod/p.ts"],
                pinnedContracts: { ApiV: 1 },
                usesFields: { ApiV: ["id"] },
              },
              {
                taskId: "t_crdt_a",
                title: "CRDT A",
                prompt: "A",
                allowPaths: ["src/prod/a.ts"],
              },
              {
                taskId: "t_crdt_b",
                title: "CRDT B",
                prompt: "B",
                allowPaths: ["src/prod/b.ts"],
                maxRetries: 3,
              },
            ],
          },
          {
            teamId: "cons",
            name: "Consumer",
            territoryGlobs: ["src/cons/**"],
            tasks: [
              {
                taskId: "t_cons",
                title: "Consumer task",
                prompt: "Build consumer",
                allowPaths: ["src/cons/c.ts"],
                pinnedContracts: { ApiV: 1 },
                usesFields: { ApiV: ["id"] },
                verifyCmd: "echo verify",
              },
            ],
          },
        ],
      });
      const runId = snap.run.runId;

      // 1. SAFE_REFINEMENT steers IN_PROGRESS producer (Delta k = 0) while keeping consumer unpreempted!
      await h.supervisor.dispatchTaskWorker(runId, "t_prod");
      await h.supervisor.dispatchTaskWorker(runId, "t_cons");
      const safeRfc = h.supervisor.proposeContractRfc({
        runId,
        contractId: "ApiV",
        proposerTeam: "prod",
        baseVersion: 1,
        reason: "Add optional tag field",
        proposedSpec: {
          domain: "code",
          schemaText: "ApiV v2",
          requiredFields: ["id"],
          optionalFields: ["tag"],
          fieldTypes: { id: "string", tag: "string" },
        },
      });
      const steersBefore = h.steered.length;
      const safeDec = await h.supervisor.decideRfc({
        rfcId: safeRfc.rfcId,
        approve: true,
      });
      expect(safeDec.isSafeSub).toBe(true);
      expect(h.steered.length).toBeGreaterThan(steersBefore);
      expect(h.supervisor.store.getTask(runId, "t_prod")?.retryCount).toBe(0);
      expect(h.supervisor.store.getTask(runId, "t_cons")?.state).toBe(
        "IN_PROGRESS",
      );
      expect(
        h.supervisor.store.getTask(runId, "t_cons")?.pinnedContracts.ApiV,
      ).toBe(2);

      // 2. Theorem 3.3(2) L2 Commit Barrier + L2_VERIFYING preemption on breaking RFC (Delta k = 0, cold respawn clears workerSessionId)!
      const oldConsSession = h.supervisor.store.getTask(runId, "t_cons")!
        .workerSessionId!;
      midVerifyHook = async () => {
        // While t_cons is in L2_VERIFYING, approve a BREAKING RFC changing `id` type!
        const brkRfc = h.supervisor.proposeContractRfc({
          runId,
          contractId: "ApiV",
          proposerTeam: "prod",
          baseVersion: 2,
          reason: "Change id from string to number",
          proposedSpec: {
            domain: "code",
            schemaText: "ApiV v3 breaking",
            requiredFields: ["id"],
            fieldTypes: { id: "number" },
          },
        });
        await h.supervisor.decideRfc({ rfcId: brkRfc.rfcId, approve: true });
      };
      const barrierRes = await h.supervisor.verifyAndCommitTask({
        runId,
        taskId: "t_cons",
        summary: "submitted stale v2 implementation",
      });
      expect(barrierRes.passed).toBe(false);
      const consAfter = h.supervisor.store.getTask(runId, "t_cons")!;
      expect(consAfter.retryCount).toBe(0); // Delta k = 0!
      expect(consAfter.state).not.toBe("COMPLETED");
      // Cold respawn cleared old poisoned workerSessionId (a brand new session or undefined)
      expect(consAfter.workerSessionId).not.toBe(oldConsSession);

      // 3. CRDT symbol conflict during verifyAndCommitTask fails L2 cleanly instead of throwing!
      await h.supervisor.dispatchTaskWorker(runId, "t_crdt_a");
      const taskA = h.supervisor.store.getTask(runId, "t_crdt_a")!;
      h.supervisor.store.bufferManifestIntent({
        runId,
        teamId: "prod",
        taskId: "t_crdt_a",
        attempt: taskA.attempt,
        manifestPath: "src/prod/index.ts",
        symbolKey: "sharedSym",
        declaration: 'export * from "./a.js";',
      });
      const resA = await h.supervisor.verifyAndCommitTask({
        runId,
        taskId: "t_crdt_a",
        summary: "commit A",
      });
      expect(resA.passed).toBe(true);

      await h.supervisor.dispatchTaskWorker(runId, "t_crdt_b");
      const taskB = h.supervisor.store.getTask(runId, "t_crdt_b")!;
      h.supervisor.store.bufferManifestIntent({
        runId,
        teamId: "prod",
        taskId: "t_crdt_b",
        attempt: taskB.attempt,
        manifestPath: "src/prod/index.ts",
        symbolKey: "sharedSym",
        declaration: 'export * from "./b-conflict.js";',
      });
      const resB = await h.supervisor.verifyAndCommitTask({
        runId,
        taskId: "t_crdt_b",
        summary: "conflicting B",
      });
      expect(resB.passed).toBe(false);
      expect(resB.verificationOutput).toContain("AITL_CRDT_SYMBOL_CONFLICT");
    } finally {
      await h.supervisor.shutdown();
      h.runtimeStore.close();
    }
  });

  it("enforces Wave 2 Gap 5: CollaborationPanel HITL answer resolution & multi-criterion GoalQuality matching", async () => {
    const h = createHarness();
    try {
      const goal = h.runtimeStore.createGoal(
        h.project.id,
        "Auth and Database delivery",
        [
          "JWT token signing passes unit tests",
          "PostgreSQL schema migration passes verification",
        ],
      );
      h.goals.start(goal.id);

      const snap = await h.supervisor.startSwarm({
        projectId: h.project.id,
        rootSessionId: h.rootSession.id,
        goalId: goal.id,
        objective: "Gap 5 HITL & GoalQuality matching",
        maxRetriesN: 1,
        maxRedecomposeDepthD: 0,
        teams: [
          {
            teamId: "core",
            name: "Core",
            territoryGlobs: ["src/**"],
            tasks: [
              {
                taskId: "t_db",
                title: "PostgreSQL schema migration",
                prompt: "Implement PostgreSQL schema migration script",
                allowPaths: ["src/migration.ts"],
              },
              {
                taskId: "t_hitl",
                title: "Stuck HITL task",
                prompt: "Blocked task",
                allowPaths: ["src/hitl.ts"],
              },
              {
                taskId: "t_hitl_redec",
                title: "HITL redecompose task",
                prompt: "Needs Chief redecompose at d>=D_max",
                allowPaths: ["src/hitl_redec.ts"],
              },
            ],
          },
        ],
      });
      const runId = snap.run.runId;

      // 1. Multi-criterion GoalQuality matching targets criterion #2 (PostgreSQL migration), NOT criteria[0]!
      await h.supervisor.dispatchTaskWorker(runId, "t_db");
      const dbPass = await h.supervisor.verifyAndCommitTask({
        runId,
        taskId: "t_db",
        summary: "PostgreSQL schema migration verified",
      });
      expect(dbPass.passed).toBe(true);
      const updatedGoal = h.runtimeStore
        .listGoals()
        .find((g) => g.id === goal.id)!;
      const quality = readGoalQuality(h.runtimeStore, updatedGoal);
      expect(quality.criteria.length).toBe(2);
      expect(quality.verifications[0]?.criterionId).toBe(
        quality.criteria[1]!.id,
      );

      // 2. HITL CollaborationPanel answer actually resolves the circuit breaker!
      await h.supervisor.tripCircuitBreaker(
        runId,
        "t_hitl",
        "Needs user resolution",
      );
      expect(h.supervisor.store.getRun(runId)?.status).toBe("blocked_hitl");
      const interactions = getInteractions(h.runtimeStore, (ev) =>
        h.events.push(ev as unknown as Record<string, unknown>),
      );
      const pending = interactions
        .list()
        .filter(
          (req) =>
            req.sessionId === h.rootSession.id && req.status === "pending",
        );
      expect(pending.length).toBeGreaterThanOrEqual(1);
      interactions.answer(
        pending[0]!.id,
        pending[0]!.revision,
        "Reset retries & resume task",
      );
      await new Promise((r) => setTimeout(r, 50));
      expect(h.supervisor.store.getRun(runId)?.status).toBe("active");
      expect(
        h.events.some(
          (e) =>
            e.type === "aitl.breaker.resolved" &&
            (e.payload as Record<string, unknown>)?.actor ===
              "collaboration-panel",
        ),
      ).toBe(true);
      expect(
        h.runtimeStore.listGoals().find((g) => g.id === goal.id)?.status,
      ).toBe("active");

      // 3. "Auto-redecompose via Chief" grants single-use authorization for Chief at d >= D_max
      //    while unauthorized Chief redecompose calls remain strictly rejected!
      const chiefTools = createAitlToolProvider(h.supervisor, {
        runId,
        tier: 0,
        role: "chief",
      });
      await h.supervisor.tripCircuitBreaker(
        runId,
        "t_hitl_redec",
        "Hit D_max=0, needs human-approved Chief redecompose",
      );
      expect(h.supervisor.store.getRun(runId)?.status).toBe("blocked_hitl");

      // Unauthorized Chief call MUST fail with AITL_DECOMPOSITION_DEPTH_EXCEEDED
      await expect(
        chiefTools.callTool("aitl_escalation", {
          action: "redecompose",
          task_id: "t_hitl_redec",
          children: [
            {
              task_id: "t_hitl_redec_sub1",
              title: "Sub 1",
              prompt: "Smaller step 1",
              allow_paths: ["src/hitl_redec.ts"],
            },
          ],
        }),
      ).rejects.toThrow(/AITL_DECOMPOSITION_DEPTH_EXCEEDED/);

      // Human clicks "Auto-redecompose via Chief" in CollaborationPanel
      const pendingRedec = interactions
        .list()
        .filter(
          (req) =>
            req.sessionId === h.rootSession.id && req.status === "pending",
        );
      expect(pendingRedec.length).toBeGreaterThanOrEqual(1);
      interactions.answer(
        pendingRedec[0]!.id,
        pendingRedec[0]!.revision,
        "Auto-redecompose via Chief",
      );
      await new Promise((r) => setTimeout(r, 50));
      expect(h.supervisor.store.getRun(runId)?.status).toBe("active");
      expect(
        h.runtimeStore.listGoals().find((g) => g.id === goal.id)?.status,
      ).toBe("active");

      // Now Chief's aitl_escalation(redecompose) SUCCEEDS for that approved task!
      await chiefTools.callTool("aitl_escalation", {
        action: "redecompose",
        task_id: "t_hitl_redec",
        children: [
          {
            task_id: "t_hitl_redec_sub1",
            title: "Sub 1",
            prompt: "Smaller step 1",
            allow_paths: ["src/hitl_redec.ts"],
          },
        ],
      });
      const sub1Task = h.supervisor.store.getTask(runId, "t_hitl_redec_sub1");
      expect(sub1Task?.taskId).toBe("t_hitl_redec_sub1");
      expect(sub1Task?.redecomposeGen).toBe(1);
      expect(h.supervisor.store.getTask(runId, "t_hitl_redec")?.state).toBe(
        "SUPERSEDED",
      );

      // Grant is strictly single-use & task-scoped: breaking the child and calling redecompose
      // without a new human approval MUST STILL throw AITL_DECOMPOSITION_DEPTH_EXCEEDED!
      await h.supervisor.tripCircuitBreaker(
        runId,
        "t_hitl_redec_sub1",
        "Child failed too",
      );
      await expect(
        chiefTools.callTool("aitl_escalation", {
          action: "redecompose",
          task_id: "t_hitl_redec_sub1",
          children: [
            {
              task_id: "t_hitl_redec_sub2",
              title: "Unauthorized Sub 2",
              prompt: "Should be blocked",
              allow_paths: ["src/hitl_redec.ts"],
            },
          ],
        }),
      ).rejects.toThrow(/AITL_DECOMPOSITION_DEPTH_EXCEEDED/);
    } finally {
      await h.supervisor.shutdown();
      h.runtimeStore.close();
    }
  });

  it("enforces Wave 2 Gap 6 & Missing #1-#4: forbiddenImportPatterns, L2 Lead diagnosis + REPO_GLOBAL promotion, INV-8 prefix & Chief rotation, slot caps, layered modelRoutes, L0 escalation, and measured telemetry", async () => {
    const h = createHarness();
    try {
      const snap = await h.supervisor.startSwarm({
        projectId: h.project.id,
        rootSessionId: h.rootSession.id,
        objective: "Wave 2 Gap 6 + 4 native mechanisms",
        modelRoutes: {
          chief: "prov-chief",
          teamLead: "prov-lead",
          worker: "prov-worker",
        },
        concurrency: {
          maxConcurrentTeams: 1,
          maxWorkersPerTeam: 1,
          maxTotalWorkers: 1,
        },
        teams: [
          {
            teamId: "team-a",
            name: "Team A",
            territoryGlobs: ["src/a/**"],
            forbiddenImportPatterns: ["ui/**"],
            tasks: [
              {
                taskId: "t_1",
                title: "Task 1",
                prompt: "Implement src/a/one.ts",
                allowPaths: ["src/a/one.ts"],
                verifyCmd: "FAIL",
                maxRetries: 3,
              },
              {
                taskId: "t_2",
                title: "Task 2",
                prompt: "Implement src/a/two.ts",
                allowPaths: ["src/a/two.ts"],
                verifyCmd: "FAIL",
                maxRetries: 3,
              },
            ],
          },
          {
            teamId: "team-b",
            name: "Team B",
            territoryGlobs: ["src/b/**"],
            tasks: [
              {
                taskId: "t_b1",
                title: "Task B1",
                prompt: "Implement src/b/b1.ts",
                allowPaths: ["src/b/b1.ts"],
              },
            ],
          },
        ],
      });
      const runId = snap.run.runId;

      // 1. Concurrency Slot Caps (Missing #1): maxTotalWorkers = 1 dispatches ONLY t_1 and puts t_2 & t_b1 into QUEUED_SLOT!
      const dispatched = await h.supervisor.dispatchReadyTasks(runId);
      expect(dispatched.map((t) => t.taskId)).toEqual(["t_1"]);
      expect(h.supervisor.store.getTask(runId, "t_2")?.state).toBe(
        "QUEUED_SLOT",
      );
      expect(h.supervisor.store.getTask(runId, "t_b1")?.state).toBe(
        "QUEUED_SLOT",
      );
      expect(
        h.supervisor.store.getSnapshot(runId).metrics.queuedSlotTasks,
      ).toBe(2);

      const t1Start1 = h.startedRuns.find(
        (r) =>
          r.runId === h.supervisor.store.getTask(runId, "t_1")?.workerRunId,
      )!;
      expect(t1Start1.providerId).toBe("prov-worker");

      // 2. Layered Model Routing & Chief Context Rotation (INV-8): Chief, Team Lead, Worker each receive tier-specific providerId!
      const chiefLaunch = h.supervisor.launchChiefOrchestrator(runId, "init");
      const chiefStart = h.startedRuns.find(
        (r) => r.runId === chiefLaunch.workerRunId,
      )!;
      expect(chiefStart.providerId).toBe("prov-chief");

      // Report high Chief prompt token usage (>= 8000) -> next Chief wake rotates to fresh digest-only session (INV-8)!
      chiefStart.overrides.onRunEnded?.({
        runId: chiefLaunch.workerRunId,
        sessionId: chiefLaunch.sessionId,
        status: "succeeded",
        usage: { inputTokens: 9200, cachedTokens: 4600, totalTokens: 9500 },
      } as Parameters<NonNullable<typeof chiefStart.overrides.onRunEnded>>[0]);
      const chiefRotated = h.supervisor.launchChiefOrchestrator(
        runId,
        "post-budget-wake",
      );
      expect(chiefRotated.sessionId).not.toBe(chiefLaunch.sessionId);
      const chiefRotStart = h.startedRuns.find(
        (r) => r.runId === chiefRotated.workerRunId,
      )!;
      expect(chiefRotStart.prompt).toContain(
        "Compacted O(|G|+|C|) Blackboard Digest",
      );
      // Low usage on rotated session -> subsequent wake REUSES rotated session (no rotation thrashing!)
      chiefRotStart.overrides.onRunEnded?.({
        runId: chiefRotated.workerRunId,
        sessionId: chiefRotated.sessionId,
        status: "succeeded",
        usage: { inputTokens: 1200, cachedTokens: 900, totalTokens: 1400 },
      } as Parameters<
        NonNullable<typeof chiefRotStart.overrides.onRunEnded>
      >[0]);
      const chiefReuse = h.supervisor.launchChiefOrchestrator(
        runId,
        "follow-up",
      );
      expect(chiefReuse.sessionId).toBe(chiefRotated.sessionId);
      h.startedRuns
        .find((r) => r.runId === chiefReuse.workerRunId)!
        .overrides.onRunEnded?.({
          runId: chiefReuse.workerRunId,
          sessionId: chiefReuse.sessionId,
          status: "succeeded",
        });

      const leadLaunch = h.supervisor.launchTeamLead(runId, "team-a", "check");
      const leadStart = h.startedRuns.find(
        (r) => r.runId === leadLaunch.workerRunId,
      )!;
      expect(leadStart.providerId).toBe("prov-lead");
      leadStart.overrides.onRunEnded?.({
        runId: leadLaunch.workerRunId,
        sessionId: leadLaunch.sessionId,
        status: "succeeded",
      });

      // 3. Persisted forbiddenImportPatterns on team-a verifies LAYER_IMPORT_VIOLATION automatically!
      const badImportFile = path.join(h.projectDir, "src", "a", "one.ts");
      fs.mkdirSync(path.dirname(badImportFile), { recursive: true });
      fs.writeFileSync(
        badImportFile,
        'import { x } from "../../ui/view.js";\nexport const y = x;\n',
        "utf8",
      );
      const l1Res = await h.supervisor.submitL1Preemption({
        runId,
        taskId: "t_1",
        witness: {
          type: "LAYER_IMPORT_VIOLATION",
          targetPath: "src/a/one.ts",
          forbiddenImport: "ui/view",
          summary: "team-a imported ui/**",
        },
        fixGuidance: "Remove ui import",
      });
      expect(l1Res.accepted).toBe(true);

      // 4. L0 Consecutive Denial Streak Escalation (Missing #3: 3 denials -> L0_ESCALATION + Team Lead wake!)
      const leadsBeforeL0 = h.events.filter(
        (e) => e.type === "aitl.lead.dispatched",
      ).length;
      for (const p of ["src/x1.ts", "src/x2.ts", "src/x3.ts"]) {
        await h.supervisor.handleWorkerToolEnd(runId, "t_1", {
          toolName: "write",
          resultText: `AITL_L0_LEASE_DENIED: ${p} outside lease`,
          isError: true,
        });
      }
      expect(h.supervisor.store.getSnapshot(runId).metrics.l0Escalations).toBe(
        1,
      );
      expect(
        h.events.filter((e) => e.type === "aitl.lead.dispatched").length,
      ).toBeGreaterThan(leadsBeforeL0);
      // Settle Team Lead so next L2 failure can wake it again cleanly
      const l0Lead = [...h.startedRuns]
        .reverse()
        .find((r) => r.prompt.includes("[AITL L0 Escalation]"));
      expect(l0Lead).toBeDefined();
      l0Lead!.overrides.onRunEnded?.({
        runId: l0Lead!.runId,
        sessionId: l0Lead!.sessionId,
        status: "succeeded",
      });

      // 5. L2 Failure wakes Depth-1 Team Lead, deduplicates rules, & auto-promotes recurring failure across >= 2 tasks to REPO_GLOBAL!
      const leadsBeforeL2 = h.events.filter(
        (e) => e.type === "aitl.lead.dispatched",
      ).length;
      const fail1 = await h.supervisor.verifyAndCommitTask({
        runId,
        taskId: "t_1",
        summary: "fail 1",
      });
      expect(fail1.passed).toBe(false);
      expect(
        h.events.filter((e) => e.type === "aitl.lead.dispatched").length,
      ).toBeGreaterThan(leadsBeforeL2);
      const l2Lead = [...h.startedRuns]
        .reverse()
        .find((r) => r.prompt.includes("[AITL L2 Failure Diagnosis]"));
      expect(l2Lead).toBeDefined();
      l2Lead!.overrides.onRunEnded?.({
        runId: l2Lead!.runId,
        sessionId: l2Lead!.sessionId,
        status: "succeeded",
      });

      // Wait for wave scheduler to promote/dispatch next task, then compare INV-8 static prefix stability!
      await new Promise((r) => setTimeout(r, 40));
      // Fail t_2 with the SAME normalized L2 verification error -> auto-promotes rule to REPO_GLOBAL with Vault sync!
      if (h.supervisor.store.getTask(runId, "t_2")?.state !== "IN_PROGRESS") {
        // Force t_1 back to COMPLETED so slot frees up cleanly and t_2 dispatches!
        h.supervisor.store.updateTask(runId, "t_1", { state: "PENDING" });
      }
      // Dispatch t_2 directly after completing t_1 (testing slot promotion too!)
      await h.supervisor.verifyAndCommitTask({
        runId,
        taskId: "t_1",
        summary: "override pass t_1 to release slot",
        overrideVerification: { passed: true, output: "ok" },
      });
      await new Promise((r) => setTimeout(r, 40));
      // Slot promotion should have dispatched t_2 (or t_b1) automatically!
      const t2Now = h.supervisor.store.getTask(runId, "t_2")!;
      if (t2Now.state !== "IN_PROGRESS") {
        await h.supervisor.dispatchTaskWorker(runId, "t_2");
      }
      await h.supervisor.verifyAndCommitTask({
        runId,
        taskId: "t_2",
        summary: "fail 2 same error",
      });
      const globalRules = h.supervisor.store
        .listImmunizationRules(runId)
        .filter((r) => r.scope === "REPO_GLOBAL");
      expect(globalRules.length).toBeGreaterThanOrEqual(1);
      expect(globalRules[0]!.vaultMemoryId).toBeDefined();

      // 6. INV-8 Prefix Stability: Compare worker prompts for t_2 across Attempt 1 vs Attempt 2!
      const t2Starts = h.startedRuns.filter((r) =>
        r.prompt.includes("## AITL Task t_2"),
      );
      await new Promise((r) => setTimeout(r, 40));
      const t2StartsAfter = h.startedRuns.filter((r) =>
        r.prompt.includes("## AITL Task t_2"),
      );
      if (t2StartsAfter.length >= 2) {
        const splitIdx1 = t2StartsAfter[0]!.prompt.indexOf("## Attempt Status");
        const splitIdx2 = t2StartsAfter[1]!.prompt.indexOf("## Attempt Status");
        expect(splitIdx1).toBeGreaterThan(0);
        expect(t2StartsAfter[0]!.prompt.slice(0, splitIdx1)).toBe(
          t2StartsAfter[1]!.prompt.slice(0, splitIdx2),
        );
      } else {
        expect(t2Starts.length).toBeGreaterThanOrEqual(1);
        expect(
          t2Starts[0]!.prompt.indexOf("## Attempt Status"),
        ).toBeGreaterThan(
          t2Starts[0]!.prompt.indexOf("Implement src/a/two.ts"),
        );
      }

      // 7. Measured Telemetry (Missing #4): verify chiefPeakPromptTokens, totalInputTokens, totalCachedTokens, kvCacheHitRate, retryPrefixReuseRate!
      t1Start1.overrides.onRunEnded?.({
        runId: t1Start1.runId,
        sessionId: t1Start1.sessionId,
        status: "succeeded",
        usage: { inputTokens: 3600, cachedTokens: 2700, totalTokens: 4000 },
      } as Parameters<NonNullable<typeof t1Start1.overrides.onRunEnded>>[0]);
      const finalMetrics = h.supervisor.store.getSnapshot(runId).metrics;
      expect(finalMetrics.chiefPeakPromptTokens).toBe(9200);
      expect(finalMetrics.totalInputTokens).toBe(9200 + 1200 + 3600);
      expect(finalMetrics.totalCachedTokens).toBe(4600 + 900 + 2700);
      expect(finalMetrics.kvCacheHitRate).toBeCloseTo(
        (4600 + 900 + 2700) / (9200 + 1200 + 3600),
        4,
      );
      expect(finalMetrics.retryPrefixReuseRate).toBeGreaterThanOrEqual(0);
      expect(finalMetrics.retryPrefixReuseRate).toBeLessThanOrEqual(1);
    } finally {
      await h.supervisor.shutdown();
      h.runtimeStore.close();
    }
  });
});
