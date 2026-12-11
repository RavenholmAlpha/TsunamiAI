import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { rankMentions } from "../src/renderer/mentions.js";
import { filterSlashCommands } from "../src/renderer/slashCommands.js";
import {
  assertComputeBudget,
  readBudget,
  recordComputeUsage,
} from "../src/runtime/goal-budget.js";
import { MultiAgentCoordinator } from "../src/runtime/multi-agent.js";
import { SciRuntimeManager } from "../src/runtime/sci/sci-runtime.js";
import { createSciToolProvider } from "../src/runtime/sci/sci-tools.js";
import { SecretStore } from "../src/runtime/secrets.js";
import { SkillsManager } from "../src/runtime/skills.js";
import { RuntimeStore } from "../src/runtime/store.js";
import { SubagentService } from "../src/runtime/subagent-service.js";
import { VaultAdapter } from "../src/runtime/vault-adapter.js";
import {
  captureWorkspaceSnapshot,
  computeWorkspaceDigest,
  diffWorkspaceSnapshots,
} from "../src/runtime/workspace-digest.js";

const tempDirs: string[] = [];
const runtimes: SciRuntimeManager[] = [];

afterEach(async () => {
  for (const rt of runtimes.splice(0)) await rt.stop();
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
});

async function mkTemp(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

type ToolReply<T = unknown> = {
  content: Array<Record<string, unknown>>;
  structuredContent: T;
};

describe("TSUNAMI Sci real case non-Git Goal, scratch subagent, async job & budget E2E", () => {
  it("runs monochromatic-two-vortex case end-to-end on a non-Git folder with scratch sci-verifier, async compute, budgets & human sign-off", async () => {
    const caseDir = path.resolve(
      "python",
      "mathskill",
      "cases",
      "monochromatic-two-vortex-2026-11-09",
    );
    const workspace = await mkTemp("tsunami-sci-vortex-nongit-");
    const dataDir = await mkTemp("tsunami-sci-vortex-data-");
    const store = new RuntimeStore(dataDir);
    const vault = new VaultAdapter(dataDir);
    const sci = new SciRuntimeManager();
    runtimes.push(sci);
    let subagents: SubagentService | undefined;

    try {
      // 1. Copy real case notes into a non-Git research workspace (no .git!)
      const caseReadme = path.join(caseDir, "README.md");
      const localReadme = path.join(workspace, "two-vortex-case.md");
      await fs.copyFile(caseReadme, localReadme);
      const beforeSnap = await captureWorkspaceSnapshot(workspace);
      const digestBefore = await computeWorkspaceDigest(workspace);
      expect(digestBefore).toMatch(/^fs:[a-f0-9]{64}$/);

      const project = store.createProject({
        rootPath: workspace,
        name: "Two-Vortex Non-Git Research",
      });
      const session = store.createSession(project.id, "Vortex Goal Session");

      // Create a Goal with scientific compute budget cap
      const goal = store.createGoal(
        project.id,
        "Verify Kallen factorization and two-vortex OAM sign",
        [
          "Equivalence check proves Kallen polynomial identity",
          "Human signs off derivation status",
        ],
        {
          budget: {
            steps: 20,
            tokens: 100_000,
            timeMs: 300_000,
            concurrency: 2,
          },
        },
      );
      store.saveDocument("session-budget-goal", session.id, goal.id);
      store.saveDocument("goal-sci-budget", goal.id, {
        computeRuns: 4,
        computeCpuMs: 120_000,
      });

      const fullProvider = createSciToolProvider(sci, {
        projectId: project.id,
        projectRoot: workspace,
        sessionId: session.id,
        runId: "run_case_1",
        tier: "full",
        store,
      });

      // 2. Ingest real case README into immutable L1 snapshot, extract cards, route
      const ingestRes = (await fullProvider.callTool("sci_ingest", {
        source: localReadme,
        document_id: "vortex_case_notes",
        title: "Monochromatic Two-Vortex Case Notes",
        doc_role: "derivation_note",
      })) as ToolReply<{ document_id: string; block_count: number }>;
      expect(ingestRes.structuredContent.block_count).toBeGreaterThan(0);

      await fullProvider.callTool("sci_card_extract", {
        document_id: "vortex_case_notes",
      });
      const routeRes = (await fullProvider.callTool("sci_route", {
        query: "Kallen polynomial two vortex azimuthal sign",
        abstract_query:
          "triangle polynomial factorization algebraic equivalence",
      })) as ToolReply<{
        channels: { channel_a_relevance: Array<{ block_id: string }> };
      }>;
      expect(
        routeRes.structuredContent.channels.channel_a_relevance.length,
      ).toBeGreaterThan(0);
      const anchorBlockId =
        routeRes.structuredContent.channels.channel_a_relevance[0]!.block_id;

      // 3. Execute real Kallen factorization task from the case directory (re-anchored to our ingested block)
      const kallenRaw = JSON.parse(
        await fs.readFile(
          path.join(caseDir, "tasks", "kallen-factorization.json"),
          "utf8",
        ),
      ) as Record<string, unknown>;
      const kallenTask = { ...kallenRaw, source_blocks: [anchorBlockId] };

      const compRes = (await fullProvider.callTool("sci_compute", {
        task: kallenTask,
      })) as ToolReply<{
        status: string;
        run_id: string;
        result: { verdict: string; difference: string };
      }>;
      expect(compRes.structuredContent.status).toBe("success");
      expect(compRes.structuredContent.result.verdict).toBe("proven_equal");
      expect(compRes.structuredContent.result.difference).toBe("0");

      // 4. Execute 4D QMC integration + async sci_compute -> sci_job_status polling
      const qmcRes = (await fullProvider.callTool("sci_compute", {
        task: {
          operation: "qmc_integrate",
          symbols: {
            u1: { real: true },
            u2: { real: true },
            u3: { real: true },
            u4: { real: true },
          },
          variables: ["u1", "u2", "u3", "u4"],
          bounds: [
            [0, 1],
            [0, 1],
            [0, 1],
            [0, 1],
          ],
          expression: "u1 * u2 * u3 * u4",
          method: "sobol",
          seed: 7,
          n_samples: 512,
          n_replicates: 4,
        },
      })) as ToolReply<{
        status: string;
        result: {
          value: number;
          plot_spec: { series: Array<{ errorBars: unknown[] }> };
        };
      }>;
      expect(qmcRes.structuredContent.status).toBe("success");
      // Exact integral of u1*u2*u3*u4 over [0,1]^4 is (1/2)^4 = 0.0625
      expect(qmcRes.structuredContent.result.value).toBeCloseTo(0.0625, 3);
      expect(
        qmcRes.structuredContent.result.plot_spec.series[0]?.errorBars.length,
      ).toBeGreaterThanOrEqual(3);

      const asyncSubmit = (await fullProvider.callTool("sci_compute", {
        async: true,
        task: {
          operation: "solve_equation",
          symbols: { x: { real: true } },
          equation: "x**2 - 25 = 0",
          variable: "x",
        },
      })) as ToolReply<{ job_id: string; status: string }>;
      expect(asyncSubmit.structuredContent.job_id).toMatch(/^scijob_/);

      let jobDone: { status: string } | undefined;
      for (let i = 0; i < 60; i += 1) {
        const poll = (await fullProvider.callTool("sci_job_status", {
          job_id: asyncSubmit.structuredContent.job_id,
        })) as ToolReply<{ status: string }>;
        if (
          ["succeeded", "failed", "cancelled"].includes(
            poll.structuredContent.status,
          )
        ) {
          jobDone = poll.structuredContent;
          break;
        }
        await new Promise((r) => setTimeout(r, 80));
      }
      expect(jobDone?.status).toBe("succeeded");

      // 5. Verify Goal scientific compute budget accounting & cap enforcement
      const ledger = readBudget(store, goal.id);
      expect(ledger.computeRuns).toBe(3);
      recordComputeUsage(store, goal.id, "run_case_1", 10);
      expect(() => assertComputeBudget(store, goal.id)).toThrow(
        /GOAL_COMPUTE_BUDGET_EXCEEDED/,
      );

      // 6. Verify non-Git RunChanges snapshot diff
      const draftPath = path.join(workspace, "derivation-memo.tex");
      await fs.writeFile(
        draftPath,
        "\\section{Kallen Check}\nVerified $\\lambda(x,y,z)$.\n",
      );
      const afterSnap = await captureWorkspaceSnapshot(workspace);
      const fsChanges = diffWorkspaceSnapshots(beforeSnap, afterSnap);
      expect(
        fsChanges.some(
          (c) => c.path === "derivation-memo.tex" && c.status === "added",
        ),
      ).toBe(true);

      // 7. Verify SubagentService scratch isolation for sci-verifier on non-Git project
      const coordinator = new MultiAgentCoordinator(
        store,
        new SecretStore(dataDir),
        vault,
        new SkillsManager(store, dataDir),
        dataDir,
        () => {},
      );
      let capturedScratchPrompt = "";
      subagents = new SubagentService({
        store,
        dataDir,
        coordinator,
        emit: () => {},
        runs: {
          start: (childSessionId, promptText) => {
            capturedScratchPrompt = promptText;
            const childRun = store.createRun(
              childSessionId,
              "fixture",
              "fixture",
            );
            // Simulate scratch artifact output written by sci-verifier
            const match =
              /Isolated scratch directory \(no Git required\): ([^\r\n]+)/.exec(
                promptText,
              );
            if (match?.[1]) {
              void fs.writeFile(
                path.join(match[1].trim(), "verifier-report.md"),
                "# Findings\nNo discrepancies found.\n",
              );
            }
            store.addMessage(
              childSessionId,
              "assistant",
              "Independent Kallen verification confirmed.",
            );
            store.updateRun(childRun.id, "succeeded");
            return { runId: childRun.id };
          },
          abort: async () => {},
        },
      });
      const subRes = await subagents.spawn(
        { sessionId: session.id, permissionMode: "auto" },
        {
          description: "Independent sci-verifier cross-check",
          prompt: `Cross-check run ${compRes.structuredContent.run_id}`,
          subagent_type: "sci-verifier",
        },
      );
      expect("scratchPath" in subRes && subRes.scratchPath).toBeTruthy();
      expect(capturedScratchPrompt).toContain("Isolated scratch directory");
      if ("changedFiles" in subRes) {
        expect(subRes.status).toBe("succeeded");
        expect(subRes.changedFiles).toContain("verifier-report.md");
      }

      // 8. Verify AI review proposal -> human sign-off flow
      const prop = (await fullProvider.callTool("sci_review_propose", {
        block_id: anchorBlockId,
        kind: "derivation",
        proposed_status: "supported_under_assumptions",
        scope: "Kallen factorization confirmed by SymPy equivalence",
        evidence: `run_id=${compRes.structuredContent.run_id}`,
        assumptions: ["Real kinematic invariants x, y, z"],
        limitations: "Local polynomial identity only",
      })) as ToolReply<{ status: string }>;
      expect(prop.structuredContent.status).toBe("queued_for_human_signoff");

      await sci.call("review_add", {
        project_root: workspace,
        review: {
          block_id: anchorBlockId,
          kind: "derivation",
          status: "supported_under_assumptions",
          reviewer: "Dr. Researcher",
          reviewer_type: "human",
          scope: "Verified algebraic factorization identity",
          evidence: `Checked run ${compRes.structuredContent.run_id}`,
          assumptions: ["Real kinematic invariants x, y, z"],
          limitations: "Local polynomial identity only",
        },
      });
      const shown = (await fullProvider.callTool("sci_show", {
        block_id: anchorBlockId,
      })) as ToolReply<{ derivation_status: string }>;
      expect(shown.structuredContent.derivation_status).toBe(
        "supported_under_assumptions",
      );

      // 9. Verify @-mentions scientific namespaces and /ingest, /radar slash commands
      const rankedBlocks = rankMentions(
        ["notes.tex", "data.csv"],
        [
          `doc:vortex_case_notes`,
          `block:${anchorBlockId}`,
          `run:${compRes.structuredContent.run_id}`,
        ],
        "block:",
      );
      expect(rankedBlocks).toEqual([`block:${anchorBlockId}`]);
      expect(filterSlashCommands("ingest").map((c) => c.name)).toContain(
        "ingest",
      );
      expect(filterSlashCommands("radar").map((c) => c.name)).toContain(
        "radar",
      );
    } finally {
      await sci.stop();
      vault.close();
      store.close();
    }
  }, 60_000);
});
