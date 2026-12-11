import crypto from "node:crypto";
import type { SciReviewProposal } from "../../shared/sci-contracts.js";
import type {
  SciReportCandidateMethodCard,
  SciReportConvention,
  SciReportEquation,
  SciReportFigure,
  SciReportIndependentCheck,
  SciReportStep,
  SciReportTable,
  SciSolveReport,
} from "../../shared/sci-report-contracts.js";
import type { ApprovalRequest } from "../agent-engine.js";
import {
  assertComputeBudget,
  recordComputeUsage,
  sessionGoalId,
} from "../goal-budget.js";
import type { McpAgentTool, McpAgentToolProvider } from "../mcp-tool-source.js";
import type { RuntimeStore } from "../store.js";
import {
  isSciMutateTool,
  type SciToolTier,
  sciToolsForTier,
} from "./sci-policy.js";
import {
  createGroundedSolveReport,
  hydrateReportRuns,
  normalizeSciPlotSpec,
  readSciReport,
  saveSciReport,
  upsertSciReportStep,
} from "./sci-report-store.js";
import type { SciRuntimeManager } from "./sci-runtime.js";

export interface SciToolContext {
  projectId: string;
  projectRoot: string;
  globalKbRoot?: string;
  sessionId: string;
  runId: string;
  tier: SciToolTier;
  activeReportId?: string;
  onReportActive?: (reportId: string) => void;
  externalLiteratureRoots?: string[];
  defaultEmbeddingProfile?: string;
  store?: RuntimeStore;
  approve?: (request: ApprovalRequest) => Promise<boolean>;
  onEvent?: (type: string, payload: Record<string, unknown>) => void;
}

