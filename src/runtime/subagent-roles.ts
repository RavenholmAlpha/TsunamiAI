import fs from "node:fs";
import path from "node:path";
import { READ_ONLY_TOOL_NAMES } from "./engine-adapter.js";

/**
 * A kind of sub-agent the model may launch. Roles are data: builtins ship
 * here, users add Markdown files with frontmatter, like other harnesses.
 */
export interface SubagentRole {
  name: string;
  description: string;
  /** Tool allowlist; undefined leaves the role's defaults in place. */
  tools?: string[];
  /** Provider id to run this role on instead of the default. */
  model?: string;
  /** shared: parent's cwd, read-only. worktree: own git worktree. */
  isolation: "shared" | "worktree";
  readOnly: boolean;
  canSpawn: boolean;
  /** Role guidance placed before the task prompt. */
  instructions: string;
}

export const BUILTIN_ROLES: Record<string, SubagentRole> = {
  explore: {
    name: "explore",
    description:
      "Read-only agent for searching and understanding code. Returns findings, never edits.",
    isolation: "shared",
    readOnly: true,
    canSpawn: false,
    instructions:
      "You are a read-only research sub-agent. Investigate and report concise, concrete findings with file paths. Do not modify anything.",
  },
  "general-purpose": {
    name: "general-purpose",
    description:
      "Agent for multi-step tasks that may edit code. Works in its own git worktree; its changes must be merged back.",
    isolation: "worktree",
    readOnly: false,
    canSpawn: true,
    instructions:
      "You are a sub-agent working in your own git worktree. Complete the task, verify it, and finish with a short summary of what you changed.",
  },
};

export function parseRoleFile(text: string, file: string): SubagentRole {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) throw new Error(`Agent role ${file} has no frontmatter`);
  const fields = new Map<string, string>();
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const index = line.indexOf(":");
    if (index > 0)
      fields.set(line.slice(0, index).trim(), line.slice(index + 1).trim());
  }
  const name = fields.get("name");
  if (!name || !/^[a-z0-9][a-z0-9-]*$/.test(name))
    throw new Error(`Agent role ${file} needs a lowercase name`);
  const description = fields.get("description");
  if (!description) throw new Error(`Agent role ${file} needs a description`);
  const tools = fields
    .get("tools")
    ?.split(",")
    .map((tool) => tool.trim())
    .filter(Boolean);
  const isolation = fields.get("isolation") ?? "worktree";
  if (isolation !== "shared" && isolation !== "worktree")
    throw new Error(`Agent role ${file} has invalid isolation ${isolation}`);
  const readOnlyNames: readonly string[] = READ_ONLY_TOOL_NAMES;
  const readOnly =
    isolation === "shared" &&
    (tools ?? []).every((tool) => readOnlyNames.includes(tool));
  // A shared role with write tools would edit the parent's working tree.
  if (isolation === "shared" && !readOnly)
    throw new Error(
      `Agent role ${file}: shared isolation only allows read-only tools`,
    );
  const model = fields.get("model");
  return {
    name,
    description,
    ...(tools ? { tools } : {}),
    ...(model ? { model } : {}),
    isolation,
    readOnly,
    canSpawn: !readOnly,
    instructions: text.slice(match[0].length).trim(),
  };
}

function readRoleDir(dir: string, into: Map<string, SubagentRole>): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .sort()) {
    const file = path.join(dir, entry);
    const role = parseRoleFile(fs.readFileSync(file, "utf8"), file);
    into.set(role.name, role);
  }
}

/** Builtins, then user roles, then project roles; later sources win. */
export function loadRoles(
  projectRoot: string,
  dataDir: string,
): Map<string, SubagentRole> {
  const roles = new Map(Object.entries(BUILTIN_ROLES));
  readRoleDir(path.join(dataDir, "agents"), roles);
  readRoleDir(path.join(projectRoot, ".tsunami", "agents"), roles);
  return roles;
}
