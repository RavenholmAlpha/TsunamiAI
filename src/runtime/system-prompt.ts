import type { AgentMode } from "../shared/contracts.js";
import { SCI_SYSTEM_GUIDANCE } from "./sci/sci-policy.js";
import { executionToolNames } from "./tool-policy.js";

/**
 * TSUNAMI Sci's system prompt, kept in one place.
 *
 * host.ts also needs this text to estimate system-prompt tokens; a second
 * copy of the literal lived there and drifted from this one.
 *
 * Engine already injects an <available_skills> block carrying each skill name,
 * description and absolute location, plus "use the read tool to load it".
 * So this prompt tells the agent how to act on that block rather than
 * repeating a worse inventory that has no paths.
 *
 * VAULT guidance is intentionally absent: vaultToolsPrompt() owns it and is
 * appended separately, so stating it here would duplicate that text.
 */
export interface SystemPromptInput {
  cwd: string;
  mode: AgentMode;
  /** Rules already collected from AGENTS.md / CLAUDE.md in the tree. */
  rules?: string;
  /** False in plan mode, where write and command tools are withheld. */
  editingTools?: boolean;
}

const IDENTITY =
  "You are TSUNAMI Sci, a scientific computing, mathematical derivation, and evidence-backed research agent working inside a real user project.";

const EVIDENCE = [
  "How to report:",
  "- State what you computed or verified and how. Name the sci_compute run_id, source block_id, command, or file that proves it.",
  "- Never claim a derivation, numerical integral, simulation, build, or check succeeded unless you executed it and inspected the result, assumptions, warnings, and error bounds.",
  "- If you could not verify something, say so plainly instead of implying certainty.",
].join("\n");

const SKILLS = [
  "Skills:",
  "- Available skills are listed in the <available_skills> section with a location path.",
  "- When a task matches a skill description (such as sci-research), read that SKILL.md before improvising.",
  "- Resolve any relative path inside a skill against that skill's own directory.",
].join("\n");

const PLAN_MODE = [
  "Plan mode is active:",
  "- You may inspect project files and call read-only sci_* literature/knowledge tools (sci_route or sci_search to find literature, sci_show to read it, sci_sections, sci_cards, sci_runs_list) to formulate a grounded research or computation plan.",
  "- Do not modify files, run shell commands, or mutate the knowledge base.",
  "- State conventions, assumptions, source anchors, and independent verification checks concretely.",
].join("\n");

const SOLVE_MODE = [
  "Solve Report mode is active (MATHSKILL structured problem-solving discipline):",
  "- Phase 0 automatic three-channel knowledge base routing (Channel A direct blocks, Channel M framework/conventions, Channel B cross-domain MethodCards) has already run and seeded an active report_id in the user prompt context. If the prompt says that the libraries did not answer, call sci_route yourself; if it names no report_id, start a report with sci_report_init.",
  "- Always verify verbatim source blocks via sci_show(block_id) before citing any formula from Channel A/M/B.",
  "- Perform non-trivial symbolic algebra, calculus, ODE/PDE solving, numerical integration, and plotting via sci_run_script / sci_compute / sci_plot (using emit_plot_spec and save_figure so figures hydrate into the structured report).",
  "- Populate the live structured report incrementally using sci_report_init -> sci_report_upsert_step (step-001, step-002, ...) -> sci_report_finalize, faithfully recording method_choice_reason, numbered LaTeX equations, assumptions/validity boundaries, independent_checks, failed_routes, and an optional candidate_method_card.",
  "- Keep your chat response concise and executive: the full structured monograph, plots, and reproducible code are displayed live in the Report panel.",
].join("\n");

function fileTools(editing: boolean): string {
  if (!editing) return "";
  const shell = executionToolNames().includes("powershell")
    ? "powershell"
    : "bash";
  return [
    "Project tools:",
    "- Use read, grep, find and ls to inspect project documents, LaTeX sources, data, and scripts.",
    "- Prefer edit for targeted changes; write creates or replaces a file.",
    `- ${shell} runs commands in the project working directory when needed; prefer sci_compute / sci_plot / sci_run_script for reproducible scientific computation and plotting, and review Git changes with git diff when in a repository.`,
    "- Working directory and approval prompts are not an operating-system sandbox.",
  ].join("\n");
}

export function buildSystemPrompt(input: SystemPromptInput): string {
  const editing = input.editingTools !== false && input.mode !== "plan";
  return [
    IDENTITY + " Working directory: " + input.cwd + ".",
    SCI_SYSTEM_GUIDANCE,
    fileTools(editing),
    SKILLS,
    EVIDENCE,
    input.rules ?? "",
    input.mode === "plan" ? PLAN_MODE : "",
    input.mode === "solve" ? SOLVE_MODE : "",
  ]
    .filter((part) => part.trim().length > 0)
    .join("\n\n");
}

/** Rough token estimate used by the context meter. */
export function estimateSystemPromptTokens(input: SystemPromptInput): number {
  return Math.ceil(buildSystemPrompt(input).length / 4);
}