const ALL_SCI_TOOL_SPECS: readonly McpAgentTool[] = [
  {
    name: "sci_project_status",
    description:
      "Inspect TSUNAMI Sci kernel health, Python/SciPy/SymPy/LanceDB versions, registered documents, and embedding profiles for this project.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "sci_route",
    description:
      "Dynamic Three-Channel Literature Router: Channel A (direct source blocks), Channel M (review/textbook validity regime & metric/unit conventions), Channel B (cross-domain 4-tuple MethodCards ranked by contrastive novelty + technique MMR). Never cite MethodCards or radar entries as proof; follow anchor_block_ids with sci_show.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Concrete research/calculation query (Channel A & M)",
        },
        abstract_query: {
          type: "string",
          description:
            "De-jargonized mathematical structure/obstacle query (Channel B)",
        },
        context_domain: {
          type: "string",
          description:
            "Current physical/application domain to contrast in Channel B",
        },
        lambda_inspire: {
          type: "number",
          description: "Surface penalty weight (0..1.5, default 0.35)",
        },
        mmr_diversity: {
          type: "number",
          description: "Technique diversity weight (0..1, default 0.45)",
        },
        slots: {
          type: "array",
          items: { type: "integer" },
          description: "[slotA, slotM, slotB] quotas, default [3,2,3]",
        },
        profile_id: {
          type: "string",
          description: "Optional local embedding profile ID",
        },
        include_radar: {
          type: "boolean",
          description: "Include L0 read-only radar candidates",
        },
        exclude_same_context: { type: "boolean" },
        scope: {
          type: "string",
          enum: ["federated", "global", "project"],
          description:
            "Knowledge base scope (default federated: Global + Project)",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "sci_search",
    description:
      "Search federated Global + Project literature blocks via lexical, BM25 FTS, semantic, or hybrid RRF search.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
        mode: {
          type: "string",
          enum: ["lexical", "fts", "semantic", "hybrid"],
        },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        document_id: { type: "string" },
        profile_id: { type: "string" },
        lex_weight: { type: "number" },
        scope: {
          type: "string",
          enum: ["federated", "global", "project"],
        },
      },
      required: ["query"],
    },
  },
  {
    name: "sci_show",
    description:
      "Retrieve verbatim source block text, immutable snapshot path, PDF page or TeX/Markdown lines, origin_kind, and independent transcription/derivation review events for a block_id across Global and Project knowledge bases.",
    parameters: {
      type: "object",
      properties: {
        block_id: { type: "string" },
        kb_scope: { type: "string", enum: ["global", "project"] },
      },
      required: ["block_id"],
    },
  },
  {
    name: "sci_sections",
    description:
      "List extracted parent-child sections, PDF parse quality diagnostics, and extracted document conventions (natural units, metric signature, coordinates, parameters).",
    parameters: {
      type: "object",
      properties: {
        document_id: { type: "string" },
      },
    },
  },
  {
    name: "sci_cards",
    description:
      "List registered objective 4-tuple MethodCards (discovery indices only, not citation proof).",
    parameters: {
      type: "object",
      properties: {
        document_id: { type: "string" },
      },
    },
  },
  {
    name: "sci_radar_list",
    description:
      "List L0 read-only discovery radar entries (non-citable until ingested).",
    parameters: {
      type: "object",
      properties: {
        batch_id: { type: "string" },
      },
    },
  },
  {
    name: "sci_runs_list",
    description:
      "List recent archived scientific calculation, plot, and script runs in runs/.",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
    },
  },
  {
    name: "sci_run_read",
    description:
      "Inspect a complete archived run record (task, result, warnings, evidence blocks, software versions) by run_id.",
    parameters: {
      type: "object",
      properties: {
        run_id: { type: "string" },
      },
      required: ["run_id"],
    },
  },
  {
    name: "sci_job_status",
    description:
      "Poll, list, or cancel asynchronous long-running scientific compute/script jobs submitted with async=true.",
    parameters: {
      type: "object",
      properties: {
        job_id: {
          type: "string",
          description:
            "Specific async job ID to inspect (omit to list all jobs for project)",
        },
        cancel: {
          type: "boolean",
          description: "Set true to cancel the specified running/queued job_id",
        },
      },
    },
  },
  {
    name: "sci_compute",
    description:
      "Execute a validated, AST-safe scientific computation in an isolated worker and save full provenance to runs/. Supports operations: simplify, differentiate, integrate (1..4D, infinite bounds, Jacobi-Anger), numeric_integral (1..3D, complex, Bessel-zero subdivision), qmc_integrate (1..16D Sobol/Halton quasi-Monte Carlo with seed & error bars), integral_transform, series_sum, matrix_algebra (Pauli/Dirac), dirac_trace (4D covariant + matrix cross-checked), two_body_cross_section, solve_equation (symbolic/numeric), series_expand, ode_solve (symbolic/numeric IVP with convergence check & plot_spec), dimensional_check (SI/natural), param_sweep. Always pass verified source_blocks when deriving from literature.",
    parameters: {
      type: "object",
      properties: {
        task: {
          type: "object",
          description:
            "Validated task JSON object containing 'operation' and operation fields.",
        },
        timeout: {
          type: "number",
          description: "Timeout in seconds (default 45)",
        },
        async: {
          type: "boolean",
          description:
            "Submit as an asynchronous background job and return job_id immediately (poll via sci_job_status).",
        },
      },
      required: ["task"],
    },
  },
  {
    name: "sci_plot",
    description:
      "First-class scientific plotting & 1D/2D parameter sweep tool. Evaluates safe AST expression(s) over linear or log grids, outputs an interactive ECharts SciPlotSpec AND renders publication-grade PNG/SVG figures into runs/plots/ with an inline visual preview.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        subtitle: { type: "string" },
        symbols: { type: "object" },
        parameters: { type: "object" },
        domain: { type: "string", enum: ["real", "complex"] },
        variable: {
          type: "string",
          description: "Primary sweep variable symbol",
        },
        range: {
          type: "array",
          items: { type: "number" },
          description: "[min, max]",
        },
        n_points: { type: "integer" },
        x_scale: { type: "string", enum: ["linear", "log"] },
        y_scale: { type: "string", enum: ["linear", "log"] },
        x_label: { type: "string" },
        x_unit: { type: "string" },
        y_label: { type: "string" },
        y_unit: { type: "string" },
        expression: { type: "string", description: "Single expression string" },
        expressions: {
          type: "array",
          items: { type: "object" },
          description:
            "Multiple curves [{name, expression, color?, lineStyle?}]",
        },
        y_variable: {
          type: "string",
          description: "Optional second variable for 2D heatmap",
        },
        y_range: { type: "array", items: { type: "number" } },
        nx: { type: "integer" },
        ny: { type: "integer" },
        source_blocks: { type: "array", items: { type: "string" } },
        render_image: {
          type: "boolean",
          description: "Render PNG/SVG publication figure (default true)",
        },
      },
      required: ["symbols", "variable", "range"],
    },
  },
  {
    name: "sci_run_script",
    description:
      "Run a controlled numerical/scientific Python experiment (NumPy, SciPy, SymPy, Matplotlib) in an isolated headless subprocess for PDE/FEM/Monte Carlo simulations, CSV data analysis, or custom publication figures. Helpers emit_plot_spec(spec) and save_figure(fig, name) are pre-imported to capture interactive ECharts specs and PNG/SVG figures into runs/artifacts/.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        code: { type: "string", description: "Python script source code" },
        source_blocks: { type: "array", items: { type: "string" } },
        timeout: {
          type: "number",
          description: "Wall-clock timeout seconds (max 600, default 60)",
        },
        async: {
          type: "boolean",
          description:
            "Submit as an asynchronous background job and return job_id immediately (poll via sci_job_status).",
        },
      },
      required: ["code"],
    },
  },
  {
    name: "sci_ingest",
    description:
      "Ingest a source file or directory into an immutable L1 snapshot, automatically extract 4-tuple MethodCards, and update the LanceDB dual-track index (defaults to Global KB when available).",
    parameters: {
      type: "object",
      properties: {
        source: {
          type: "string",
          description:
            "File or directory path (project-relative or absolute when ingesting to global KB)",
        },
        document_id: { type: "string" },
        title: { type: "string" },
        work_id: { type: "string" },
        version_label: { type: "string" },
        origin_kind: {
          type: "string",
          enum: ["literature", "user_derivation", "ai_draft"],
        },
        doc_role: {
          type: "string",
          enum: ["auto", "paper", "review", "textbook", "derivation_note"],
        },
        scope: {
          type: "string",
          enum: ["global", "project"],
          description: "Target knowledge base (default 'global')",
        },
        defer_index: { type: "boolean" },
      },
      required: ["source"],
    },
  },
  {
    name: "sci_radar_scan",
    description:
      "Perform zero-copy read-only L0 discovery radar envelope scan over an uncurated directory of papers.",
    parameters: {
      type: "object",
      properties: {
        source: { type: "string" },
        batch_id: { type: "string" },
      },
      required: ["source"],
    },
  },
  {
    name: "sci_card_extract",
    description:
      "Extract section-level heuristic 4-tuple MethodCards for ingested documents.",
    parameters: {
      type: "object",
      properties: {
        document_id: { type: "string" },
      },
    },
  },
  {
    name: "sci_card_add",
    description:
      "Register an objective 4-tuple MethodCard (origin_kind='ai_draft', no subjective tier fields) into the Global Knowledge Base (or current project) so solved techniques compound across future problems.",
    parameters: {
      type: "object",
      properties: {
        card: { type: "object" },
        scope: {
          type: "string",
          enum: ["global", "project"],
          description: "Target knowledge base (default 'global')",
        },
      },
      required: ["card"],
    },
  },
  {
    name: "sci_review_propose",
    description:
      "Submit an AI review suggestion for a source block's transcription or derivation status. Queues the proposal for human sign-off in the Reviews panel; AI never directly promotes human-verified statuses.",
    parameters: {
      type: "object",
      properties: {
        block_id: { type: "string" },
        kind: { type: "string", enum: ["transcription", "derivation"] },
        proposed_status: {
          type: "string",
          enum: [
            "checked",
            "disputed",
            "partially_checked",
            "supported_under_assumptions",
          ],
        },
        scope: { type: "string" },
        evidence: { type: "string" },
        assumptions: { type: "array", items: { type: "string" } },
        limitations: { type: "string" },
      },
      required: ["block_id", "kind", "proposed_status", "scope", "evidence"],
    },
  },
  {
    name: "sci_report_init",
    description:
      "Initialize or update the structured problem-solving report header, goal statement, known conditions, explicit unit/metric conventions, and applicability scope (aligned with MATHSKILL research-goal.md).",
    parameters: {
      type: "object",
      properties: {
        report_id: {
          type: "string",
          description:
            "Optional existing report_id (defaults to the active Solve Mode Phase 0 report if omitted).",
        },
        title: { type: "string" },
        mode: { type: "string", enum: ["solve", "review"] },
        question: { type: "string" },
        target_expression: {
          type: "string",
          description: "Target LaTeX formula or quantity to derive/solve.",
        },
        known_conditions: { type: "array", items: { type: "string" } },
        conventions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              value: { type: "string" },
              source_block_id: { type: "string" },
            },
            required: ["name", "value"],
          },
        },
        assumptions_and_scope: { type: "array", items: { type: "string" } },
      },
      required: ["title"],
    },
  },
  {
    name: "sci_report_upsert_step",
    description:
      "Add or update a structured derivation/computation step (step-001, step-002, ...) in the live Solve Report panel. Passing run_ids automatically hydrates reproducible Python code, interactive plot_specs, and publication PNG/SVG figures from runs/<run_id>.json.",
    parameters: {
      type: "object",
      properties: {
        report_id: { type: "string" },
        step_id: {
          type: "string",
          description: "Unique step identifier such as step-001, step-002.",
        },
        title: { type: "string" },
        origin_kind: {
          type: "string",
          enum: ["literature", "user_derivation", "ai_draft"],
        },
        derivation_status: {
          type: "string",
          enum: [
            "not_assessed",
            "partially_checked",
            "supported_under_assumptions",
            "disputed",
          ],
        },
        input_premise: { type: "string" },
        method_choice_reason: {
          type: "string",
          description:
            "Why this mathematical transformation or numerical method was selected over alternatives.",
        },
        derivation_markdown: {
          type: "string",
          description: "Step narrative (supports $...$ and $$...$$ LaTeX).",
        },
        equations: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              latex: { type: "string" },
              note: { type: "string" },
              source_block_id: { type: "string" },
            },
            required: ["latex"],
          },
        },
        new_assumptions: { type: "string" },
        checks_performed: { type: "string" },
        source_block_ids: { type: "array", items: { type: "string" } },
        run_ids: {
          type: "array",
          items: { type: "string" },
          description:
            "sci_compute / sci_plot / sci_run_script run_ids to attach and auto-hydrate.",
        },
        tables: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              headers: { type: "array", items: { type: "string" } },
              rows: {
                type: "array",
                items: { type: "array", items: { type: "string" } },
              },
            },
            required: ["title", "headers", "rows"],
          },
        },
        figures: {
          type: "array",
          items: {
            type: "object",
            properties: {
              figure_id: { type: "string" },
              title: { type: "string" },
              caption: { type: "string" },
              static_image_path: { type: "string" },
              plot_spec: { type: "object" },
            },
            required: ["title"],
          },
        },
        review_diff: {
          type: "object",
          description:
            "Optional side-by-side equation diff used only when auditing/reviewing an existing draft.",
          properties: {
            label: { type: "string" },
            original_latex: { type: "string" },
            corrected_latex: { type: "string" },
            note: { type: "string" },
            source_block_id: { type: "string" },
          },
          required: ["original_latex", "corrected_latex", "note"],
        },
      },
      required: ["step_id", "title", "method_choice_reason"],
    },
  },
  {
    name: "sci_report_finalize",
    description:
      "Finalize the structured Solve Report with executive final answer, independent cross-checks, failed routes/negative results, open questions/validity limits, and an optional reusable 4-tuple candidate MethodCard.",
    parameters: {
      type: "object",
      properties: {
        report_id: { type: "string" },
        final_answer_bullets: { type: "array", items: { type: "string" } },
        final_formula_latex: { type: "string" },
        independent_checks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: { type: "string" },
              status: {
                type: "string",
                enum: ["pass", "warning", "fail", "not_run"],
              },
              detail: { type: "string" },
              run_id: { type: "string" },
            },
            required: ["kind", "status", "detail"],
          },
        },
        failed_routes: { type: "array", items: { type: "string" } },
        open_questions: { type: "array", items: { type: "string" } },
        candidate_method_card: {
          type: "object",
          properties: {
            mathematical_form: { type: "string" },
            core_obstacle: { type: "string" },
            transformation_effect: { type: "string" },
            validity_regime: { type: "string" },
            context_domains: { type: "array", items: { type: "string" } },
            math_branches: { type: "array", items: { type: "string" } },
            techniques: { type: "array", items: { type: "string" } },
            anchor_block_ids: { type: "array", items: { type: "string" } },
          },
          required: [
            "mathematical_form",
            "core_obstacle",
            "transformation_effect",
            "validity_regime",
          ],
        },
      },
      required: ["final_answer_bullets"],
    },
  },
];

