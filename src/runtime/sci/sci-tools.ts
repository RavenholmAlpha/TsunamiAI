import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  SciCardPage,
  SciDocumentPage,
  SciJobRecord,
  SciLibraryTaskKind,
  SciMethodCard,
  SciRadarPage,
  SciReviewProposal,
} from "../../shared/sci-contracts.js";
import { bareFormula } from "../../shared/sci-inline-math.js";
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
import {
  assertComputeBudget,
  recordComputeUsage,
  sessionGoalId,
} from "../goal-budget.js";
import type { McpAgentTool, McpAgentToolProvider } from "../mcp-tool-source.js";
import { requireProjectFolder } from "../project-folder.js";
import type { RuntimeStore } from "../store.js";
import { COMPUTE_TASK_DESCRIPTION } from "./compute-examples.js";
import { startLibraryTask } from "./sci-library-tasks.js";
import { type SciToolTier, sciToolsForTier } from "./sci-policy.js";
import {
  branchCopyOf,
  type ContinuedSolveReport,
  continueSolveReport,
  createGroundedSolveReport,
  hasOtherGoal,
  hydrateReportRuns,
  loadHydratedRun,
  mentionsOf,
  normalizeSciPlotSpec,
  readSciReport,
  removeSciReportStep,
  reportBeforeRun,
  saveSciReport,
  upsertSciReportStep,
  withOnlyRemovals,
} from "./sci-report-store.js";
import {
  SciRequestTimeoutError,
  type SciRuntimeManager,
} from "./sci-runtime.js";

export interface SciToolContext {
  projectId: string;
  projectRoot: string;
  globalKbRoot?: string;
  sessionId: string;
  runId: string;
  tier: SciToolTier;
  activeReportId?: string;
  /** Set if the active report is one that this run continues. */
  continued?: ContinuedSolveReport;
  /** The run goes on in this report; with anotherProblem, what it has computed belongs to the last. */
  onReportActive?: (reportId: string, anotherProblem?: boolean) => void;
  /** What the user has asked for in this run. */
  prompt?: string;
  /** The run goes on in another report of earlier messages than the one it started in, or in none. */
  onContinued?: (continued: ContinuedSolveReport | undefined) => void;
  externalLiteratureRoots?: string[];
  defaultEmbeddingProfile?: string;
  resolveEmbeddingApiKey?: (profileId?: string) => Promise<string | undefined>;
  store?: RuntimeStore;
  onEvent?: (type: string, payload: Record<string, unknown>) => void;
}

/** How long one tool call may take; what needs longer runs as a background job. */
const TOOL_CALL_LIMIT_MS = 290_000;
/** Leaves a computation time to start and to be stored within one tool call. */
const MAX_SECONDS_IN_CALL = 240;
/** How long a tool call waits for a library task before it leaves it to the background. */
const LIBRARY_TASK_WAIT_MS = 150_000;
/** How long the libraries may take to look up the source blocks that a report cites. */
const BLOCK_CHECK_LIMIT_MS = 20_000;
/** What the kernel accepts as an ID; a model also invents names that are none. */
const BLOCK_ID_FORM = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
/**
 * The errors of a kernel that could not be asked. What it answers itself begins with the type
 * of its error.
 */
const NO_KERNEL_ANSWER =
  /^(Sci |Failed to launch Sci |Timed out waiting for Sci )/;
/** Two curves of 2000 points or a heat map of 50 x 50 fit into this. */
const MAX_COMPUTATION_CHARS = 100_000;
/** The Engine accepts 4 MiB for an answer, its text included. */
const MAX_IMAGE_CHARS_PER_REPLY = 3 * 1024 * 1024;

/** The part of JSON schema that the declarations below use. */
interface ParameterSchema {
  [keyword: string]: unknown;
  description?: string;
  properties?: Record<string, ParameterSchema>;
  required?: readonly string[];
  items?: ParameterSchema;
}

interface SciToolSpec extends McpAgentTool {
  parameters: ParameterSchema;
}

interface ToolReply {
  content: Array<Record<string, unknown>>;
  structuredContent: unknown;
  isError?: boolean;
}

/** The parameters of a tool that lists a part of the library. */
function pageProperties(
  limit: number,
  maximum: number,
  unit: string,
): Record<string, ParameterSchema> {
  return {
    limit: {
      type: "integer",
      minimum: 1,
      maximum,
      description: `How many ${unit} to list (default ${limit})`,
    },
    offset: {
      type: "integer",
      minimum: 0,
      description: "Pass next_offset of the previous answer for the next page",
    },
  };
}

