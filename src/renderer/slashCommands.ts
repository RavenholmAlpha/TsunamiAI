import {
  AGENT_MODES,
  type AgentMode,
  type Language,
} from "../shared/contracts.js";

/**
 * Slash command registry and matching rules for the composer.
 *
 * Kept free of React and DOM so the matching behaviour can be unit tested
 * directly; the composer only renders what these helpers return.
 */

export type SlashCommandGroup = "mode" | "permission" | "action" | "navigate";

export interface SlashCommand {
  /** Stable identifier the composer switches on to run the action. */
  id: string;
  /** The token the user types, without the leading slash. */
  name: string;
  /** Extra tokens that also match this command. */
  aliases?: string[];
  label: Record<Language, string>;
  group: SlashCommandGroup;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  {
    id: "goal",
    name: "goal",
    label: { "zh-CN": "创建目标", "en-US": "Create a goal" },
    group: "action",
  },
  {
    id: "swarm",
    name: "swarm",
    aliases: ["team", "aitl"],
    label: {
      "zh-CN": "启动 3-Tier AITL 多组蜂群编排",
      "en-US": "Launch 3-Tier AITL multi-team swarm",
    },
    group: "action",
  },
  {
    id: "plan",
    name: "plan",
    label: { "zh-CN": "切换到计划模式", "en-US": "Switch to plan mode" },
    group: "mode",
  },
  {
    id: "execute",
    name: "execute",
    aliases: ["run"],
    label: { "zh-CN": "切换到执行模式", "en-US": "Switch to execute mode" },
    group: "mode",
  },
  {
    id: "solve",
    name: "solve",
    aliases: ["report"],
    label: {
      "zh-CN": "切换到解题报告模式",
      "en-US": "Switch to Solve Report mode",
    },
    group: "mode",
  },
  {
    id: "attach",
    name: "attach",
    aliases: ["file"],
    label: { "zh-CN": "添加附件", "en-US": "Attach a file" },
    group: "action",
  },
  {
    id: "context",
    name: "context",
    label: { "zh-CN": "查看上下文用量", "en-US": "Show context usage" },
    group: "action",
  },
  {
    id: "reset-context",
    name: "reset-context",
    aliases: ["resetsmooth"],
    label: { "zh-CN": "重置 Smooth 上下文", "en-US": "Reset smooth context" },
    group: "action",
  },
  {
    id: "ask",
    name: "ask",
    label: { "zh-CN": "权限：每次询问", "en-US": "Permission: ask every time" },
    group: "permission",
  },
  {
    id: "auto",
    name: "auto",
    label: { "zh-CN": "权限：自动", "en-US": "Permission: auto" },
    group: "permission",
  },
  {
    id: "full",
    name: "full",
    label: { "zh-CN": "权限：完全", "en-US": "Permission: full" },
    group: "permission",
  },
  {
    id: "yolo",
    name: "yolo",
    label: {
      "zh-CN": "权限：YOLO（免确认）",
      "en-US": "Permission: YOLO (auto-approve)",
    },
    group: "permission",
  },
  {
    id: "settings",
    name: "settings",
    label: { "zh-CN": "打开设置", "en-US": "Open settings" },
    group: "navigate",
  },
  {
    id: "skills",
    name: "skills",
    label: { "zh-CN": "打开 Skills", "en-US": "Open skills" },
    group: "navigate",
  },
  {
    id: "mcp",
    name: "mcp",
    label: { "zh-CN": "打开 MCP 服务器", "en-US": "Open MCP servers" },
    group: "navigate",
  },
  {
    id: "memory",
    name: "memory",
    label: { "zh-CN": "打开记忆", "en-US": "Open memory" },
    group: "navigate",
  },
  {
    id: "stats",
    name: "stats",
    label: { "zh-CN": "打开运行统计", "en-US": "Open runtime stats" },
    group: "navigate",
  },
  {
    id: "plugins",
    name: "plugins",
    label: { "zh-CN": "打开插件", "en-US": "Open plugins" },
    group: "navigate",
  },
  {
    id: "literature",
    name: "literature",
    aliases: ["route", "lit", "papers"],
    label: {
      "zh-CN": "打开文献库与三通道路由",
      "en-US": "Open literature & 3-channel router",
    },
    group: "action",
  },
  {
    id: "compute",
    name: "compute",
    aliases: ["plot", "calc", "sweep"],
    label: {
      "zh-CN": "打开科学计算与绘图台",
      "en-US": "Open scientific compute & plotting",
    },
    group: "action",
  },
  {
    id: "reviews",
    name: "reviews",
    aliases: ["signoff", "verify", "review"],
    label: {
      "zh-CN": "打开人工核查签核台",
      "en-US": "Open human verification sign-off",
    },
    group: "action",
  },
  {
    id: "ingest",
    name: "ingest",
    aliases: ["import-paper", "snapshot"],
    label: {
      "zh-CN": "导入文献不可变快照 (L1)",
      "en-US": "Ingest immutable literature snapshot (L1)",
    },
    group: "action",
  },
  {
    id: "radar",
    name: "radar",
    aliases: ["scan"],
    label: {
      "zh-CN": "扫描只读文献雷达 (L0)",
      "en-US": "Scan read-only literature radar (L0)",
    },
    group: "action",
  },
  {
    id: "automations",
    name: "automations",
    aliases: ["schedule", "schedules"],
    label: { "zh-CN": "打开定时任务", "en-US": "Open automations" },
    group: "navigate",
  },
];