export function createSciToolProvider(
  sciRuntime: SciRuntimeManager,
  ctx: SciToolContext,
): McpAgentToolProvider {
  const allowedSet = new Set<string>(sciToolsForTier(ctx.tier));
  const declared = ALL_SCI_TOOL_SPECS.filter((spec) =>
    allowedSet.has(spec.name),
  );

  const ensureInitialized = async (signal?: AbortSignal) => {
    await sciRuntime.call(
      "init",
      { project_root: ctx.projectRoot },
      { timeoutMs: 20_000, signal },
    );
  };

  return {
    async listTools() {
      return declared;
    },
    async callTool(name, args, signal) {
      if (!allowedSet.has(name)) {
        throw new Error(
          `Scientific tool '${name}' is not enabled in tier '${ctx.tier}'`,
        );
      }

      // High-risk script execution or mutation tools pass through Host approval callback when wired
      if (isSciMutateTool(name) && ctx.approve) {
        const risk =
          name === "sci_run_script"
            ? "Executes a Python numerical/plotting script in the project directory (isolated subprocess, no OS sandbox)."
            : name === "sci_ingest"
              ? "Copies source files into an immutable project snapshot and updates the LanceDB index."
              : name === "sci_radar_scan"
                ? "Scans files in read-only mode to update L0 discovery radar."
                : "Updates derived MethodCards in the project catalog.";
        const ok = await ctx.approve({ tool: name, args, risk });
        if (!ok) {
          return textReply({
            status: "denied",
            message: `User denied ${name}`,
          });
        }
      }

      const rootParams = { project_root: ctx.projectRoot, auto_init: true };
      const kbParams = {
        project_root: ctx.projectRoot,
        ...(ctx.globalKbRoot ? { global_kb_root: ctx.globalKbRoot } : {}),
        auto_init: true,
      };

      if (name === "sci_project_status") {
        const [doctor, docs, profiles, kbStats] = await Promise.all([
          sciRuntime.doctor(ctx.projectRoot, ctx.globalKbRoot),
          sciRuntime
            .call<{ documents: unknown[] }>("documents", kbParams, { signal })
            .catch(() => ({ documents: [] })),
          sciRuntime
            .call<{ profiles: unknown[] }>("profiles", kbParams, { signal })
            .catch(() => ({ profiles: [] })),
          sciRuntime
            .call<Record<string, unknown>>("kb_stats", kbParams, { signal })
            .catch(() => undefined),
        ]);
        return textReply({
          doctor,
          kb_stats: kbStats,
          document_count: docs.documents.length,
          documents: docs.documents,
          profiles: profiles.profiles,
        });
      }

      if (name === "sci_route") {
        const res = await sciRuntime.call(
          "route",
          {
            ...kbParams,
            ...args,
            profile_id: args.profile_id ?? ctx.defaultEmbeddingProfile,
          },
          { timeoutMs: 45_000, signal },
        );
        return textReply(res);
      }

      if (name === "sci_search") {
        const res = await sciRuntime.call(
          "search",
          {
            ...kbParams,
            ...args,
            profile_id: args.profile_id ?? ctx.defaultEmbeddingProfile,
          },
          { timeoutMs: 45_000, signal },
        );
        return textReply(res);
      }

      if (name === "sci_show") {
        const res = await sciRuntime.call(
          "show",
          {
            ...kbParams,
            block_id: args.block_id,
            ...(typeof args.kb_scope === "string"
              ? { kb_scope: args.kb_scope }
              : {}),
          },
          { signal },
        );
        return textReply(res);
      }

      if (name === "sci_sections") {
        const res = await sciRuntime.call(
          "sections",
          { ...kbParams, document_id: args.document_id },
          { signal },
        );
        return textReply(res);
      }

      if (name === "sci_cards") {
        const res = await sciRuntime.call(
          "cards",
          { ...kbParams, document_id: args.document_id },
          { signal },
        );
        return textReply(res);
      }

      if (name === "sci_radar_list") {
        const res = await sciRuntime.call(
          "radar_list",
          { ...kbParams, batch_id: args.batch_id },
          { signal },
        );
        return textReply(res);
      }

      if (name === "sci_runs_list") {
        const res = await sciRuntime.call(
          "runs_list",
          { ...rootParams, limit: args.limit ?? 30 },
          { signal },
        );
        return textReply(res);
      }

      if (name === "sci_run_read") {
        const res = await sciRuntime.call(
          "run_read",
          { ...rootParams, run_id: args.run_id },
          { signal },
        );
        return textReply(res);
      }

      if (name === "sci_job_status") {
        const jobId =
          typeof args.job_id === "string" && args.job_id.trim()
            ? args.job_id.trim()
            : undefined;
        if (args.cancel === true && jobId) {
          const res = await sciRuntime.call(
            "job_cancel",
            { ...rootParams, job_id: jobId },
            { signal },
          );
          return textReply(res);
        }
        const res = await sciRuntime.call(
          "job_status",
          { ...rootParams, ...(jobId ? { job_id: jobId } : {}) },
          { signal },
        );
        return textReply(res);
      }

      const activeGoalId = ctx.store
        ? sessionGoalId(ctx.store, ctx.sessionId)
        : undefined;

      if (name === "sci_compute") {
        await ensureInitialized(signal);
        if (ctx.store && activeGoalId) {
          assertComputeBudget(ctx.store, activeGoalId);
        }
        const timeoutSec =
          typeof args.timeout === "number" && args.timeout > 0
            ? Math.min(args.timeout, 300)
            : 45;
        if (args.async === true) {
          const job = await sciRuntime.call<Record<string, unknown>>(
            "job_submit",
            {
              ...rootParams,
              kind: "compute",
              task: args.task,
              timeout: timeoutSec,
            },
            { signal },
          );
          if (ctx.store && activeGoalId) {
            recordComputeUsage(ctx.store, activeGoalId, ctx.runId, 0);
          }
          return textReply(job);
        }
        const t0 = Date.now();
        const res = await sciRuntime.call<Record<string, unknown>>(
          "compute",
          {
            ...rootParams,
            task: args.task,
            timeout: timeoutSec,
          },
          { timeoutMs: (timeoutSec + 15) * 1000, signal },
        );
        if (ctx.store && activeGoalId) {
          recordComputeUsage(
            ctx.store,
            activeGoalId,
            ctx.runId,
            Date.now() - t0,
          );
        }
        ctx.onEvent?.("sci.compute.completed", {
          runId: res.run_id,
          operation: (args.task as Record<string, unknown> | undefined)
            ?.operation,
          status: res.status,
          scientificStatus: res.scientific_status,
        });
        return mediaAwareReply(res);
      }

      if (name === "sci_plot") {
        await ensureInitialized(signal);
        if (ctx.store && activeGoalId) {
          assertComputeBudget(ctx.store, activeGoalId);
        }
        const task = {
          ...args,
          operation: "param_sweep",
          render_image: args.render_image !== false,
        };
        const t0 = Date.now();
        const res = await sciRuntime.call<Record<string, unknown>>(
          "plot",
          { ...rootParams, task, timeout: 60 },
          { timeoutMs: 75_000, signal },
        );
        if (ctx.store && activeGoalId) {
          recordComputeUsage(
            ctx.store,
            activeGoalId,
            ctx.runId,
            Date.now() - t0,
          );
        }
        ctx.onEvent?.("sci.plot.completed", {
          runId: res.run_id,
          status: res.status,
          imageArtifacts: res.image_artifacts,
        });
        return mediaAwareReply(res);
      }

      if (name === "sci_run_script") {
        await ensureInitialized(signal);
        if (ctx.store && activeGoalId) {
          assertComputeBudget(ctx.store, activeGoalId);
        }
        const timeoutSec =
          typeof args.timeout === "number" && args.timeout > 0
            ? Math.min(args.timeout, 600)
            : 60;
        if (args.async === true) {
          const job = await sciRuntime.call<Record<string, unknown>>(
            "job_submit",
            {
              ...rootParams,
              kind: "run_script",
              title: args.title,
              code: args.code,
              source_blocks: args.source_blocks,
              timeout: timeoutSec,
            },
            { signal },
          );
          if (ctx.store && activeGoalId) {
            recordComputeUsage(ctx.store, activeGoalId, ctx.runId, 0);
          }
          return textReply(job);
        }
        const t0 = Date.now();
        const res = await sciRuntime.call<Record<string, unknown>>(
          "run_script",
          {
            ...rootParams,
            title: args.title,
            code: args.code,
            source_blocks: args.source_blocks,
            timeout: timeoutSec,
          },
          { timeoutMs: (timeoutSec + 20) * 1000, signal },
        );
        if (ctx.store && activeGoalId) {
          recordComputeUsage(
            ctx.store,
            activeGoalId,
            ctx.runId,
            Date.now() - t0,
          );
        }
        ctx.onEvent?.("sci.script.completed", {
          runId: res.run_id,
          status: res.status,
          imageArtifacts: res.image_artifacts,
        });
        return mediaAwareReply(res);
      }

      if (name === "sci_ingest") {
        const targetScope =
          args.scope === "project"
            ? "project"
            : ctx.globalKbRoot
              ? "global"
              : "project";
        if (targetScope === "project") await ensureInitialized(signal);
        const res = await sciRuntime.call<Record<string, unknown>>(
          "ingest",
          {
            ...kbParams,
            ...args,
            scope: targetScope,
            allow_external_source: targetScope === "global",
            auto_extract_cards: true,
          },
          { timeoutMs: 180_000, signal },
        );
        ctx.onEvent?.("sci.ingest.completed", {
          documentId: res.document_id ?? args.document_id,
          kbScope: targetScope,
          cardsCreated: res.cards_created,
        });
        return textReply(res);
      }

      if (name === "sci_radar_scan") {
        const res = await sciRuntime.call(
          "radar_scan",
          {
            ...kbParams,
            source: args.source,
            batch_id: args.batch_id ?? "default",
            allowed_external_roots: ctx.externalLiteratureRoots,
            scope: ctx.globalKbRoot ? "global" : "project",
          },
          { timeoutMs: 180_000, signal },
        );
        ctx.onEvent?.("sci.radar.completed", {
          batchId: args.batch_id ?? "default",
        });
        return textReply(res);
      }

      if (name === "sci_card_extract") {
        const res = await sciRuntime.call(
          "card_extract",
          { ...kbParams, document_id: args.document_id },
          { timeoutMs: 120_000, signal },
        );
        return textReply(res);
      }

      if (name === "sci_card_add") {
        const targetScope =
          args.scope === "project"
            ? "project"
            : ctx.globalKbRoot
              ? "global"
              : "project";
        const res = await sciRuntime.call(
          "card_add",
          {
            ...kbParams,
            card: args.card,
            scope: targetScope,
            allow_distilled: true,
          },
          { signal },
        );
        ctx.onEvent?.("sci.ingest.completed", {
          kbScope: targetScope,
          cardAdded: true,
        });
        return textReply(res);
      }

      if (name === "sci_review_propose") {
        // Verify block exists first so proposals always anchor to real immutable blocks
        await sciRuntime.call(
          "show",
          { ...kbParams, block_id: args.block_id },
          { signal },
        );
        const proposal: SciReviewProposal = {
          id: "revp_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16),
          projectId: ctx.projectId,
          blockId: String(args.block_id),
          kind: args.kind === "transcription" ? "transcription" : "derivation",
          proposedStatus: String(args.proposed_status),
          proposer: `agent:${ctx.runId}`,
          scope: String(args.scope),
          evidence: String(args.evidence),
          ...(Array.isArray(args.assumptions)
            ? { assumptions: args.assumptions.map(String) }
            : {}),
          ...(typeof args.limitations === "string"
            ? { limitations: args.limitations }
            : {}),
          status: "pending",
          createdAt: new Date().toISOString(),
        };
        ctx.store?.saveDocument("sci-review-proposals", proposal.id, proposal);
        ctx.onEvent?.("sci.review.proposed", {
          proposalId: proposal.id,
          blockId: proposal.blockId,
          kind: proposal.kind,
          proposedStatus: proposal.proposedStatus,
        });
        return textReply({
          status: "queued_for_human_signoff",
          proposal,
          note: "AI suggestions cannot promote human verification status directly; queued for human sign-off in the Reviews panel.",
        });
      }

      if (name === "sci_report_init") {
        let reportId =
          typeof args.report_id === "string" && args.report_id.trim()
            ? args.report_id.trim()
            : ctx.activeReportId;
        let report: SciSolveReport | undefined = reportId
          ? readSciReport(ctx.projectRoot, reportId, { hydrate: false })
          : undefined;
        if (!report) {
          report = createGroundedSolveReport({
            projectRoot: ctx.projectRoot,
            projectId: ctx.projectId,
            sessionId: ctx.sessionId,
            runId: ctx.runId,
            prompt:
              typeof args.question === "string" && args.question.trim()
                ? args.question
                : String(args.title ?? "Scientific Problem Solution"),
          });
          reportId = report.reportId;
        }
        ctx.activeReportId = report.reportId;
        ctx.onReportActive?.(report.reportId);

        const incomingConvs: SciReportConvention[] = Array.isArray(
          args.conventions,
        )
          ? (args.conventions as Array<Record<string, unknown>>)
              .filter(
                (c) =>
                  typeof c?.name === "string" && typeof c?.value === "string",
              )
              .map((c) => ({
                name: String(c.name).trim(),
                value: String(c.value).trim(),
                ...(typeof c.source_block_id === "string"
                  ? { sourceBlockId: c.source_block_id }
                  : {}),
              }))
          : [];
        const mergedConvs = [...report.goal.conventions];
        for (const c of incomingConvs) {
          const idx = mergedConvs.findIndex(
            (m) => m.name.toLowerCase() === c.name.toLowerCase(),
          );
          if (idx >= 0) mergedConvs[idx] = c;
          else mergedConvs.push(c);
        }

        const updated = saveSciReport(ctx.projectRoot, {
          ...report,
          title:
            typeof args.title === "string" && args.title.trim()
              ? args.title.trim()
              : report.title,
          mode: args.mode === "review" ? "review" : report.mode,
          status: report.status === "completed" ? "completed" : "deriving",
          goal: {
            question:
              typeof args.question === "string" && args.question.trim()
                ? args.question.trim()
                : report.goal.question,
            targetExpression:
              typeof args.target_expression === "string" &&
              args.target_expression.trim()
                ? args.target_expression.trim()
                : report.goal.targetExpression,
            knownConditions: Array.isArray(args.known_conditions)
              ? args.known_conditions.map(String).filter(Boolean)
              : report.goal.knownConditions,
            conventions: mergedConvs,
            assumptionsAndScope: Array.isArray(args.assumptions_and_scope)
              ? args.assumptions_and_scope.map(String).filter(Boolean)
              : report.goal.assumptionsAndScope,
          },
        });
        ctx.onEvent?.("sci.report.updated", {
          reportId: updated.reportId,
          status: updated.status,
          title: updated.title,
          stepCount: updated.steps.length,
        });
        return textReply({
          ok: true,
          report_id: updated.reportId,
          title: updated.title,
          status: updated.status,
          conventions_count: updated.goal.conventions.length,
        });
      }

      if (name === "sci_report_upsert_step") {
        let reportId =
          typeof args.report_id === "string" && args.report_id.trim()
            ? args.report_id.trim()
            : ctx.activeReportId;
        if (
          !reportId ||
          !readSciReport(ctx.projectRoot, reportId, { hydrate: false })
        ) {
          const created = createGroundedSolveReport({
            projectRoot: ctx.projectRoot,
            projectId: ctx.projectId,
            sessionId: ctx.sessionId,
            runId: ctx.runId,
            prompt: String(args.title ?? "Scientific Problem Solution"),
          });
          reportId = created.reportId;
          ctx.activeReportId = reportId;
          ctx.onReportActive?.(reportId);
        }

        const equations: SciReportEquation[] = Array.isArray(args.equations)
          ? (args.equations as Array<Record<string, unknown>>)
              .filter((e) => typeof e?.latex === "string" && e.latex.trim())
              .map((e) => ({
                latex: String(e.latex).trim(),
                ...(typeof e.label === "string" ? { label: e.label } : {}),
                ...(typeof e.note === "string" ? { note: e.note } : {}),
                ...(typeof e.source_block_id === "string"
                  ? { sourceBlockId: e.source_block_id }
                  : {}),
              }))
          : [];

        const tables: SciReportTable[] = Array.isArray(args.tables)
          ? (args.tables as Array<Record<string, unknown>>)
              .filter(
                (t) =>
                  typeof t?.title === "string" &&
                  Array.isArray(t?.headers) &&
                  Array.isArray(t?.rows),
              )
              .map((t) => ({
                title: String(t.title),
                headers: (t.headers as unknown[]).map(String),
                rows: (t.rows as unknown[][]).map((r) =>
                  Array.isArray(r) ? r.map(String) : [String(r)],
                ),
              }))
          : [];

        const figures: SciReportFigure[] = Array.isArray(args.figures)
          ? (args.figures as Array<Record<string, unknown>>)
              .filter((f) => typeof f?.title === "string")
              .map((f, idx) => ({
                figureId:
                  typeof f.figure_id === "string" && f.figure_id.trim()
                    ? f.figure_id.trim()
                    : `${String(args.step_id ?? "step")}-fig-${idx + 1}`,
                title: String(f.title),
                ...(typeof f.caption === "string"
                  ? { caption: f.caption }
                  : {}),
                ...(typeof f.static_image_path === "string"
                  ? { staticImagePath: f.static_image_path }
                  : {}),
                ...(f.plot_spec
                  ? {
                      plotSpec: normalizeSciPlotSpec(
                        f.plot_spec,
                        String(f.title),
                      ),
                    }
                  : {}),
              }))
          : [];

        const rawDiff =
          args.review_diff && typeof args.review_diff === "object"
            ? (args.review_diff as Record<string, unknown>)
            : undefined;

        const step: SciReportStep = {
          stepId: String(args.step_id ?? "step-001"),
          title: String(args.title ?? "Derivation Step"),
          originKind:
            args.origin_kind === "literature" ||
            args.origin_kind === "user_derivation"
              ? args.origin_kind
              : "ai_draft",
          derivationStatus:
            args.derivation_status === "not_assessed" ||
            args.derivation_status === "supported_under_assumptions" ||
            args.derivation_status === "disputed"
              ? args.derivation_status
              : "partially_checked",
          ...(typeof args.input_premise === "string"
            ? { inputPremise: args.input_premise }
            : {}),
          methodChoiceReason: String(args.method_choice_reason ?? ""),
          derivationMarkdown: String(args.derivation_markdown ?? ""),
          equations,
          ...(typeof args.new_assumptions === "string"
            ? { newAssumptions: args.new_assumptions }
            : {}),
          ...(typeof args.checks_performed === "string"
            ? { checksPerformed: args.checks_performed }
            : {}),
          sourceBlockIds: Array.isArray(args.source_block_ids)
            ? args.source_block_ids.map(String).filter(Boolean)
            : [],
          runIds: Array.isArray(args.run_ids)
            ? args.run_ids.map(String).filter(Boolean)
            : [],
          tables,
          figures,
          ...(rawDiff &&
          typeof rawDiff.original_latex === "string" &&
          typeof rawDiff.corrected_latex === "string"
            ? {
                reviewDiff: {
                  originalLatex: rawDiff.original_latex,
                  correctedLatex: rawDiff.corrected_latex,
                  note: String(rawDiff.note ?? ""),
                  ...(typeof rawDiff.label === "string"
                    ? { label: rawDiff.label }
                    : {}),
                  ...(typeof rawDiff.source_block_id === "string"
                    ? { sourceBlockId: rawDiff.source_block_id }
                    : {}),
                },
              }
            : {}),
        };

        const updated = upsertSciReportStep(ctx.projectRoot, reportId, step);
        ctx.onEvent?.("sci.report.updated", {
          reportId: updated.reportId,
          status: updated.status,
          title: updated.title,
          stepId: step.stepId,
          stepCount: updated.steps.length,
        });
        const storedStep = updated.steps.find((s) => s.stepId === step.stepId);
        return textReply({
          ok: true,
          report_id: updated.reportId,
          step_id: step.stepId,
          step_count: updated.steps.length,
          hydrated_runs: storedStep?.hydratedRuns?.length ?? 0,
          hydrated_figures: storedStep?.figures?.length ?? 0,
        });
      }

      if (name === "sci_report_finalize") {
        const reportId =
          typeof args.report_id === "string" && args.report_id.trim()
            ? args.report_id.trim()
            : ctx.activeReportId;
        if (!reportId) {
          throw new Error(
            "report_id is required (no active report found; call sci_report_init first)",
          );
        }
        const existing = readSciReport(ctx.projectRoot, reportId, {
          hydrate: false,
        });
        if (!existing) {
          throw new Error(`Solve report not found: ${reportId}`);
        }

        const independentChecks: SciReportIndependentCheck[] = Array.isArray(
          args.independent_checks,
        )
          ? (args.independent_checks as Array<Record<string, unknown>>)
              .filter(
                (c) =>
                  typeof c?.kind === "string" && typeof c?.detail === "string",
              )
              .map((c) => ({
                kind: String(c.kind),
                status:
                  c.status === "pass" ||
                  c.status === "warning" ||
                  c.status === "fail"
                    ? c.status
                    : "not_run",
                detail: String(c.detail),
                ...(typeof c.run_id === "string" ? { runId: c.run_id } : {}),
              }))
          : existing.summary.independentChecks;

        const rawMc =
          args.candidate_method_card &&
          typeof args.candidate_method_card === "object"
            ? (args.candidate_method_card as Record<string, unknown>)
            : undefined;
        const candidateMethodCard: SciReportCandidateMethodCard | undefined =
          rawMc &&
          typeof rawMc.mathematical_form === "string" &&
          typeof rawMc.core_obstacle === "string" &&
          typeof rawMc.transformation_effect === "string"
            ? {
                mathematicalForm: rawMc.mathematical_form,
                coreObstacle: rawMc.core_obstacle,
                transformationEffect: rawMc.transformation_effect,
                validityRegime: String(rawMc.validity_regime ?? ""),
                contextDomains: Array.isArray(rawMc.context_domains)
                  ? rawMc.context_domains.map(String)
                  : [],
                mathBranches: Array.isArray(rawMc.math_branches)
                  ? rawMc.math_branches.map(String)
                  : [],
                techniques: Array.isArray(rawMc.techniques)
                  ? rawMc.techniques.map(String)
                  : [],
                anchorBlockIds: Array.isArray(rawMc.anchor_block_ids)
                  ? rawMc.anchor_block_ids.map(String)
                  : [],
              }
            : existing.summary.candidateMethodCard;

        const hydrated = hydrateReportRuns(ctx.projectRoot, {
          ...existing,
          status: "completed",
          summary: {
            ...existing.summary,
            finalAnswerBullets: Array.isArray(args.final_answer_bullets)
              ? args.final_answer_bullets.map(String).filter(Boolean)
              : existing.summary.finalAnswerBullets,
            finalFormulaLatex:
              typeof args.final_formula_latex === "string" &&
              args.final_formula_latex.trim()
                ? args.final_formula_latex.trim()
                : existing.summary.finalFormulaLatex,
            independentChecks,
            failedRoutes: Array.isArray(args.failed_routes)
              ? args.failed_routes.map(String).filter(Boolean)
              : existing.summary.failedRoutes,
            openQuestions: Array.isArray(args.open_questions)
              ? args.open_questions.map(String).filter(Boolean)
              : existing.summary.openQuestions,
            candidateMethodCard,
          },
        });
        const saved = saveSciReport(ctx.projectRoot, hydrated);
        ctx.onEvent?.("sci.report.updated", {
          reportId: saved.reportId,
          status: saved.status,
          title: saved.title,
          stepCount: saved.steps.length,
        });
        return textReply({
          ok: true,
          report_id: saved.reportId,
          status: saved.status,
          step_count: saved.steps.length,
          figure_count: saved.steps.reduce(
            (n, s) => n + (s.figures?.length ?? 0),
            0,
          ),
          has_candidate_method_card: Boolean(saved.summary.candidateMethodCard),
        });
      }

      throw new Error(`Unknown scientific tool: ${name}`);
    },
  };
}

function textReply(payload: unknown) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function mediaAwareReply(payload: Record<string, unknown>) {
  const sanitized: Record<string, unknown> = { ...payload };
  const content: Array<Record<string, unknown>> = [];
  const previewB64 =
    typeof sanitized.preview_png_base64 === "string"
      ? sanitized.preview_png_base64
      : undefined;
  delete sanitized.preview_png_base64;

  const previews = Array.isArray(sanitized.image_previews)
    ? (sanitized.image_previews as Array<{
        mime_type?: string;
        base64?: string;
      }>)
    : [];
  delete sanitized.image_previews;

  content.push({ type: "text", text: JSON.stringify(sanitized, null, 2) });

  if (previewB64) {
    content.push({
      type: "image",
      data: previewB64,
      mimeType: "image/png",
    });
  }
  for (const img of previews.slice(0, 3)) {
    if (typeof img.base64 === "string" && img.base64.length > 0) {
      content.push({
        type: "image",
        data: img.base64,
        mimeType: img.mime_type || "image/png",
      });
    }
  }
  return {
    content,
    structuredContent: sanitized,
  };
}
