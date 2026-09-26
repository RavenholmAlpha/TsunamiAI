export interface ChangedFile {
  path: string;
  name: string;
  dir: string;
  status: "M" | "A" | "D" | "U" | "R";
  staged: boolean;
  ext: string;
}

export interface ParsedGitStatus {
  isGitRepo: boolean;
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  stagedFiles: ChangedFile[];
  unstagedFiles: ChangedFile[];
  files: ChangedFile[];
}

export interface CommitItem {
  hash: string;
  author: string;
  subject: string;
  isHead: boolean;
  isUpstream: boolean;
  branchName?: string;
  upstreamName?: string;
}

export function parseGitStatus(output: string): ParsedGitStatus {
  if (!output || typeof output !== "string") {
    return {
      isGitRepo: true,
      branch: "main",
      ahead: 0,
      behind: 0,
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
      branch: "",
      ahead: 0,
      behind: 0,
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
  const stagedFiles: ChangedFile[] = [];
  const unstagedFiles: ChangedFile[] = [];

  for (const line of lines) {
    // Skip fatal / error / warning lines from git output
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
    const indexCode = line[0];
    const worktreeCode = line[1];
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
  for (const f of unstagedFiles) fileMap.set(f.path, f);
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
    const [hash = "", author = "", subject = "", refs = ""] = line.split("|");
    const isHead = refs.includes("HEAD") || refs.includes("main");
    const isUpstream = refs.includes("origin/") || refs.includes("upstream/");
    let branchName: string | undefined;
    let upstreamName: string | undefined;

    if (refs) {
      const matchHead = refs.match(/HEAD -> ([^,)]+)/);
      if (matchHead) branchName = matchHead[1];
      else if (refs.includes("main")) branchName = "main";

      const matchOrigin = refs.match(/(origin\/[^,)]+)/);
      if (matchOrigin) upstreamName = matchOrigin[1];
    }

    return {
      hash,
      author,
      subject,
      isHead,
      isUpstream,
      branchName,
      upstreamName,
    };
  });
}

export function getFileIcon(ext: string) {
  switch (ext) {
    case "html":
    case "htm":
    case "xhtml":
    case "svg":
    case "xml":
      return { symbol: "<>", color: "#e44d26", isCode: true };
    case "css":
    case "scss":
    case "sass":
    case "less":
      return { symbol: "{ }", color: "#42a5f5", isCode: true };
    case "js":
    case "mjs":
    case "cjs":
    case "jsx":
      return { symbol: "{ }", color: "#f7df1e", isCode: true };
    case "ts":
    case "tsx":
      return { symbol: "{ }", color: "#3178c6", isCode: true };
    case "json":
    case "yaml":
    case "yml":
    case "toml":
      return { symbol: "{ }", color: "#ffca28", isCode: true };
    case "md":
    case "markdown":
      return { symbol: "M↓", color: "#38bdf8", isCode: false };
    default:
      return { symbol: "📄", color: "var(--muted)", isCode: false };
  }
}
