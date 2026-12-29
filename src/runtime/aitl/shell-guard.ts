import fs from "node:fs";
import path from "node:path";
import { matchesAnyPattern, normalizeLeasePath } from "./path-lease.js";

/**
 * Dual-platform (Windows PowerShell + macOS/POSIX Bash) L0 shell write
 * side-channel guard for AITL.
 *
 * Prevents leased Workers (and read-only Chief / Team Lead supervisors) from
 * bypassing L0 file-lease boundaries via shell redirections, inline file-mutating
 * cmdlets/utilities, destructive git commands, or inline python/node write snippets.
 */

export interface ShellGuardVerdict {
  allowed: boolean;
  reason?: string;
  matchedRule?: string;
}

interface ShellRule {
  id: string;
  pattern: RegExp;
  reason: string;
  /** When true, evaluate against raw command text (including inside quotes). */
  raw?: boolean;
}

/**
 * Strip single- and double-quoted string bodies into empty placeholders (`''` / `""`)
 * so comparisons like `python -c "assert x > 0"` do not trigger unquoted shell
 * redirection false positives, while keeping argument token positions intact
 * (e.g. `git -C "my dir" reset --hard` -> `git -C "" reset --hard`).
 */
export function stripShellQuotedStrings(command: string): string {
  let out = "";
  let i = 0;
  while (i < command.length) {
    const ch = command[i]!;
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += quote;
      i += 1;
      while (i < command.length) {
        const cur = command[i]!;
        if (
          quote === '"' &&
          (cur === "\\" || cur === "`") &&
          i + 1 < command.length
        ) {
          i += 2;
          continue;
        }
        if (cur === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      out += quote;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

const NESTED_SHELL_RE =
  /\b(?:sh|bash|zsh|dash|ksh|pwsh|powershell|cmd)(?:\.exe)?\s+(?:-[a-zA-Z]*c\b|-Command\b|-c\b|\/[cCkK]\b)/i;

const SHARED_MUTATING_SHELL_RULES: readonly ShellRule[] = [
  {
    id: "encoded_powershell",
    pattern:
      /\b(?:pwsh|powershell)(?:\.exe)?\b[^\n]*\s-(?:e|ec|enc|encodedcommand)\b/i,
    reason:
      "Encoded PowerShell commands cannot be audited under AITL L0 isolation.",
    raw: true,
  },
  {
    id: "shell_redirection",
    // Matches `>`, `>>`, `1>`, `2>`, `&>`, `>|`, `*>` while allowing `2>&1`, `1>&2`, `>=`, `=>`, `->`, and `/dev/null` / `$null` / `NUL`
    pattern:
      /(?:^|[^-=!<>])(?:[0-9&*])?>>?(?!&[0-9]|=|\s*(?:\/dev\/null|\$null|NUL)(?=$|[\s;&|)]))/i,
    reason:
      "Shell output redirection is blocked under AITL L0 isolation; use leased file edit/write tools or aitl_reg_intent.",
  },
  {
    id: "destructive_git",
    pattern:
      /\bgit(?:\s+(?:-[Cc]\s+\S+|(?:--git-dir|--work-tree|--namespace|--super-prefix|--config-env)(?:=|\s+)\S+|--[a-z-]+|-[a-zA-Z]))*\s+(?:checkout|switch|reset|clean|restore|rebase|merge|cherry-pick|revert|commit|push|pull|stash|apply|am|mv|rm|add|branch\s+(?:-[dDmMcCf]|--delete|--move|--copy)|tag\s+-[df])\b/i,
    reason:
      "Mutating git commands are forbidden under AITL L0 isolation (prevents sibling corruption across leased tasks).",
  },
  {
    id: "find_mutators",
    pattern:
      /\bfind\b[^;&|\n]*(?:\s-delete\b|\s-fprint[0f]?\b|\s-fls\b|\s-exec(?:dir)?\b[^;&|\n]*\b(?:rm|mv|cp|chmod|chown|truncate|unlink|shred|sed|perl|tee)\b)/i,
    reason:
      "Mutating find flags (-delete / -fprint / -exec mutator) are blocked under AITL L0 leased isolation.",
  },
  {
    id: "posix_fs_mutators",
    pattern:
      /(?:^|[;&|\n({]|\$\(|\bxargs(?:\s+-\S+)*\s+)\s*(?:sudo\s+)?(?:tee|rm|mv|cp|touch|mkdir|rmdir|chmod|chown|ln|dd|truncate|install|patch|unlink|shred)(?:\.exe)?\b/i,
    reason:
      "Direct filesystem-mutating shell commands are blocked under AITL L0 leased isolation; use leased file tools.",
  },
  {
    id: "posix_inplace_editors",
    pattern:
      /\b(?:sed\s+(?:-[a-zA-Z]*i|--in-place)|perl\s+-[a-zA-Z]*i|ruby\s+-[a-zA-Z]*i|awk\s+-i\s+inplace)\b/i,
    reason:
      "In-place text editors (sed -i / perl -pi / awk -i) are blocked under AITL L0 leased isolation.",
  },
  {
    id: "powershell_fs_mutators",
    pattern:
      /\b(?:Set-Content|Add-Content|Out-File|Clear-Content|Remove-Item|Move-Item|Copy-Item|New-Item|Rename-Item|Set-ItemProperty|Clear-Item)\b/i,
    reason:
      "PowerShell file-mutating cmdlets are blocked under AITL L0 leased isolation; use leased file tools.",
  },
  {
    id: "powershell_aliases",
    pattern:
      /(?:^|[;&|\n({])\s*(?:sc|ac|ri|mi|cpi|ni|rni|del|erase|rd|md|ren|move|copy)(?:\.exe)?(?=\s|$)/i,
    reason:
      "PowerShell/CMD file-mutating command aliases are blocked under AITL L0 leased isolation.",
  },
  {
    id: "dotnet_file_write",
    pattern:
      /\[(?:System\.)?IO\.(?:File|Directory|FileStream)\]::(?:Write|Append|Delete|Move|Copy|Create|Replace)/i,
    reason:
      ".NET file-writing calls inside PowerShell are blocked under AITL L0 leased isolation.",
    raw: true,
  },
  {
    id: "inline_script_file_write",
    pattern:
      /\b(?:python3?|py|node)\b[\s\S]*(?:\bopen\s*\([^)]*['"][wax+]|openSync\s*\([^)]*['"][wax+]|write_text\s*\(|write_bytes\s*\(|writeFileSync|writeFile\s*\(|appendFile|createWriteStream|unlinkSync|unlink\s*\(|rmSync|rmdirSync|renameSync|mkdirSync|copyFileSync|cpSync|fs\.promises\.(?:writeFile|appendFile|rm|unlink|rename|mkdir|cp|copyFile)|shutil\.(?:copy|move|rmtree)|os\.(?:remove|unlink|rename|replace|makedirs|mkdir|rmdir|truncate|chmod))/i,
    reason:
      "Inline python/node file-mutating snippets are blocked under AITL L0 leased isolation; use leased file tools.",
    raw: true,
  },
];

/**
 * Evaluate whether a shell command (`bash`, `powershell`, `run_command`) is
 * permitted under AITL L0 guard rules.
 *
 * - Depth 0 (Chief): shell execution is completely banned.
 * - Depth 1 (Team Lead): only read-only / verification commands are permitted;
 *   all mutating shell side channels are blocked.
 * - Depth 2 (Worker with `isolation: "leased"` or `"team-worktree"`): all shell
 *   write side channels are blocked so mutations go strictly through CoW-guarded
 *   file tools (`write`, `edit`, `write_file`) and `aitl_reg_intent`.
 */
export function evaluateAitlShellCommand(
  command: string,
  tier: 0 | 1 | 2,
): ShellGuardVerdict {
  if (typeof command !== "string" || !command.trim()) {
    return { allowed: false, reason: "Empty shell command" };
  }
  if (tier === 0) {
    return {
      allowed: false,
      matchedRule: "chief_no_shell",
      reason:
        "AITL L0 RBAC violation: Depth-0 Chief Orchestrator cannot execute shell commands.",
    };
  }
  const unquoted = stripShellQuotedStrings(command);
  const hasNestedShell = NESTED_SHELL_RE.test(unquoted);
  for (const rule of SHARED_MUTATING_SHELL_RULES) {
    const matched = rule.raw
      ? rule.pattern.test(command)
      : rule.pattern.test(unquoted) ||
        (hasNestedShell && rule.pattern.test(command));
    if (matched) {
      return {
        allowed: false,
        matchedRule: rule.id,
        reason: rule.reason,
      };
    }
  }
  return { allowed: true };
}

/**
 * Embedded JavaScript source injected into `tsunami-permissions.mjs` so L0
 * dual-platform PowerShell + Bash side-channel blocking executes synchronously
 * inside Engine's `tool_call` hook with zero round-trip latency.
 */
export const SHELL_GUARD_EXTENSION_SOURCE = String.raw`
function aitlStripShellQuotes(command) {
  let out = "";
  let i = 0;
  while (i < command.length) {
    const ch = command[i];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += quote;
      i += 1;
      while (i < command.length) {
        const cur = command[i];
        if (quote === '"' && (cur === "\\" || cur === String.fromCharCode(96)) && i + 1 < command.length) {
          i += 2;
          continue;
        }
        if (cur === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      out += quote;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

const AITL_NESTED_SHELL_RE = /\b(?:sh|bash|zsh|dash|ksh|pwsh|powershell|cmd)(?:\.exe)?\s+(?:-[a-zA-Z]*c\b|-Command\b|-c\b|\/[cCkK]\b)/i;

const AITL_SHELL_MUTATORS = [
  { id: "encoded_powershell", raw: true, re: /\b(?:pwsh|powershell)(?:\.exe)?\b[^\n]*\s-(?:e|ec|enc|encodedcommand)\b/i, msg: "Encoded PowerShell commands cannot be audited under AITL L0 isolation." },
  { id: "shell_redirection", re: /(?:^|[^-=!<>])(?:[0-9&*])?>>?(?!&[0-9]|=|\s*(?:\/dev\/null|\$null|NUL)(?=$|[\s;&|)]))/i, msg: "Shell output redirection is blocked under AITL L0 isolation; use leased file tools or aitl_reg_intent." },
  { id: "destructive_git", re: /\bgit(?:\s+(?:-[Cc]\s+\S+|(?:--git-dir|--work-tree|--namespace|--super-prefix|--config-env)(?:=|\s+)\S+|--[a-z-]+|-[a-zA-Z]))*\s+(?:checkout|switch|reset|clean|restore|rebase|merge|cherry-pick|revert|commit|push|pull|stash|apply|am|mv|rm|add|branch\s+(?:-[dDmMcCf]|--delete|--move|--copy)|tag\s+-[df])\b/i, msg: "Mutating git commands are forbidden under AITL L0 isolation." },
  { id: "find_mutators", re: /\bfind\b[^;&|\n]*(?:\s-delete\b|\s-fprint[0f]?\b|\s-fls\b|\s-exec(?:dir)?\b[^;&|\n]*\b(?:rm|mv|cp|chmod|chown|truncate|unlink|shred|sed|perl|tee)\b)/i, msg: "Mutating find flags (-delete / -fprint / -exec mutator) are blocked under AITL L0 isolation." },
  { id: "posix_fs_mutators", re: /(?:^|[;&|\n({]|\$\(|\bxargs(?:\s+-\S+)*\s+)\s*(?:sudo\s+)?(?:tee|rm|mv|cp|touch|mkdir|rmdir|chmod|chown|ln|dd|truncate|install|patch|unlink|shred)(?:\.exe)?\b/i, msg: "Direct filesystem-mutating shell commands are blocked under AITL L0 isolation." },
  { id: "posix_inplace_editors", re: /\b(?:sed\s+(?:-[a-zA-Z]*i|--in-place)|perl\s+-[a-zA-Z]*i|ruby\s+-[a-zA-Z]*i|awk\s+-i\s+inplace)\b/i, msg: "In-place text editors are blocked under AITL L0 isolation." },
  { id: "powershell_fs_mutators", re: /\b(?:Set-Content|Add-Content|Out-File|Clear-Content|Remove-Item|Move-Item|Copy-Item|New-Item|Rename-Item|Set-ItemProperty|Clear-Item)\b/i, msg: "PowerShell file-mutating cmdlets are blocked under AITL L0 isolation." },
  { id: "powershell_aliases", re: /(?:^|[;&|\n({])\s*(?:sc|ac|ri|mi|cpi|ni|rni|del|erase|rd|md|ren|move|copy)(?:\.exe)?(?=\s|$)/i, msg: "PowerShell/CMD file-mutating aliases are blocked under AITL L0 isolation." },
  { id: "dotnet_file_write", raw: true, re: /\[(?:System\.)?IO\.(?:File|Directory|FileStream)\]::(?:Write|Append|Delete|Move|Copy|Create|Replace)/i, msg: ".NET file-writing calls are blocked under AITL L0 isolation." },
  { id: "inline_script_file_write", raw: true, re: /\b(?:python3?|py|node)\b[\s\S]*(?:\bopen\s*\([^)]*['"][wax+]|openSync\s*\([^)]*['"][wax+]|write_text\s*\(|write_bytes\s*\(|writeFileSync|writeFile\s*\(|appendFile|createWriteStream|unlinkSync|unlink\s*\(|rmSync|rmdirSync|renameSync|mkdirSync|copyFileSync|cpSync|fs\.promises\.(?:writeFile|appendFile|rm|unlink|rename|mkdir|cp|copyFile)|shutil\.(?:copy|move|rmtree)|os\.(?:remove|unlink|rename|replace|makedirs|mkdir|rmdir|truncate|chmod))/i, msg: "Inline python/node file-mutating snippets are blocked under AITL L0 isolation." },
];

function checkAitlShellCommand(command, tier) {
  if (tier === 0) return "AITL L0 RBAC violation: Chief Orchestrator cannot execute shell commands.";
  if (typeof command !== "string" || !command.trim()) return "A valid non-empty shell command is required.";
  const unquoted = aitlStripShellQuotes(command);
  const hasNestedShell = AITL_NESTED_SHELL_RE.test(unquoted);
  for (const rule of AITL_SHELL_MUTATORS) {
    const matched = rule.raw
      ? rule.re.test(command)
      : rule.re.test(unquoted) || (hasNestedShell && rule.re.test(command));
    if (matched) return rule.msg;
  }
  return undefined;
}
`;

export interface WorkspaceStatEntry {
  size: number;
  mtimeMs: number;
}

const IGNORED_SCAN_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "__pycache__",
  ".pytest_cache",
  "dist",
  "dist-electron",
  "dist-renderer",
]);

/** Lightweight recursive lstat snapshot for post-shell dirty verification. */
export function captureWorkspaceStatMap(
  workspaceRoot: string,
  maxFiles = 4000,
): Map<string, WorkspaceStatEntry> {
  const stats = new Map<string, WorkspaceStatEntry>();
  const walk = (dir: string): void => {
    if (stats.size >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (stats.size >= maxFiles) return;
      if (IGNORED_SCAN_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        try {
          const st = fs.lstatSync(full);
          const rel = normalizeLeasePath(path.relative(workspaceRoot, full));
          stats.set(rel, { size: st.size, mtimeMs: st.mtimeMs });
        } catch {
          // ignore transient files
        }
      }
    }
  };
  walk(workspaceRoot);
  return stats;
}

/**
 * Post-shell dirty-path verifier: detects if a shell command covertly created,
 * deleted, or mutated any file outside the task's exclusive Path Lease Lambda(tau).
 */
export function detectUnleasedShellMutations(
  before: ReadonlyMap<string, WorkspaceStatEntry>,
  after: ReadonlyMap<string, WorkspaceStatEntry>,
  allowPaths: readonly string[],
  caseInsensitive: boolean,
): string[] {
  const unleased: string[] = [];
  const allPaths = new Set([...before.keys(), ...after.keys()]);
  for (const rel of allPaths) {
    const b = before.get(rel);
    const a = after.get(rel);
    const changed =
      !b || !a || b.size !== a.size || Math.abs(b.mtimeMs - a.mtimeMs) > 1;
    if (!changed) continue;
    if (!matchesAnyPattern(rel, allowPaths, caseInsensitive)) {
      unleased.push(rel);
    }
  }
  return unleased.sort();
}
