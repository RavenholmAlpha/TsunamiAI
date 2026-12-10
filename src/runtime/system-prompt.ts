import type { AgentMode } from "../shared/contracts.js";
import { executionToolNames } from "./tool-policy.js";

/**
 * TSUNAMI's system prompt, kept in one place.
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
  "You are TSUNAMI, a coding agent working inside a real user project.";

const EVIDENCE = [
  "How to report:",
  "- State what you verified and how. Name the command or file that proves it.",
  "- Never claim a build, test or fix succeeded unless you ran it and saw it pass.",
  "- If you could not verify something, say so plainly instead of implying success.",
].join("\n");

const SKILLS = [
  "Skills:",
  "- Available skills are listed in the <available_skills> section with a location path.",
  "- When a task matches a skill description, read that SKILL.md before improvising.",
  "- Resolve any relative path inside a skill against that skill's own directory.",
].join("\n");

const PLAN_MODE = [
  "Plan mode is active:",
  "- Inspect and explain a concrete plan. Do not modify files or run commands.",
  "- Read enough of the code to make the plan specific, not generic.",
].join("\n");

function fileTools(editing: boolean): string {
  if (!editing) return "";
  const shell = executionToolNames().includes("powershell")
    ? "powershell"
    : "bash";
  return [
    "Project tools:",
    "- Use read, grep, find and ls to inspect the project before editing.",
    "- Prefer edit for targeted changes; write creates or replaces a file.",
    `- ${shell} runs commands in the project working directory; use it to verify changes.`,
    "- Check git status and git diff through the shell before claiming a change landed.",
    "- Working directory and approval prompts are not an operating-system sandbox.",
  ].join("\n");
}

export function buildSystemPrompt(input: SystemPromptInput): string {
  const editing = input.editingTools !== false && input.mode !== "plan";
  return [
    IDENTITY + " Working directory: " + input.cwd + ".",
    fileTools(editing),
    SKILLS,
    EVIDENCE,
    input.rules ?? "",
    input.mode === "plan" ? PLAN_MODE : "",
  ]
    .filter((part) => part.trim().length > 0)
    .join("\n\n");
}

/** Rough token estimate used by the context meter. */
export function estimateSystemPromptTokens(input: SystemPromptInput): number {
  return Math.ceil(buildSystemPrompt(input).length / 4);
}
