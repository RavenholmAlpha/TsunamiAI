export interface ChangedFile {
  path: string;
  name: string;
  dir: string;
  status: "M" | "A" | "D" | "U" | "R" | "C";
  staged: boolean;
  ext: string;
}

export interface ParsedGitStatus {
  isGitRepo: boolean;
  /** Why Git did not answer, unless there is simply no repository yet. */
  problem?: string;
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  conflictFiles: ChangedFile[];
  stagedFiles: ChangedFile[];
  unstagedFiles: ChangedFile[];
  files: ChangedFile[];
}

export interface CommitItem {
  hash: string;
  fullHash?: string;
  author: string;
  subject: string;
  relativeDate?: string;
  isHead: boolean;
  isUpstream: boolean;
  branchName?: string;
  upstreamName?: string;
  tags?: string[];
}

export interface GitStashItem {
  ref: string;
  message: string;
  date: string;
}

export interface GitCommitDetail {
  hash: string;
  shortHash: string;
  author: string;
  email: string;
  date: string;
  subject: string;
  body: string;
  files: { path: string; status: string; added: number; removed: number }[];
  diff?: string;
}

export interface FileTreeNode {
  kind: "dir" | "file";
  /** Full path key (for dirs: relative dir path; for files: file.path) */
  path: string;
  /** Compressed display name (e.g. "src/renderer/ui") */
  label: string;
  children: FileTreeNode[];
  file?: ChangedFile;
  /** All descendant changed files (for batch stage/unstage/discard on directories) */
  files: ChangedFile[];
}

const CONFLICT_PAIRS = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