const ALL_SCI_TOOL_SPECS: readonly SciToolSpec[] = [
  {
    name: "sci_project_status",
    description:
      "Inspect TSUNAMI Sci kernel health, Python/SciPy/SymPy/LanceDB versions, library statistics and embedding profiles, and list the registered documents of the Global and Project libraries page by page. With query or offset it lists documents only. A library may hold thousands of papers: to find literature on a topic use sci_route or sci_search, not this list.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "List only documents with all these words in their title, ID or file name",
        },
        ...pageProperties(30, 100, "documents"),
      },
    },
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
      "Search federated Global + Project literature blocks via lexical, BM25 FTS, semantic, or hybrid RRF search. Returns the full text of the best matching blocks; pass document_id to search within one document.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
        mode: {
          type: "string",
          enum: ["lexical", "fts", "semantic", "hybrid"],
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 20,
          description: "How many blocks to return (default 8)",
        },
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
      "Show the outline of a document: its sections with pages, PDF parse quality, number of blocks and first block_ids, and its extracted conventions (natural units, metric signature, coordinates, parameters). Pass the document_id from sci_route, sci_search or sci_project_status; without it the outlines of all documents are listed page by page.",
    parameters: {
      type: "object",
      properties: {
        document_id: { type: "string" },
        ...pageProperties(3, 10, "documents"),
      },
    },
  },
  {
    name: "sci_cards",
    description:
      "List registered objective 4-tuple MethodCards page by page (discovery indices only, not citation proof). Narrow the list with document_id or query; to find techniques for a problem use sci_route.",
    parameters: {
      type: "object",
      properties: {
        document_id: { type: "string" },
        query: {
          type: "string",
          description:
            "List only cards with all these words in their section title, document ID or text",
        },
        ...pageProperties(25, 50, "cards"),
      },
    },
  },
  {
    name: "sci_radar_list",
    description:
      "List L0 read-only discovery radar entries page by page (non-citable until ingested). To use an entry, pass its source to sci_ingest.",
    parameters: {
      type: "object",
      properties: {
        batch_id: { type: "string" },
        query: {
          type: "string",
          description:
            "List only entries with all these words in their title or path",
        },
        ...pageProperties(25, 100, "entries"),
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
      "Look up background jobs: computations submitted with async=true and library tasks (imports, radar scans, card extraction, checks). With job_id it returns the progress, and the result once the job has ended.",
    parameters: {
      type: "object",
      properties: {
        job_id: {
          type: "string",
          description:
            "Job ID to inspect (omit to list the latest jobs without their results)",
        },
        cancel: {
          type: "boolean",
          description:
            "Set true to cancel the specified running/queued job_id: a computation, or a library task started in this run",
        },
      },
    },
  },
  {
    name: "sci_compute",
    description:
      "Execute a validated, AST-safe scientific computation in an isolated worker and save full provenance to runs/. Supports operations: simplify, differentiate, integrate (1..4D, infinite bounds, Jacobi-Anger), numeric_integral (1..3D, complex, Bessel-zero subdivision), qmc_integrate (1..16D Sobol/Halton quasi-Monte Carlo with seed & error bars), integral_transform, series_sum, matrix_algebra (Pauli/Dirac), dirac_trace (4D covariant + matrix cross-checked), two_body_cross_section, solve_equation (symbolic/numeric), series_expand, limit, ode_solve (symbolic/numeric IVP with convergence check & plot_spec), dimensional_check (SI/natural), param_sweep, equivalence. Always pass verified source_blocks within the task when deriving from literature.",
    parameters: {
      type: "object",
      properties: {
        task: {
          type: "object",
          description: COMPUTE_TASK_DESCRIPTION,
        },
        timeout: {
          type: "number",
          description: `Timeout in seconds (default 45, max 300); above ${MAX_SECONDS_IN_CALL} the computation runs as a background job`,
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
        complex_parts: {
          type: "array",
          items: { type: "string", enum: ["abs", "re", "im", "phase"] },
          description: "Parts to draw of a complex expression (default abs)",
        },
        caption: { type: "string" },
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
          description: `Wall-clock timeout seconds (default 60, max 600); above ${MAX_SECONDS_IN_CALL} the script runs as a background job`,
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
      "Ingest one document into an immutable L1 snapshot, automatically extract 4-tuple MethodCards, and update the LanceDB dual-track index (defaults to Global KB when available). A directory becomes a single document, such as a TeX project; ask the user to import a folder of papers in the literature panel instead.",
    parameters: {
      type: "object",
      properties: {
        source: {
          type: "string",
          description:
            "File or directory path, absolute or relative to the project directory",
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
      "Perform zero-copy read-only L0 discovery radar envelope scan over an uncurated directory of papers. The directory must lie in the project or in a literature folder the user has added. A long scan goes on in the background; look it up with sci_job_status.",
    parameters: {
      type: "object",
      properties: {
        source: {
          type: "string",
          description:
            "File or directory path, absolute or relative to the project directory",
        },
        batch_id: { type: "string" },
      },
      required: ["source"],
    },
  },
  {
    name: "sci_card_extract",
    description:
      "Extract section-level heuristic 4-tuple MethodCards for one ingested document, or for all of them without document_id. A long extraction goes on in the background; look it up with sci_job_status.",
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
        card: {
          type: "object",
          description:
            "The card: mathematical_form, core_obstacle and transformation_effect are required",
          properties: {
            title: { type: "string" },
            mathematical_form: { type: "string" },
            core_obstacle: { type: "string" },
            transformation_effect: { type: "string" },
            validity_regime: { type: "string" },
            context_domains: { type: "array", items: { type: "string" } },
            math_branches: { type: "array", items: { type: "string" } },
            techniques: { type: "array", items: { type: "string" } },
            anchor_block_ids: { type: "array", items: { type: "string" } },
            document_id: {
              type: "string",
              description: "The document of the anchor blocks",
            },
            section_title: { type: "string" },
            card_id: {
              type: "string",
              description: "Only to change a card that exists",
            },
            origin_kind: { type: "string" },
          },
        },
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
      "Initialize or update the structured problem-solving report header, goal statement, known conditions, explicit unit/metric conventions, and applicability scope (aligned with MATHSKILL research-goal.md). What you leave out stays; a list that you give replaces the stored one, but conventions replace only those of the same name. Write every formula in its texts as LaTeX between $...$, also in titles, premises, checks and conventions.",
    parameters: {
      type: "object",
      properties: {
        report_id: {
          type: "string",
          description:
            "Optional existing report_id (defaults to the active Solve Mode Phase 0 report if omitted).",
        },
        new_report: {
          type: "boolean",
          description:
            "Set true only for a clearly different problem than that of the open report, asked in a new message or as a further problem of the same one; it then gets a report of its own, and the open one stays. What you have stored for this message in a report of earlier messages moves to the new one unless you have finalized it there, so finalize first what answers a question about that report. Set false to give a finalized report another title or question.",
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
      "Add or update a structured derivation/computation step (step-001, step-002, ...) in the live Solve Report panel. A step that exists keeps the fields you leave out; only a step of an earlier message that gets a new derivation_markdown is written anew and keeps nothing but its title and method_choice_reason. Passing run_ids automatically hydrates reproducible Python code, interactive plot_specs, and publication PNG/SVG figures from runs/<run_id>.json. With delete=true it takes a step out of the report instead. Write every formula in its texts as LaTeX between $...$, also in titles, premises, checks and conventions.",
    parameters: {
      type: "object",
      properties: {
        report_id: { type: "string" },
        step_id: {
          type: "string",
          description:
            "Unique step identifier such as step-001, step-002. It also says where a new step stands: step-001a comes after step-001.",
        },
        delete: {
          type: "boolean",
          description:
            "true takes the step step_id out of the report, with its figures and tables; give nothing else then. The other steps keep their numbers.",
        },
        title: { type: "string", description: "Required for a new step." },
        origin_kind: {
          type: "string",
          enum: ["literature", "user_derivation", "ai_draft"],
        },
        derivation_status: {
          type: "string",
          description: "How far the step is checked (default not_assessed)",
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
            "Required for a new step. Why this mathematical transformation or numerical method was selected over alternatives.",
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
              label: {
                type: "string",
                description:
                  "Left out, an equation is numbered by its step: (2.1) is the first one of step-002. One of an earlier message that stays keeps its label.",
              },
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
      required: ["step_id"],
    },
  },
  {
    name: "sci_report_read",
    description:
      "Read a Solve Report as it is now: its header, the full text of its steps and its answer, by the names of the parameters that store them. Read a step before you write it anew.",
    parameters: {
      type: "object",
      properties: {
        report_id: { type: "string" },
        step_ids: {
          type: "array",
          items: { type: "string" },
          description: "Only these steps. Left out, the whole report.",
        },
      },
    },
  },
  {
    name: "sci_report_finalize",
    description:
      "Finalize the structured Solve Report with executive final answer, independent cross-checks, failed routes/negative results, open questions/validity limits, and an optional reusable 4-tuple candidate MethodCard. Write every formula in its texts as LaTeX between $...$, also in titles, premises, checks and conventions.",
    parameters: {
      type: "object",
      properties: {
        report_id: { type: "string" },
        final_answer_bullets: {
          type: "array",
          items: { type: "string" },
          description:
            "The answer to the whole problem of the report as it stands now. After a later message it replaces the earlier answer with its final_formula_latex, so take over what still holds; the other fields stay unless you give them.",
        },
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

/** How many characters of the steps of a report one call reads. */
const MAX_REPORT_CHARS = 40_000;

/** What a report stores, by the parameters that the model gives for it. */
function byParameterNames(stored: object): Record<string, unknown> {
  const named = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(named)
      : value && typeof value === "object"
        ? byParameterNames(value)
        : value;
  return Object.fromEntries(
    Object.entries(stored)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [
        key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
        named(value),
      ]),
  );
}

/** What the header of a report says, by the parameters of sci_report_init. */
function reportHeader({
  title,
  goal,
}: SciSolveReport): Record<string, string[]> {
  return {
    title: [title],
    question: [goal.question],
    target_expression: goal.targetExpression ? [goal.targetExpression] : [],
    known_conditions: goal.knownConditions,
    conventions: goal.conventions.map(({ name, value }) => `${name}=${value}`),
    assumptions_and_scope: goal.assumptionsAndScope,
  };
}

export function createSciToolProvider(
  sciRuntime: SciRuntimeManager,
  ctx: SciToolContext,
): McpAgentToolProvider {
  const allowedSet = new Set<string>(sciToolsForTier(ctx.tier));
  const declared = ALL_SCI_TOOL_SPECS.filter((spec) =>
    allowedSet.has(spec.name),
  ).map((spec) =>
    isReportTool(spec.name)
      ? {
          ...spec,
          parameters: withoutRequired(spec.parameters),
          // A step follows the report it belongs to, and the answer follows the steps.
          executionMode: "sequential" as const,
        }
      : spec,
  );

  const rootParams = { project_root: ctx.projectRoot, auto_init: true };
  const kbParams = { ...rootParams, global_kb_root: ctx.globalKbRoot };
  /** Library tasks of this run. The user may have started others, which are not ours to stop. */
  const startedTasks = new Set<string>();

  /** The model names files relative to the project, the kernel would look in the library. */
  const sourcePath = (source: unknown) =>
    path.resolve(
      ctx.projectRoot,
      String(source).replace(/^~(?=$|[\\/])/, os.homedir()),
    );

  /** Start a library task and wait for it, but not longer than a tool call may take. */
  const runLibraryTask = async (
    kind: SciLibraryTaskKind,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ) => {
    const { job, ended } = await startLibraryTask(
      sciRuntime,
      kind,
      { ...kbParams, ...params },
      (type, payload) => ctx.onEvent?.(type, payload),
    );
    ended.catch(() => undefined);
    startedTasks.add(job.job_id);
    let stopWaiting = () => {};
    const waited = new Promise<undefined>((resolve) => {
      stopWaiting = () => resolve(undefined);
    });
    const timer = setTimeout(stopWaiting, LIBRARY_TASK_WAIT_MS);
    signal?.addEventListener("abort", stopWaiting);
    if (signal?.aborted) stopWaiting();
    const last = await Promise.race([ended, waited]).finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stopWaiting);
    });
    if (signal?.aborted) {
      await sciRuntime.call("job_cancel", { job_id: job.job_id });
      signal.throwIfAborted();
    }
    if (last?.status === "failed") throw new Error(last.error);
    return jobReply(
      last ?? (await sciRuntime.call("job_status", { job_id: job.job_id })),
    );
  };

  /**
   * Refuses runs without an archive and source blocks that no library has. Blocks that a library
   * gave no answer about, because the kernel took too long or is gone, are accepted and marked
   * as unchecked.
   */
  const checkCitations = async (
    runIds: unknown[],
    blockIds: unknown[],
    signal?: AbortSignal,
  ) => {
    const given = (ids: unknown[]) => [
      ...new Set(ids.filter((id) => id != null && id !== "").map(String)),
    ];
    const noRuns = given(runIds).filter(
      (runId) => !loadHydratedRun(ctx.projectRoot, runId),
    );
    const noBlocks: string[] = [];
    const unchecked: string[] = [];
    const checked = given(blockIds);
    await Promise.all(
      checked.map(async (blockId) => {
        let refusal = "";
        // Of two libraries without the block the kernel reports the error of the other one.
        for (const kb_scope of BLOCK_ID_FORM.test(blockId)
          ? ["project", "global"]
          : []) {
          try {
            await sciRuntime.call(
              "show",
              { ...kbParams, block_id: blockId, kb_scope },
              { timeoutMs: BLOCK_CHECK_LIMIT_MS, signal },
            );
            return;
          } catch (error) {
            signal?.throwIfAborted();
            const message = error instanceof Error ? error.message : "";
            if (
              error instanceof SciRequestTimeoutError ||
              NO_KERNEL_ANSWER.test(message)
            ) {
              unchecked.push(blockId);
              return;
            }
            if (!/block not found/.test(message))
              refusal = ` (${message.replace(/^\w+: /, "")})`;
          }
        }
        noBlocks.push(blockId + refusal);
      }),
    );
    if (noRuns.length > 0 || noBlocks.length > 0)
      throw new Error(
        [
          "Nothing was stored.",
          noRuns.length > 0 &&
            `These runs do not exist: ${noRuns.join(", ")}. Cite the run_id that sci_compute, sci_plot or sci_run_script returned.`,
          noBlocks.length > 0 &&
            `No library has these source blocks: ${noBlocks.sort().join(", ")}. Cite the block_id that sci_route or sci_search returned, or leave it out.`,
        ]
          .filter(Boolean)
          .join(" "),
      );
    unchecked.sort();
    return {
      /** What the report then says about its blocks. */
      uncheckedOf: (report: SciSolveReport) => [
        ...(report.uncheckedBlockIds ?? []).filter(
          (blockId) => !checked.includes(blockId),
        ),
        ...unchecked,
      ],
      note:
        unchecked.length > 0
          ? {
              unchecked_block_ids: unchecked,
              unchecked_note:
                "The libraries did not answer, so the report marks these source blocks as unchecked.",
            }
          : {},
    };
  };

  /** The message that this run answers. */
  const messageOfRun = ctx.continued?.message ?? ctx.prompt;
  /** The steps that this run has written to the report that it continues. */
  let stepsOfThisRun = new Set(ctx.continued?.written);
  /** The steps that it has taken out of it. */
  let removedByThisRun = new Set(ctx.continued?.removed);
  /** The answer that this run has finalized there. */
  let answerOfThisRun: Partial<SciSolveReport["summary"]> | undefined;

  /** The reports that this run has worked in. */
  const opened = new Set([ctx.activeReportId]);

  const activate = (reportId: string, anotherProblem?: boolean) => {
    ctx.activeReportId = reportId;
    opened.add(reportId);
    ctx.onReportActive?.(reportId, anotherProblem);
  };

  /**
   * Puts another problem into a report of its own. The open one stays, or, if it continues one of
   * earlier messages, is again as it was: what the run has stored there is in the new one then.
   */
  const startNewReport = (
    open: SciSolveReport,
    question: string,
    continued?: ContinuedSolveReport,
  ): SciSolveReport => {
    const { knowledgeRoute } = ctx.continued ?? open;
    if (continued) {
      // What it has taken out of the report belongs there; what it has written moves.
      saveSciReport(
        ctx.projectRoot,
        removedByThisRun.size ? withOnlyRemovals(open) : continued.before,
      );
      forget(open.reportId);
      ctx.continued = undefined;
    }
    const report = createGroundedSolveReport({
      projectRoot: ctx.projectRoot,
      projectId: ctx.projectId,
      sessionId: ctx.sessionId,
      runId: ctx.runId,
      prompt: question,
      openedBy: messageOfRun,
    });
    activate(report.reportId, !continued);
    return saveSciReport(ctx.projectRoot, {
      ...report,
      knowledgeRoute,
      ...(continued && {
        steps: open.steps.filter((step) => stepsOfThisRun.has(step.stepId)),
        uncheckedBlockIds: open.uncheckedBlockIds,
        ...(answerOfThisRun && {
          status: "completed",
          summary: { ...report.summary, ...answerOfThisRun },
        }),
      }),
    });
  };

  /** The report that a call names, or the open one. */
  const findReport = ({
    report_id,
  }: Record<string, unknown>): SciSolveReport | undefined => {
    const named = typeof report_id === "string" ? report_id.trim() : "";
    const reportId = named || ctx.activeReportId;
    return reportId
      ? readSciReport(ctx.projectRoot, reportId, { hydrate: false })
      : undefined;
  };

  /** The messages of the user in a conversation, which a branch copies with their time. */
  const messagesIn = (sessionId: string) =>
    (ctx.store?.listMessages(sessionId) ?? []).filter(
      ({ role }) => role === "user",
    );
  /** Whether a conversation is a branch of another: a branch has copies of messages of it. */
  const isBranchOf = (sessionId: string, of: string) => {
    const key = ({ createdAt, text }: { createdAt: string; text: string }) =>
      `${createdAt} ${text}`;
    const copied = new Set(messagesIn(of).map(key));
    return messagesIn(sessionId).some((message) => copied.has(key(message)));
  };
  /** The conversation that this run works for: its own, or the one that has sent a sub-agent. */
  const home = (() => {
    let at = ctx.sessionId;
    for (;;) {
      const parent = ctx.store?.getSession(at)?.parentSessionId;
      if (!parent || isBranchOf(at, parent)) return at;
      at = parent;
    }
  })();

  /**
   * Whether a report is one of the conversation that this one is a branch of. The branch has the
   * messages of that conversation, and so the ids of its reports, but copies of its own.
   */
  const isOfTheOriginal = ({ sessionId }: SciSolveReport): boolean => {
    let at = ctx.store?.getSession(home)?.parentSessionId;
    while (at && at !== sessionId)
      at = ctx.store?.getSession(at)?.parentSessionId;
    return at !== undefined && isBranchOf(home, at);
  };

  /** Whether this run is one of a sub-agent that works for the conversation of a report. */
  const worksFor = ({ sessionId }: SciSolveReport): boolean =>
    home !== ctx.sessionId && sessionId === home;

  /** What the run has done in the reports of earlier messages that it has left for another. */
  const leftReports = new Map<
    string,
    {
      continued: ContinuedSolveReport;
      steps: Set<string>;
      removed: Set<string>;
      answer: typeof answerOfThisRun;
    }
  >();

  /** What this run has stored in a report is not there any more. */
  const forget = (reportId: string) => {
    opened.delete(reportId);
    leftReports.delete(reportId);
  };

  /** Leaves the report that the run goes on in. Without anything stored there it is as before. */
  const leaveContinued = () => {
    const { continued } = ctx;
    if (!continued) return;
    const { reportId } = continued.before;
    if (
      stepsOfThisRun.size ||
      removedByThisRun.size ||
      answerOfThisRun ||
      hasOtherGoal(ctx.projectRoot, continued.before)
    )
      leftReports.set(reportId, {
        continued,
        steps: stepsOfThisRun,
        removed: removedByThisRun,
        answer: answerOfThisRun,
      });
    else {
      saveSciReport(ctx.projectRoot, continued.before);
      forget(reportId);
    }
  };

  const takeUp = (
    continued: ContinuedSolveReport | undefined,
    steps = new Set(continued?.written),
    removed = new Set(continued?.removed),
    answer?: typeof answerOfThisRun,
  ) => {
    ctx.continued = continued;
    stepsOfThisRun = steps;
    removedByThisRun = removed;
    answerOfThisRun = answer;
    ctx.onContinued?.(continued);
  };

  /**
   * Goes on in a report of earlier messages, as a run does that starts in it: this message becomes
   * a follow-up of it. A report that this run has left before is as it left it.
   */
  const goOnInEarlierReport = (report: SciSolveReport): SciSolveReport => {
    if (!messageOfRun) return report;
    const knowledgeRoute =
      ctx.continued?.knowledgeRoute ??
      (ctx.activeReportId
        ? readSciReport(ctx.projectRoot, ctx.activeReportId, { hydrate: false })
            ?.knowledgeRoute
        : undefined) ??
      report.knowledgeRoute;
    leaveContinued();
    activate(report.reportId);
    const known = leftReports.get(report.reportId);
    if (known) {
      takeUp(known.continued, known.steps, known.removed, known.answer);
      return report;
    }
    const earlier = reportBeforeRun(report, ctx.runId);
    // A report that this run has opened before it was resumed is its own.
    if (!earlier) {
      takeUp(undefined);
      return report;
    }
    const next = continueSolveReport(report, {
      projectRoot: ctx.projectRoot,
      runId: ctx.runId,
      prompt: messageOfRun,
      knowledgeRoute,
    });
    takeUp({ ...earlier, message: messageOfRun, knowledgeRoute });
    return next.report;
  };

  /** The report that a call names or that is open; in a branch its own copy of it. */
  const findOwnReport = (
    args: Record<string, unknown>,
  ): SciSolveReport | undefined => {
    const report = findReport(args);
    if (!report || !isOfTheOriginal(report)) return report;
    const copy = branchCopyOf(report, {
      projectRoot: ctx.projectRoot,
      sessionId: home,
      askedIn: messagesIn,
    });
    if (!copy)
      throw new Error(
        `Nothing was stored. ${report.reportId} is about a message that this branch of the conversation has left out; ${ctx.activeReportId ? `the open report of the branch is ${ctx.activeReportId}` : "start one of the branch with sci_report_init without report_id"}.`,
      );
    return copy;
  };

  /** Goes on in the report that a call names or that is open. Without one a question opens it. */
  const openReport = (
    args: Record<string, unknown>,
    question?: string,
  ): SciSolveReport => {
    let report = findOwnReport(args);
    if (
      report &&
      !worksFor(report) &&
      report.reportId !== ctx.continued?.before.reportId &&
      (leftReports.has(report.reportId) || !opened.has(report.reportId))
    )
      report = goOnInEarlierReport(report);
    if (!report) {
      const named =
        typeof args.report_id === "string" ? args.report_id.trim() : "";
      if (named || !question)
        throw new Error(
          `Nothing was stored. ${named ? `There is no report ${named}` : "No report is open"}; ${ctx.activeReportId ? `the open one is ${ctx.activeReportId}` : "start one with sci_report_init without report_id"}.`,
        );
      report = createGroundedSolveReport({
        projectRoot: ctx.projectRoot,
        projectId: ctx.projectId,
        sessionId: ctx.sessionId,
        runId: ctx.runId,
        prompt: question,
        openedBy: messageOfRun,
      });
    }
    activate(report.reportId);
    return { ...report, runId: ctx.runId };
  };

  const tools = {
    async callTool(
      name: string,
      args: Record<string, unknown>,
      signal?: AbortSignal,
    ): Promise<ToolReply> {
      if (name === "sci_project_status") {
        const page = listPage(args, 30, 100);
        const listDocuments = async () => {
          const { documents, total } = await sciRuntime.call<SciDocumentPage>(
            "documents",
            { ...kbParams, ...page, query: args.query },
            { signal },
          );
          return {
            total_documents: total,
            ...nextOffset(page, total),
            documents: documents.map((document) =>
              pick(document, [
                "document_id",
                "title",
                "doc_role",
                "kb_scope",
                "block_count",
              ]),
            ),
          };
        };
        if (page.offset > 0 || args.query) {
          return textReply(await listDocuments());
        }
        const failure = (error: unknown) => ({
          error: error instanceof Error ? error.message : String(error),
        });
        const [doctor, kbStats, profiles, listing] = await Promise.all([
          sciRuntime.doctor(ctx.projectRoot, ctx.globalKbRoot),
          sciRuntime.call("kb_stats", kbParams, { signal }).catch(failure),
          sciRuntime
            .call<{ profiles: unknown[] }>("profiles", kbParams, { signal })
            .then((res) => res.profiles)
            .catch(failure),
          listDocuments().catch((error) => ({ documents: failure(error) })),
        ]);
        return textReply({ doctor, kb_stats: kbStats, profiles, ...listing });
      }

      if (name === "sci_route") {
        const profileId =
          (typeof args.profile_id === "string" && args.profile_id) ||
          ctx.defaultEmbeddingProfile;
        const apiKey = await ctx.resolveEmbeddingApiKey?.(profileId);
        const res = await sciRuntime.call(
          "route",
          {
            ...args,
            ...kbParams,
            profile_id: profileId,
            ...(apiKey ? { api_key: apiKey } : {}),
          },
          { signal },
        );
        return textReply(res);
      }

      if (name === "sci_search") {
        const profileId =
          (typeof args.profile_id === "string" && args.profile_id) ||
          ctx.defaultEmbeddingProfile;
        const apiKey = await ctx.resolveEmbeddingApiKey?.(profileId);
        const res = await sciRuntime.call(
          "search",
          {
            ...args,
            ...kbParams,
            limit: listPage(args, 8, 20).limit,
            profile_id: profileId,
            ...(apiKey ? { api_key: apiKey } : {}),
          },
          { signal },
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
        const page = listPage(args, 3, 10);
        const { sections, conventions, total_documents } =
          await sciRuntime.call<SectionPage>(
            "sections",
            { ...kbParams, ...page, document_id: args.document_id },
            { signal },
          );
        return textReply({
          total_documents,
          ...nextOffset(page, total_documents),
          documents: outlines(sections, conventions),
        });
      }

      if (name === "sci_cards") {
        const page = listPage(args, 25, 50);
        const { cards, total } = await sciRuntime.call<SciCardPage>(
          "cards",
          {
            ...kbParams,
            ...page,
            document_id: args.document_id,
            query: args.query,
          },
          { signal },
        );
        return textReply({
          total,
          ...nextOffset(page, total),
          cards: cards.map(compactCard),
        });
      }

      if (name === "sci_radar_list") {
        const page = listPage(args, 25, 100);
        const { entries, total } = await sciRuntime.call<SciRadarPage>(
          "radar_list",
          {
            ...kbParams,
            ...page,
            batch_id: args.batch_id,
            query: args.query,
          },
          { signal },
        );
        return textReply({
          total,
          ...nextOffset(page, total),
          entries: entries.map((entry) => ({
            ...pick(entry, [
              "radar_id",
              "batch_id",
              "title",
              "doc_role",
              "page_count",
              "parse_quality",
              "techniques",
              "context_domains",
              "kb_scope",
            ]),
            source: radarSource(ctx, entry.relative_source_path),
          })),
        });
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
        const res = await sciRuntime.call<Record<string, unknown>>(
          "run_read",
          { ...rootParams, run_id: args.run_id },
          { signal },
        );
        // Reading about a failure is none.
        return { ...mediaAwareReply(res), isError: undefined };
      }

      if (name === "sci_job_status") {
        const jobId =
          typeof args.job_id === "string" ? args.job_id.trim() : undefined;
        if (!jobId) {
          const lists = await Promise.all(
            ["library", undefined].map((group) =>
              sciRuntime.call<{ jobs: SciJobRecord[] }>(
                "job_status",
                { ...kbParams, group },
                { signal },
              ),
            ),
          );
          const jobs = lists
            .flatMap((list) => list.jobs)
            .sort((a, b) => b.started_at.localeCompare(a.started_at));
          return textReply({ jobs: jobs.slice(0, 20) });
        }
        if (args.cancel === true) {
          if (ctx.tier === "readonly")
            throw new Error("Jobs cannot be cancelled in tier 'readonly'");
          const { kind } = await sciRuntime.call<SciJobRecord>(
            "job_status",
            { job_id: jobId },
            { signal },
          );
          if (!isComputation(kind) && !startedTasks.has(jobId))
            throw new Error(
              "This library task was not started in this run; the user can stop it in the literature panel",
            );
        }
        return jobReply(
          await sciRuntime.call(
            args.cancel === true ? "job_cancel" : "job_status",
            { job_id: jobId },
            { signal },
          ),
        );
      }

      const activeGoalId = ctx.store
        ? sessionGoalId(ctx.store, ctx.sessionId)
        : undefined;

      if (name === "sci_compute") {
        if (ctx.store && activeGoalId) {
          assertComputeBudget(ctx.store, activeGoalId);
        }
        const timeoutSec =
          typeof args.timeout === "number" && args.timeout > 0
            ? Math.min(args.timeout, 300)
            : 45;
        if (args.async === true || timeoutSec > MAX_SECONDS_IN_CALL) {
          const job = await sciRuntime.call<SciJobRecord>(
            "job_submit",
            {
              ...kbParams,
              kind: "compute",
              task: args.task,
              timeout: timeoutSec,
              agent_run_id: ctx.runId,
            },
            { signal },
          );
          if (ctx.store && activeGoalId) {
            recordComputeUsage(ctx.store, activeGoalId, ctx.runId, 0);
          }
          return jobReply(job);
        }
        const t0 = Date.now();
        const res = await sciRuntime.call<Record<string, unknown>>(
          "compute",
          {
            ...kbParams,
            task: args.task,
            timeout: timeoutSec,
          },
          { timeoutMs: TOOL_CALL_LIMIT_MS, signal },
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
          { ...kbParams, task, timeout: 60 },
          { timeoutMs: TOOL_CALL_LIMIT_MS, signal },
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
        if (ctx.store && activeGoalId) {
          assertComputeBudget(ctx.store, activeGoalId);
        }
        const timeoutSec =
          typeof args.timeout === "number" && args.timeout > 0
            ? Math.min(args.timeout, 600)
            : 60;
        if (args.async === true || timeoutSec > MAX_SECONDS_IN_CALL) {
          const job = await sciRuntime.call<SciJobRecord>(
            "job_submit",
            {
              ...kbParams,
              kind: "run_script",
              title: args.title,
              code: args.code,
              source_blocks: args.source_blocks,
              timeout: timeoutSec,
              agent_run_id: ctx.runId,
            },
            { signal },
          );
          if (ctx.store && activeGoalId) {
            recordComputeUsage(ctx.store, activeGoalId, ctx.runId, 0);
          }
          return jobReply(job);
        }
        const t0 = Date.now();
        const res = await sciRuntime.call<Record<string, unknown>>(
          "run_script",
          {
            ...kbParams,
            title: args.title,
            code: args.code,
            source_blocks: args.source_blocks,
            timeout: timeoutSec,
          },
          { timeoutMs: TOOL_CALL_LIMIT_MS, signal },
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
        const profileId =
          (typeof args.profile_id === "string" && args.profile_id) ||
          ctx.defaultEmbeddingProfile;
        const apiKey = await ctx.resolveEmbeddingApiKey?.(profileId);
        const res = await sciRuntime.call<Record<string, unknown>>(
          "ingest",
          {
            ...args,
            ...kbParams,
            source: sourcePath(args.source),
            scope: targetScope,
            allow_external_source: targetScope === "global",
            allowed_external_roots: radarRoots(ctx),
            auto_extract_cards: true,
            ...(profileId ? { profile_id: profileId } : {}),
            ...(apiKey ? { api_key: apiKey } : {}),
          },
          { timeoutMs: TOOL_CALL_LIMIT_MS, signal },
        );
        ctx.onEvent?.("sci.ingest.completed", {
          documentId: res.document_id ?? args.document_id,
          kbScope: targetScope,
          cardsCreated: res.cards_created,
        });
        return textReply(res);
      }

      if (name === "sci_radar_scan") {
        return runLibraryTask(
          "radar_scan",
          {
            source: sourcePath(args.source),
            batch_id: args.batch_id ?? "default",
            allowed_external_roots: radarRoots(ctx),
            scope: ctx.globalKbRoot ? "global" : "project",
          },
          signal,
        );
      }

      if (name === "sci_card_extract") {
        return runLibraryTask(
          "card_extract",
          { document_id: args.document_id },
          signal,
        );
      }

      if (name === "sci_card_add") {
        const targetScope =
          args.scope === "project"
            ? "project"
            : ctx.globalKbRoot
              ? "global"
              : "project";
        await checkCitations(
          [],
          records([args.card]).flatMap((card) => list(card.anchor_block_ids)),
          signal,
        );
        const res = await sciRuntime.call<Record<string, unknown>>(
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
          // The kernel saves a card where its source blocks are.
          kbScope: res.kb_scope ?? targetScope,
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
        const citations = await checkCitations(
          [],
          records(args.conventions).map((c) => c.source_block_id),
          signal,
        );
        const title = String(args.title).trim();
        const question =
          typeof args.question === "string" && args.question.trim()
            ? args.question
            : undefined;
        const isNew = args.new_report === true;
        const open = findReport(isNew ? {} : args);
        const isSameProblem =
          open?.title === title &&
          (!question || open.goal.question === question.trim());
        const isFinished = open?.status === "completed" && !isSameProblem;
        if (isFinished && args.new_report == null)
          throw new Error(
            `Nothing was stored. ${open.reportId} ("${open.title}") is finalized. If this is another problem, repeat the call with new_report=true: it then gets a report of its own. To give the finalized report another title or question, repeat it with new_report=false.`,
          );
        const continued =
          open && open.reportId === ctx.continued?.before.reportId
            ? ctx.continued
            : undefined;
        // What is stored for a message before its problem gets a report belongs to that problem.
        const moves = isFinished ? undefined : continued;
        // A report that this run has opened is new until something is stored in it.
        const left =
          isNew && (moves || (open?.status !== "grounding" && !isSameProblem))
            ? open
            : undefined;
        const report = left
          ? startNewReport(
              left,
              question ?? ctx.continued?.message ?? title,
              moves,
            )
          : openReport(isNew ? {} : args, question ?? title);
        const stored = [
          ...(continued ? stepsOfThisRun : []),
          ...(continued && answerOfThisRun ? ["the final answer"] : []),
        ].join(", ");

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
          title: title || report.title,
          mode: args.mode === "review" ? "review" : report.mode,
          uncheckedBlockIds: citations.uncheckedOf(report),
          status: report.status === "completed" ? "completed" : "deriving",
          goal: {
            openedBy: report.goal.openedBy,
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
        const header = reportHeader(updated);
        const replaced =
          report.reportId === ctx.continued?.before.reportId
            ? Object.entries(reportHeader(ctx.continued.before)).flatMap(
                ([name, old]) =>
                  old.every((item) => header[name]?.includes(item))
                    ? []
                    : [name],
              )
            : [];
        return textReply({
          ok: true,
          report_id: updated.reportId,
          title: updated.title,
          status: updated.status,
          conventions_count: updated.goal.conventions.length,
          ...(replaced.length > 0
            ? {
                replaced_note: `This is the report of the earlier messages. It no longer has their ${replaced.join(", ")}; give again what still holds. If this message asks for a clearly different problem, repeat the call with new_report=true: it then gets a report of its own, and the earlier one is again as it was.`,
              }
            : {}),
          ...(left && moves && stored
            ? {
                moved_note: `What you had stored for this message in ${left.reportId} is now in this report: ${stored}. ${left.reportId} is again as it was before the message.`,
              }
            : {}),
          ...(left && !moves
            ? {
                kept_note: [
                  `${left.reportId} ("${left.title}")`,
                  isFinished
                    ? `is finalized and stays as it is${stored && `, with what you have stored there for this message (${stored})`}.`
                    : `stays as it is, but it is not finalized: once you have its answer, call sci_report_finalize(report_id="${left.reportId}", final_answer_bullets=[...]).`,
                  "This report is new: store the steps and the answer of this problem here.",
                ].join(" "),
              }
            : {}),
          ...citations.note,
        });
      }

      if (name === "sci_report_read") {
        const report = findOwnReport(args);
        if (!report)
          throw new Error(
            `There is no report ${String(args.report_id ?? "").trim() || "open"}.`,
          );
        const asked = list(args.step_ids).map(String);
        const missing = asked.filter(
          (stepId) => !report.steps.some((step) => step.stepId === stepId),
        );
        const steps: object[] = [];
        const figures: string[] = [];
        const later: string[] = [];
        let length = 0;
        for (const step of report.steps) {
          if (asked.length > 0 && !asked.includes(step.stepId)) continue;
          const own = step.figures?.filter(({ runId }) => !runId) ?? [];
          const text = {
            ...byParameterNames({
              ...step,
              equations: step.equations.map((equation) => ({
                ...equation,
                numberedAt: undefined,
              })),
              isChatAnswer: undefined,
              hydratedRuns: undefined,
              figures: undefined,
            }),
            // Those of the runs in run_ids come with them again. A plot is given as it is stored.
            ...(own.length > 0 && {
              figures: own.map(({ plotSpec, ...figure }) => ({
                ...byParameterNames(figure),
                plot_spec: plotSpec,
              })),
            }),
          };
          length += JSON.stringify(text).length;
          if (length <= MAX_REPORT_CHARS || steps.length === 0) {
            steps.push(text);
            for (const { title, runId } of step.figures ?? [])
              if (runId) figures.push(`${step.stepId}: ${title}`);
          } else later.push(step.stepId);
        }
        return textReply({
          report_id: report.reportId,
          status: report.status,
          ...(asked.length === 0
            ? {
                title: report.title,
                ...byParameterNames({ ...report.goal, openedBy: undefined }),
              }
            : {}),
          steps,
          ...(figures.length > 0 ? { figures } : {}),
          ...(later.length > 0
            ? {
                not_shown: later,
                note: "The answer would be too long with the steps in not_shown. Read them with step_ids.",
              }
            : {}),
          ...(missing.length > 0
            ? {
                unknown_step_ids: missing,
                step_ids: report.steps.map(({ stepId }) => stepId),
              }
            : {}),
          ...(asked.length === 0
            ? byParameterNames({
                ...report.summary,
                promotedCardId: undefined,
                independentChecks: report.summary.independentChecks.map(
                  (check) => ({ ...check, runStatus: undefined }),
                ),
              })
            : {}),
        });
      }

      if (name === "sci_report_upsert_step" && args.delete === true) {
        const open = openReport(args);
        const { report: updated, mentionedIn } = removeSciReportStep(
          ctx.projectRoot,
          open.reportId,
          String(args.step_id ?? "").trim(),
          ctx.runId,
        );
        const stepId = String(args.step_id).trim();
        if (updated.reportId === ctx.continued?.before.reportId) {
          stepsOfThisRun.delete(stepId);
          // A step that only this run has written leaves nothing behind.
          if (ctx.continued.before.steps.some((step) => step.stepId === stepId))
            removedByThisRun.add(stepId);
        }
        ctx.onEvent?.("sci.report.updated", {
          reportId: updated.reportId,
          status: updated.status,
          title: updated.title,
          stepId,
          stepCount: updated.steps.length,
        });
        const left = updated.steps.map((step) => step.stepId);
        return textReply({
          ok: true,
          report_id: updated.reportId,
          removed_step: stepId,
          steps: left,
          ...(mentionedIn.length > 0
            ? { still_mentioned_in: mentionedIn }
            : {}),
          ...(left.length === 0
            ? {
                note: "The report has no steps left: add the derivation with sci_report_upsert_step before you finalize it.",
              }
            : {}),
        });
      }

      if (name === "sci_report_upsert_step") {
        const citations = await checkCitations(
          list(args.run_ids),
          [
            ...list(args.source_block_ids),
            ...records(args.equations).map((e) => e.source_block_id),
            ...records([args.review_diff]).map((d) => d.source_block_id),
          ],
          signal,
        );
        const stepId = String(args.step_id).trim();
        const leftOut = ["title", "method_choice_reason"].filter(
          (name) => args[name] == null,
        );
        const report = openReport(
          args,
          leftOut.length === 0 ? String(args.title) : undefined,
        );
        const stored = report.steps.find((step) => step.stepId === stepId);
        if (!stored && leftOut.length > 0)
          throw new Error(
            `Nothing was stored. The report has no ${stepId} yet, and a new step needs ${leftOut.join(" and ")}.`,
          );
        // With a new text, a step of an earlier message keeps only its title and reason: what was
        // shown for the old text does not belong to the new one.
        const rewritten =
          stored !== undefined &&
          !stepsOfThisRun.has(stepId) &&
          report.reportId === ctx.continued?.before.reportId &&
          stored.derivationMarkdown.trim() !== "" &&
          typeof args.derivation_markdown === "string" &&
          args.derivation_markdown.trim() !== stored.derivationMarkdown.trim();
        const previous: Partial<SciReportStep> | undefined = rewritten
          ? {
              title: stored.title,
              methodChoiceReason: stored.methodChoiceReason,
            }
          : stored;
        const lost = rewritten
          ? Object.entries({
              origin_kind: stored.originKind !== "ai_draft",
              derivation_status: stored.derivationStatus !== "not_assessed",
              input_premise: stored.inputPremise,
              equations: stored.equations?.length,
              new_assumptions: stored.newAssumptions,
              checks_performed: stored.checksPerformed,
              source_block_ids: stored.sourceBlockIds?.length,
              run_ids: stored.runIds?.length,
              tables: stored.tables?.length,
              figures: stored.figures?.some((figure) => !figure.runId),
              review_diff: stored.reviewDiff,
            }).flatMap(([name, had]) =>
              had && args[name] == null ? [name] : [],
            )
          : [];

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
                    : `${stepId}-fig-${idx + 1}`,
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
          title: "",
          originKind: "ai_draft",
          derivationStatus: "not_assessed",
          methodChoiceReason: "",
          derivationMarkdown: "",
          equations: [],
          ...previous,
          stepId,
          ...(typeof args.title === "string" ? { title: args.title } : {}),
          ...(args.origin_kind === "literature" ||
          args.origin_kind === "user_derivation" ||
          args.origin_kind === "ai_draft"
            ? { originKind: args.origin_kind }
            : {}),
          ...(args.derivation_status === "not_assessed" ||
          args.derivation_status === "partially_checked" ||
          args.derivation_status === "supported_under_assumptions" ||
          args.derivation_status === "disputed"
            ? { derivationStatus: args.derivation_status }
            : {}),
          ...(typeof args.input_premise === "string"
            ? { inputPremise: args.input_premise }
            : {}),
          ...(typeof args.method_choice_reason === "string"
            ? { methodChoiceReason: args.method_choice_reason }
            : {}),
          ...(typeof args.derivation_markdown === "string"
            ? { derivationMarkdown: args.derivation_markdown }
            : {}),
          ...(args.equations ? { equations } : {}),
          ...(typeof args.new_assumptions === "string"
            ? { newAssumptions: args.new_assumptions }
            : {}),
          ...(typeof args.checks_performed === "string"
            ? { checksPerformed: args.checks_performed }
            : {}),
          ...(Array.isArray(args.source_block_ids)
            ? {
                sourceBlockIds: args.source_block_ids
                  .map(String)
                  .filter(Boolean),
              }
            : {}),
          ...(Array.isArray(args.run_ids)
            ? { runIds: args.run_ids.map(String).filter(Boolean) }
            : {}),
          ...(args.tables ? { tables } : {}),
          // Those of the runs are taken from run_ids again.
          figures: args.figures
            ? figures
            : previous?.figures?.filter((figure) => !figure.runId),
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

        const updated = upsertSciReportStep(
          ctx.projectRoot,
          report.reportId,
          step,
          {
            runId: report.runId,
            uncheckedBlockIds: citations.uncheckedOf(report),
          },
        );
        if (updated.reportId === ctx.continued?.before.reportId) {
          stepsOfThisRun.add(step.stepId);
          removedByThisRun.delete(step.stepId);
        }
        ctx.onEvent?.("sci.report.updated", {
          reportId: updated.reportId,
          status: updated.status,
          title: updated.title,
          stepId: step.stepId,
          stepCount: updated.steps.length,
        });
        const storedStep = updated.steps.find((s) => s.stepId === step.stepId);
        const gone = (rewritten ? stored.equations : [])
          .map(({ label }) => label ?? "")
          .filter(
            (label) =>
              !storedStep?.equations.some((one) => one.label === label),
          );
        const mentionedIn = mentionsOf(updated, gone);
        const failedRuns = (storedStep?.hydratedRuns ?? [])
          .filter((run) => run.status === "error")
          .map((run) => run.runId);
        return textReply({
          ok: true,
          report_id: updated.reportId,
          step_id: step.stepId,
          step_count: updated.steps.length,
          hydrated_runs: storedStep?.hydratedRuns?.length ?? 0,
          hydrated_figures: storedStep?.figures?.length ?? 0,
          ...(failedRuns.length > 0 ? { failed_runs: failedRuns } : {}),
          ...(rewritten
            ? {
                rewritten_note: [
                  `${stepId} is a step of an earlier message and was written anew with its new derivation_markdown.`,
                  leftOut.length > 0 &&
                    `It keeps its old ${leftOut.join(" and ")}.`,
                  lost.length > 0 &&
                    `It no longer has the old ${lost.join(", ")}; give again what still holds.`,
                  mentionedIn.length > 0 &&
                    `Its equations ${gone.join(", ")} are gone, but ${mentionedIn.join(", ")} still refer to them.`,
                ]
                  .filter(Boolean)
                  .join(" "),
              }
            : {}),
          ...citations.note,
        });
      }

      if (name === "sci_report_finalize") {
        const citations = await checkCitations(
          records(args.independent_checks).map((c) => c.run_id),
          records([args.candidate_method_card]).flatMap((card) =>
            list(card.anchor_block_ids),
          ),
          signal,
        );
        const open = findReport({});
        const existing = openReport(args);
        const finalAnswerBullets = (args.final_answer_bullets as unknown[])
          .map(String)
          .filter((bullet) => bullet.trim());
        if (finalAnswerBullets.length === 0)
          throw new Error(
            "Nothing was stored. final_answer_bullets must contain the final answer.",
          );
        const finalFormulaLatex =
          (typeof args.final_formula_latex === "string" &&
            bareFormula(args.final_formula_latex)) ||
          undefined;

        // A report has one answer, also after a later message.
        const before =
          existing.reportId === ctx.continued?.before.reportId
            ? ctx.continued.before
            : undefined;
        const followUp = existing.followUps?.at(-1);
        const replacesEarlier =
          before !== undefined &&
          before.summary.finalAnswerBullets.length > 0 &&
          !followUp?.finalized;

        const independentChecks: SciReportIndependentCheck[] | undefined =
          Array.isArray(args.independent_checks)
            ? (args.independent_checks as Array<Record<string, unknown>>)
                .filter(
                  (c) =>
                    typeof c?.kind === "string" &&
                    typeof c?.detail === "string",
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
            : undefined;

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
            : undefined;

        // What the call leaves out stays as it is.
        const given: Partial<SciSolveReport["summary"]> = {
          finalAnswerBullets,
          ...(finalFormulaLatex || replacesEarlier
            ? { finalFormulaLatex }
            : {}),
          ...(independentChecks ? { independentChecks } : {}),
          ...(Array.isArray(args.failed_routes)
            ? { failedRoutes: args.failed_routes.map(String).filter(Boolean) }
            : {}),
          ...(Array.isArray(args.open_questions)
            ? { openQuestions: args.open_questions.map(String).filter(Boolean) }
            : {}),
          ...(candidateMethodCard ? { candidateMethodCard } : {}),
        };
        const own = before ? { ...answerOfThisRun, ...given } : given;
        const old = existing.summary;
        const hydrated = hydrateReportRuns(ctx.projectRoot, {
          ...existing,
          status: "completed",
          uncheckedBlockIds: citations.uncheckedOf(existing),
          ...(followUp
            ? {
                followUps: [
                  ...(existing.followUps ?? []).slice(0, -1),
                  {
                    ...followUp,
                    ...(before && { answer: undefined }),
                    finalized: true,
                  },
                ],
              }
            : {}),
          summary: {
            ...old,
            ...given,
            // A later message may bring another card, which nobody has promoted yet.
            promotedCardId:
              !candidateMethodCard ||
              JSON.stringify(candidateMethodCard) ===
                JSON.stringify(old.candidateMethodCard)
                ? old.promotedCardId
                : undefined,
          },
        });
        const saved = saveSciReport(ctx.projectRoot, hydrated);
        if (before) answerOfThisRun = own;
        // Another report can be finalized while one is written.
        if (open && open.status !== "grounding")
          openReport({ report_id: open.reportId });
        ctx.onEvent?.("sci.report.updated", {
          reportId: saved.reportId,
          status: saved.status,
          title: saved.title,
          stepCount: saved.steps.length,
        });
        const { summary } = saved;
        const stays = Object.entries({
          final_formula_latex: summary.finalFormulaLatex,
          independent_checks: summary.independentChecks.length,
          failed_routes: summary.failedRoutes.length,
          open_questions: summary.openQuestions.length,
          candidate_method_card: summary.candidateMethodCard,
        }).flatMap(([name, has]) => (has && args[name] == null ? [name] : []));
        const gone = Object.entries({
          independent_checks: [
            old.independentChecks,
            summary.independentChecks,
          ],
          failed_routes: [old.failedRoutes, summary.failedRoutes],
          open_questions: [old.openQuestions, summary.openQuestions],
        }).flatMap(([name, [earlier = [], now = []]]) => {
          const text = (item: string | SciReportIndependentCheck) =>
            typeof item === "string" ? item : `${item.kind}\n${item.detail}`;
          const kept = new Set(now.map(text));
          return earlier.some((item) => !kept.has(text(item))) ? [name] : [];
        });
        return textReply({
          ok: true,
          report_id: saved.reportId,
          status: saved.status,
          step_count: saved.steps.length,
          ...(saved.steps.length === 0
            ? {
                note: "The report has no steps yet: add the derivation with sci_report_upsert_step.",
              }
            : {}),
          figure_count: saved.steps.reduce(
            (n, s) => n + (s.figures?.length ?? 0),
            0,
          ),
          has_candidate_method_card: Boolean(summary.candidateMethodCard),
          ...(old.finalAnswerBullets.length > 0
            ? {
                answer_note: [
                  `final_answer_bullets replaced the earlier answer of the report.${replacesEarlier ? " If they answer only the last message, repeat the call with the answer to the whole problem." : ""}`,
                  old.finalFormulaLatex &&
                    !summary.finalFormulaLatex &&
                    "It has no final_formula_latex now, because the call gave none.",
                  stays.length > 0 &&
                    `It still has the earlier ${stays.join(", ")}, which the call left out: give them anew if they no longer hold ([] empties a list).`,
                  gone.length > 0 &&
                    `Some of the earlier ${gone.join(", ")} are gone; if they still hold, repeat the call with them as well.`,
                ]
                  .filter(Boolean)
                  .join(" "),
              }
            : {}),
          ...citations.note,
        });
      }

      throw new Error(`Unknown scientific tool: ${name}`);
    },
  };

  return {
    async listTools() {
      return declared;
    },
    async callTool(name, given, signal) {
      const spec = ALL_SCI_TOOL_SPECS.find((tool) => tool.name === name);
      if (!spec || !allowedSet.has(name)) {
        throw new Error(
          `Scientific tool '${name}' is not enabled in tier '${ctx.tier}'`,
        );
      }
      // The kernel and the report would create a folder that has disappeared anew, empty.
      requireProjectFolder(
        ctx.projectRoot,
        ctx.store?.getSettings().language ?? "en-US",
      );
      const problems: string[] = [];
      const ignored: string[] = [];
      const args = namedArguments(spec.parameters, given, problems, ignored);
      if (isReportTool(name) && problems.length > 0)
        throw new Error(
          `Nothing was stored. Repeat ${name} with the accepted parameters. ${problems.join(". ")}.`,
        );
      const reply = await tools.callTool(name, args, signal);
      if (ignored.length === 0) return reply;
      const note = {
        ignored_parameters: `${name} has no parameter ${ignored.join(", ")} (accepted: ${Object.keys(spec.parameters.properties ?? {}).join(", ")})`,
      };
      const [first, ...rest] = reply.content;
      return {
        ...reply,
        content: [
          {
            ...first,
            text: JSON.stringify({
              ...note,
              ...JSON.parse(String(first?.text)),
            }),
          },
          ...rest,
        ],
        structuredContent: { ...note, ...(reply.structuredContent as object) },
      };
    },
  };
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function records(value: unknown): Array<Record<string, unknown>> {
  return list(value).filter(
    (item): item is Record<string, unknown> =>
      Boolean(item) && typeof item === "object",
  );
}

function isReportTool(name: string): boolean {
  return name.startsWith("sci_report_");
}

/**
 * The parameters as the model gets them. The Engine checks "required" before the Host sees a
 * call, so a call with the wrong names would only learn which names are missing. The Host checks
 * it instead and names the wrong ones, too.
 */
function withoutRequired({ required = [], ...schema }: ParameterSchema) {
  const relaxed: ParameterSchema = { ...schema };
  if (schema.items) relaxed.items = withoutRequired(schema.items);
  if (schema.properties)
    relaxed.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([name, property]) => [
        name,
        {
          ...withoutRequired(property),
          ...(required.includes(name)
            ? {
                description: ["Required.", property.description]
                  .filter(Boolean)
                  .join(" "),
              }
            : {}),
        },
      ]),
    );
  return relaxed;
}

/** Why a value is not what its schema asks for. The Engine checks this only under the names of the schema. */
function typeProblem(schema: ParameterSchema, value: unknown) {
  const { type, enum: choices } = schema;
  const fits =
    type === "array"
      ? Array.isArray(value)
      : type === "object"
        ? typeof value === "object" && !Array.isArray(value)
        : type === "integer"
          ? Number.isInteger(value)
          : typeof type !== "string" || typeof value === type;
  if (!fits)
    return `must be ${/^[aio]/.test(String(type)) ? "an" : "a"} ${type}`;
  if (Array.isArray(choices) && !choices.includes(value))
    return `must be one of ${choices.join(", ")}`;
  return undefined;
}

/**
 * The arguments under the names of the schema. A model also writes them in camelCase, as the
 * stored report has them. Unknown ones stay as they are and are listed in ignored; problems says
 * which values have the wrong type and, for each object, what is unknown, missing and accepted.
 */
function namedArguments<T>(
  schema: ParameterSchema,
  value: T,
  problems: string[],
  ignored: string[],
  place = "",
): T {
  // As the Engine does under the names of the schema.
  if (
    schema.type === "string" &&
    (typeof value === "number" || typeof value === "boolean")
  )
    return String(value) as T;
  const wrong = value == null ? undefined : typeProblem(schema, value);
  if (wrong) {
    problems.push(`${place}: ${wrong}`);
    return value;
  }
  if (Array.isArray(value) && schema.items) {
    const { items } = schema;
    return value.map((item, index) =>
      namedArguments(items, item, problems, ignored, `${place}[${index}]`),
    ) as T;
  }
  const { properties, required = [] } = schema;
  if (!properties || !value || typeof value !== "object") return value;
  const named: Record<string, unknown> = {};
  const unknown: string[] = [];
  const position = problems.length;
  for (const [given, item] of Object.entries(value)) {
    const snakeCase = given.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    const name = Object.hasOwn(properties, given) ? given : snakeCase;
    const property = Object.hasOwn(properties, name)
      ? properties[name]
      : undefined;
    const path = place ? `${place}.${name}` : name;
    if (property && !Object.hasOwn(named, name)) {
      named[name] = namedArguments(property, item, problems, ignored, path);
    } else {
      named[given] = item;
      unknown.push(given);
      ignored.push(place ? `${place}.${given}` : given);
    }
  }
  const missing = required.filter((name) => named[name] == null);
  if (unknown.length > 0 || missing.length > 0)
    problems.splice(
      position,
      0,
      [
        place && `In ${place}`,
        unknown.length > 0 && `unknown: ${unknown.join(", ")}`,
        missing.length > 0 && `missing: ${missing.join(", ")}`,
        `accepted: ${Object.keys(properties).join(", ")}`,
      ]
        .filter(Boolean)
        .join("; "),
    );
  return named as T;
}

/** The folders whose files a radar scan may read. */
function radarRoots(ctx: SciToolContext): string[] {
  return [ctx.projectRoot, ...(ctx.externalLiteratureRoots ?? [])];
}

/** The file of a radar entry, which only says where it lies in its library or literature folder. */
function radarSource(ctx: SciToolContext, entryPath: string): string {
  const relative = entryPath.replace(/^ext:/, "");
  return (
    [...radarRoots(ctx), ctx.globalKbRoot ?? ctx.projectRoot]
      .map((root) => path.join(root, relative))
      .find((file) => fs.existsSync(file)) ?? relative
  );
}

/** The part of a list the model asked for, small enough for its context. */
function listPage(
  args: Record<string, unknown>,
  defaultLimit: number,
  maxLimit: number,
) {
  return {
    limit: Math.min(Math.max(Number(args.limit) || defaultLimit, 1), maxLimit),
    offset: Math.max(Number(args.offset) || 0, 0),
  };
}

function nextOffset(page: { limit: number; offset: number }, total: number) {
  const next = page.offset + page.limit;
  return next < total ? { next_offset: next } : {};
}

/** The given fields of an item, as far as they say something. */
function pick<T extends object>(item: T, keys: readonly (keyof T)[]) {
  return Object.fromEntries(
    keys.flatMap((key) => (item[key] == null ? [] : [[key, item[key]]])),
  );
}

function compactCard(card: SciMethodCard) {
  const anchors = card.anchor_block_ids ?? [];
  return {
    ...pick(card, [
      "card_id",
      "title",
      "document_id",
      "section_title",
      "doc_role",
      "origin_kind",
      "kb_scope",
      "mathematical_form",
      "core_obstacle",
      "transformation_effect",
      "validity_regime",
      "context_domains",
      "math_branches",
      "techniques",
    ]),
    anchor_block_ids: anchors.slice(0, 5),
    anchor_count: anchors.length,
  };
}

interface SectionRecord {
  document_id: string;
  kb_scope: string;
  section_title: string;
  page_start?: number | null;
  page_end?: number | null;
  line_start?: number | null;
  line_end?: number | null;
  parse_quality?: string;
  child_block_ids: string[];
}

interface SectionPage {
  sections: SectionRecord[];
  conventions: Record<string, unknown>;
  total_documents: number;
}

/** The sections by document, each with its first blocks instead of all of them. */
function outlines(
  sections: SectionRecord[],
  conventions: Record<string, unknown>,
) {
  interface Outline {
    document_id: string;
    kb_scope: string;
    conventions: unknown;
    sections: unknown[];
  }
  const documents = new Map<string, Outline>();
  for (const section of sections) {
    const { document_id, kb_scope } = section;
    const key = `${kb_scope}:${document_id}`;
    const outline: Outline = documents.get(key) ?? {
      document_id,
      kb_scope,
      conventions: conventions[document_id],
      sections: [],
    };
    outline.sections.push({
      ...pick(section, [
        "section_title",
        "page_start",
        "page_end",
        "line_start",
        "line_end",
        "parse_quality",
      ]),
      block_ids: section.child_block_ids.slice(0, 3),
      block_count: section.child_block_ids.length,
    });
    documents.set(key, outline);
  }
  return [...documents.values()];
}

function isComputation(kind: SciJobRecord["kind"]): boolean {
  return kind === "compute" || kind === "plot" || kind === "run_script";
}

/** A job, with the figures of its computation or with the gist of what a library task did. */
function jobReply(job: SciJobRecord) {
  if (job.status === "queued" || job.status === "running")
    return textReply({
      ...job,
      note: job.cancel_requested
        ? "Ends at its next safe point and keeps what it has finished."
        : "Goes on in the background. Continue with other work and look it up later with sci_job_status(job_id).",
    });
  if (!job.result)
    return {
      ...textReply(job),
      ...(job.status === "failed" ? { isError: true } : {}),
    };
  if (isComputation(job.kind)) return mediaAwareReply(job.result, job);
  const result: Record<string, unknown> = { ...job.result };
  for (const [key, value] of Object.entries(result)) {
    if (!Array.isArray(value)) continue;
    // The lists of the kernel are incomplete if they are long, its counts are not.
    result[`${key}_count`] ??= value.length;
    result[key] = value.slice(0, 10);
  }
  // sci_cards lists the cards that were extracted.
  delete result.cards;
  return textReply({ ...job, result });
}

function textReply(
  payload: unknown,
  text = JSON.stringify(payload, null, 2),
): ToolReply {
  return { content: [{ type: "text", text }], structuredContent: payload };
}

/** The result of a computation, or the job that has it, with its figures as images. */
function mediaAwareReply(
  { preview_png_base64, image_previews, ...result }: Record<string, unknown>,
  job?: SciJobRecord,
) {
  const payload = job ? { ...job, result } : result;
  let text = JSON.stringify(payload);
  if (text.length > MAX_COMPUTATION_CHARS)
    text = JSON.stringify(payload, (key, value) =>
      key === "plot_spec" || key === "plot_specs"
        ? "Left out because of its size, the run archive has it (runs/<run_id>.json)"
        : value,
    );
  const reply = textReply(payload, text);
  if (result.status === "error") reply.isError = true;
  const figures = [
    { base64: preview_png_base64, mime_type: "image/png" },
    ...(Array.isArray(image_previews) ? image_previews.slice(0, 3) : []),
  ] as Array<{ mime_type?: string; base64?: unknown }>;
  let left = MAX_IMAGE_CHARS_PER_REPLY;
  for (const { base64, mime_type } of figures) {
    if (typeof base64 !== "string" || !base64 || base64.length > left) continue;
    left -= base64.length;
    reply.content.push({
      type: "image",
      data: base64,
      mimeType: mime_type || "image/png",
    });
  }
  return reply;
}
