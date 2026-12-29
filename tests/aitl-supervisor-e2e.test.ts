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
  sciComputeResult?: Record<string, unknown>;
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

  const driver: AitlRunDriver = {
    start: ({ sessionId }) => {
      const run = runtimeStore.createRun(sessionId, "mock", "mock-model");
      runtimeStore.updateRun(run.id, "running");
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
      return true;
    },
  };

  const fakeSciRuntime = {
    call: async (_method: string, _params: Record<string, unknown>) =>
      options?.sciComputeResult ?? { ok: true, status: "ok", consistent: true },
  } as unknown as import("../src/runtime/sci/sci-runtime.js").SciRuntimeManager;

  const supervisor = new AitlSupervisorService({
    runtimeStore,
    dataDir,
    vault,
    goals,
    sciRuntime: fakeSciRuntime,
    driver,
    emit: (ev) => {
      events.push(ev as unknown as Record<string, unknown>);
    },
    verifyCommandRunner: async ({ command }) => ({
      ok: !command.includes("FAIL"),
      exitCode: command.includes("FAIL") ? 1 : 0,
      output: command.includes("FAIL") ? "assertion failed" : "all tests pass",
    }),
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

      // User-only humanResolveBreaker resets retries and unblocks the run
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

      // Crash recovery: simulate crashed IN_PROGRESS worker with dirty CoW file
      const dSib = await h.supervisor.dispatchTaskWorker(
        snap.run.runId,
        "t_sibling",
      );
      expect(dSib.dispatched).toBe(true);
      const sibFile = path.join(h.projectDir, "src", "sibling.ts");
      fs.mkdirSync(path.dirname(sibFile), { recursive: true });
      fs.writeFileSync(sibFile, "// clean baseline\n", "utf8");
      h.supervisor.snapshots.captureBeforeMutate({
        runId: snap.run.runId,
        taskId: "t_sibling",
        attempt: 1,
        workspaceRoot: h.projectDir,
        targetPath: "src/sibling.ts",
      });
      fs.writeFileSync(sibFile, "// partial crash garbage\n", "utf8");
      // Simulate Host crash leaving worker run interrupted
      h.runtimeStore.updateRun(dSib.task!.workerRunId!, "interrupted");
      const recovered = await h.supervisor.recover();
      expect(recovered).toContain(`${snap.run.runId}:t_sibling`);
      expect(fs.readFileSync(sibFile, "utf8")).toBe("// clean baseline\n");
      expect(
        h.supervisor.store.getTask(snap.run.runId, "t_sibling")?.state,
      ).toBe("PENDING");
      expect(h.supervisor.store.listActiveLeases(snap.run.runId)).toEqual([]);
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
});