export function parseGitStatus(output: string): ParsedGitStatus {
  if (!output || typeof output !== "string") {
    return {
      isGitRepo: true,
      branch: "main",
      ahead: 0,
      behind: 0,
      conflictFiles: [],
      stagedFiles: [],
      unstagedFiles: [],
      files: [],
    };
  }

  const trimmed = output.trim();
  const lower = trimmed.toLowerCase();

  // Non-git repository detection
  if (
    lower.includes("not a git repository") ||
    lower.includes("fatal: not a git repo") ||
    lower.startsWith("fatal:")
  ) {
    return {
      isGitRepo: false,
      problem: lower.includes("not a git repo")
        ? undefined
        : trimmed.replace(/^fatal:\s*/i, ""),
      branch: "",
      ahead: 0,
      behind: 0,
      conflictFiles: [],
      stagedFiles: [],
      unstagedFiles: [],
      files: [],
    };
  }

  const lines = trimmed.split(/\r?\n/).filter(Boolean);
  let branch = "main";
  let upstream: string | undefined;
  let ahead = 0;
  let behind = 0;
  const conflictFiles: ChangedFile[] = [];
  const stagedFiles: ChangedFile[] = [];
  const unstagedFiles: ChangedFile[] = [];

  for (const line of lines) {
    if (
      line.startsWith("fatal:") ||
      line.startsWith("error:") ||
      line.startsWith("warning:")
    ) {
      continue;
    }

    if (line.startsWith("##")) {
      const branchPart = line.slice(2).trim();
      const match = branchPart.match(
        /^([^\s.]+)(?:\.\.\.([^\s]+))?(?:\s+\[(?:ahead\s+(\d+))?(?:,\s*)?(?:behind\s+(\d+))?\])?/,
      );
      if (match) {
        branch = match[1] || "main";
        upstream = match[2];
        ahead = match[3] ? Number.parseInt(match[3], 10) : 0;
        behind = match[4] ? Number.parseInt(match[4], 10) : 0;
      } else {
        const simple = branchPart.split(" ")[0];
        if (simple) branch = simple;
      }
      continue;
    }

    if (line.length < 3) continue;
    const indexCode = line[0] ?? " ";
    const worktreeCode = line[1] ?? " ";
    const pair = `${indexCode}${worktreeCode}`;
    let filePath = line.slice(3).trim();
    if (filePath.includes(" -> ")) {
      filePath = filePath.split(" -> ")[1]?.trim() ?? filePath;
    }
    if (filePath.startsWith('"') && filePath.endsWith('"')) {
      filePath = filePath.slice(1, -1);
    }

    const normalizedPath = filePath.replace(/\\/g, "/");
    const lastSlash = normalizedPath.lastIndexOf("/");
    const name =
      lastSlash >= 0 ? normalizedPath.slice(lastSlash + 1) : normalizedPath;
    const dir = lastSlash >= 0 ? normalizedPath.slice(0, lastSlash) : "";
    const ext = name.includes(".")
      ? name.split(".").pop()?.toLowerCase() || ""
      : "";

    // 0. Merge conflicts
    if (CONFLICT_PAIRS.has(pair)) {
      conflictFiles.push({
        path: normalizedPath,
        name,
        dir,
        status: "C",
        staged: false,
        ext,
      });
      continue;
    }

    // 1. Staged change in index (X != ' ' and X != '?' and X != '!')
    if (indexCode !== " " && indexCode !== "?" && indexCode !== "!") {
      let stagedStatus: ChangedFile["status"] = "M";
      if (indexCode === "A") stagedStatus = "A";
      else if (indexCode === "D") stagedStatus = "D";
      else if (indexCode === "R") stagedStatus = "R";
      else stagedStatus = "M";

      stagedFiles.push({
        path: normalizedPath,
        name,
        dir,
        status: stagedStatus,
        staged: true,
        ext,
      });
    }

    // 2. Unstaged change in worktree (Y != ' ' and Y != '!')
    if (worktreeCode !== " " && worktreeCode !== "!") {
      let unstagedStatus: ChangedFile["status"] = "M";
      if (worktreeCode === "?" || indexCode === "?") unstagedStatus = "U";
      else if (worktreeCode === "D") unstagedStatus = "D";
      else unstagedStatus = "M";

      unstagedFiles.push({
        path: normalizedPath,
        name,
        dir,
        status: unstagedStatus,
        staged: false,
        ext,
      });
    }
  }

  // Combined unique files
  const fileMap = new Map<string, ChangedFile>();
  for (const f of conflictFiles) fileMap.set(f.path, f);
  for (const f of unstagedFiles) {
    if (!fileMap.has(f.path)) fileMap.set(f.path, f);
  }
  for (const f of stagedFiles) {
    if (!fileMap.has(f.path)) fileMap.set(f.path, f);
  }
  const files = Array.from(fileMap.values());

  return {
    isGitRepo: true,
    branch,
    upstream,
    ahead,
    behind,
    conflictFiles,
    stagedFiles,
    unstagedFiles,
    files,
  };
}

export function parseGitLog(output: string): CommitItem[] {
  if (!output || typeof output !== "string" || !output.trim()) return [];
  const lower = output.toLowerCase();
  if (lower.includes("not a git repository") || lower.startsWith("fatal:")) {
    return [];
  }

  const lines = output.trim().split(/\r?\n/).filter(Boolean);
  return lines.map((line) => {
    const [
      hash = "",
      author = "",
      subject = "",
      refs = "",
      relativeDate = "",
      fullHash = "",
    ] = line.split("|");
    const isHead = refs.includes("HEAD");
    const isUpstream = refs.includes("origin/") || refs.includes("upstream/");
    let branchName: string | undefined;
    let upstreamName: string | undefined;
    const tags: string[] = [];

    if (refs) {
      const matchHead = refs.match(/HEAD -> ([^,)]+)/);
      if (matchHead) branchName = matchHead[1]?.trim();

      const matchOrigin = refs.match(/((?:origin|upstream)\/[^,)]+)/);
      if (matchOrigin) upstreamName = matchOrigin[1]?.trim();

      for (const m of refs.matchAll(/tag:\s*([^,)]+)/g)) {
        if (m[1]) tags.push(m[1].trim());
      }
    }

    return {
      hash: hash.trim(),
      fullHash: fullHash.trim() || undefined,
      author: author.trim(),
      subject: subject.trim(),
      relativeDate: relativeDate.trim() || undefined,
      isHead,
      isUpstream,
      branchName,
      upstreamName,
      tags: tags.length > 0 ? tags : undefined,
    };
  });
}