/**
 * Return the command token being typed, or undefined when the menu should stay
 * closed. The menu is only offered for a leading slash on a single token: once
 * the user types whitespace the command has been chosen and the rest of the
 * line belongs to the prompt.
 */
export function parseSlashQuery(input: string): string | undefined {
  if (!input.startsWith("/")) return undefined;
  const rest = input.slice(1);
  if (/\s/.test(rest)) return undefined;
  return rest;
}

/**
 * A mode command with its prompt behind it: "/solve <question>" is the question in Solve mode.
 * The other commands take no text, so a line that starts with one of them is a normal prompt.
 */
export function parseModePrompt(
  input: string,
): { mode: AgentMode; prompt: string } | undefined {
  // The name ends at a space or, as in "/solve求解", at the first character that is not ASCII.
  const [, name, prompt] =
    /^\/([a-z-]+)(?![!-~])\s*([\s\S]+)$/i.exec(input.trim()) ?? [];
  if (!name || !prompt) return undefined;
  const command = SLASH_COMMANDS.find((item) =>
    [item.name, ...(item.aliases ?? [])].includes(name.toLowerCase()),
  );
  const mode = AGENT_MODES.find((item) => item === command?.id);
  return mode && { mode, prompt };
}

/**
 * Parse an explicit `/swarm <objective>` (or `/team` / `/aitl`) invocation so
 * users can kick off 3-Tier AITL directly from the composer while leaving
 * Plan / Execute / single-question Solve untouched.
 */
export function parseSwarmPrompt(
  input: string,
): { objective: string; domain?: "code" | "sci" } | undefined {
  const trimmed = input.trim();
  const match = /^\/(swarm|team|aitl)(?![!-~])\s*([\s\S]*)$/i.exec(trimmed);
  if (!match) return undefined;
  const rest = (match[2] ?? "").trim();
  if (!rest) return { objective: "" };
  const sciHint = /^--sci\b\s*/i.test(rest);
  const codeHint = /^--code\b\s*/i.test(rest);
  const objective = rest.replace(/^--(?:sci|code)\b\s*/i, "").trim();
  return {
    objective,
    ...(sciHint ? { domain: "sci" } : codeHint ? { domain: "code" } : {}),
  };
}

/** Does every character of query appear in order inside value? */
function isSubsequence(value: string, query: string): boolean {
  let index = 0;
  for (const char of value) {
    if (char === query[index]) index += 1;
    if (index === query.length) return true;
  }
  return query.length === 0;
}

function scoreCommand(
  command: SlashCommand,
  query: string,
  language?: Language,
): number {
  if (!query) return 0;
  const tokens = [command.name, ...(command.aliases ?? [])];
  let best = Number.POSITIVE_INFINITY;
  for (const [position, token] of tokens.entries()) {
    // A name prefix is the strongest signal, so "/go" resolves to "goal"
    // rather than to a command that merely contains those letters.
    if (token.startsWith(query)) best = Math.min(best, position === 0 ? 0 : 1);
    else if (token.includes(query)) best = Math.min(best, 2);
    else if (isSubsequence(token, query)) best = Math.min(best, 3);
  }
  const labels = language
    ? [
        command.label[language],
        command.label[language === "zh-CN" ? "en-US" : "zh-CN"],
      ]
    : [command.label["zh-CN"], command.label["en-US"]];
  for (const [position, rawLabel] of labels.entries()) {
    const label = rawLabel.toLowerCase();
    if (label.includes(query)) {
      best = Math.min(best, position === 0 ? 4 : 5);
    }
  }
  return best;
}

/**
 * Rank the commands that match query. Ordering is fully deterministic so the
 * highlighted entry never shifts between renders for the same input.
 */
export function filterSlashCommands(
  query: string,
  commands: readonly SlashCommand[] = SLASH_COMMANDS,
  language?: Language,
): SlashCommand[] {
  const normalized = query.trim().toLowerCase();
  return commands
    .map((command) => ({
      command,
      score: scoreCommand(command, normalized, language),
    }))
    .filter((entry) => Number.isFinite(entry.score))
    .sort(
      (left, right) =>
        left.score - right.score ||
        left.command.name.length - right.command.name.length ||
        left.command.name.localeCompare(right.command.name),
    )
    .map((entry) => entry.command);
}

/** Text that replaces the composer input when a command is tab-completed. */
export function completeSlashInput(command: SlashCommand): string {
  return `/${command.name}`;
}