/**
 * Builds a VS Code–style compact directory tree from a flat ChangedFile list.
 * Single-child intermediate folders are compressed into "a/b/c" labels.
 */
export function buildFileTree(files: ChangedFile[]): FileTreeNode[] {
  type MutableNode = {
    kind: "dir" | "file";
    path: string;
    label: string;
    childMap: Map<string, MutableNode>;
    file?: ChangedFile;
    files: ChangedFile[];
  };

  const root: MutableNode = {
    kind: "dir",
    path: "",
    label: "",
    childMap: new Map(),
    files: [],
  };

  for (const file of files) {
    const segments = file.path.split("/").filter(Boolean);
    let current = root;
    let accum = "";
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      accum = accum ? `${accum}/${seg}` : seg;
      const isLeaf = i === segments.length - 1;
      const key = `${isLeaf ? "f" : "d"}:${seg}`;
      let next = current.childMap.get(key);
      if (!next) {
        next = {
          kind: isLeaf ? "file" : "dir",
          path: accum,
          label: seg,
          childMap: new Map(),
          file: isLeaf ? file : undefined,
          files: [],
        };
        current.childMap.set(key, next);
      }
      next.files.push(file);
      current = next;
    }
  }

  const finalize = (node: MutableNode): FileTreeNode => {
    const rawChildren = Array.from(node.childMap.values()).map(finalize);
    rawChildren.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
    // Compact single-folder chains (like VS Code's compactFolders)
    if (
      node.kind === "dir" &&
      node.path !== "" &&
      rawChildren.length === 1 &&
      rawChildren[0]?.kind === "dir"
    ) {
      const only = rawChildren[0];
      return {
        kind: "dir",
        path: only.path,
        label: `${node.label}/${only.label}`,
        children: only.children,
        files: only.files,
      };
    }
    return {
      kind: node.kind,
      path: node.path,
      label: node.label,
      children: rawChildren,
      file: node.file,
      files: node.files,
    };
  };

  return finalize(root).children;
}

export function getFileIcon(ext: string) {
  switch (ext) {
    case "ts":
      return { symbol: "TS", color: "#3178c6", isCode: true };
    case "tsx":
      return { symbol: "TX", color: "#2b90d9", isCode: true };
    case "js":
    case "mjs":
    case "cjs":
      return { symbol: "JS", color: "#c99700", isCode: true };
    case "jsx":
      return { symbol: "JX", color: "#c99700", isCode: true };
    case "css":
    case "scss":
    case "sass":
    case "less":
      return { symbol: "#", color: "#2d7dd2", isCode: true };
    case "html":
    case "htm":
    case "svg":
    case "xml":
      return { symbol: "<>", color: "#d95d39", isCode: true };
    case "json":
    case "yaml":
    case "yml":
    case "toml":
      return { symbol: "{}", color: "#b58900", isCode: true };
    case "md":
    case "markdown":
      return { symbol: "M↓", color: "#1982c4", isCode: true };
    case "py":
      return { symbol: "PY", color: "#3776ab", isCode: true };
    case "rs":
      return { symbol: "RS", color: "#ce5a28", isCode: true };
    case "go":
      return { symbol: "GO", color: "#00add8", isCode: true };
    case "sh":
    case "ps1":
    case "bat":
      return { symbol: "$_", color: "#2a9d8f", isCode: true };
    default:
      return { symbol: "·", color: "var(--muted)", isCode: false };
  }
}
