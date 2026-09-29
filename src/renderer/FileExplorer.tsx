import { useEffect, useMemo, useRef, useState } from "react";
import type { Language, ProjectTreeEntry } from "../shared/contracts";
import { highlightCode } from "./MarkdownMessage";

export interface TreeNode {
  name: string;
  path: string;
  children?: TreeNode[];
  size?: number;
  gitStatus?: ProjectTreeEntry["gitStatus"];
}

/** Build a sorted tree (folders first) from flat "/"-separated paths. */
export function buildFileTree(files: readonly string[]): TreeNode[] {
  return buildProjectTree(files.map((file) => ({ path: file, kind: "file" })));
}

export function buildProjectTree(
  entries: readonly ProjectTreeEntry[],
): TreeNode[] {
  const root: TreeNode = { name: "", path: "", children: [] };
  for (const entry of entries) {
    let node = root;
    const parts = entry.path.split("/").filter(Boolean);
    parts.forEach((part, index) => {
      const leaf = index === parts.length - 1;
      node.children ??= [];
      let next = node.children.find((child) => child.name === part);
      if (!next) {
        next = {
          name: part,
          path: parts.slice(0, index + 1).join("/"),
          ...(leaf && entry.kind === "file" ? {} : { children: [] }),
        };
        node.children.push(next);
      }
      if (leaf) {
        if (entry.kind === "directory") next.children ??= [];
        else {
          next.size = entry.size;
          next.gitStatus = entry.gitStatus;
        }
      }
      node = next;
    });
  }
  const sort = (nodes: TreeNode[]): TreeNode[] =>
    nodes
      .sort(
        (a, b) =>
          Number(Boolean(b.children)) - Number(Boolean(a.children)) ||
          a.name.localeCompare(b.name),
      )
      .map((n) => (n.children ? { ...n, children: sort(n.children) } : n));
  return sort(root.children ?? []);
}

const EXT_LANG: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  mjs: "javascript",
  json: "json",
  md: "markdown",
  css: "css",
  html: "xml",
  py: "python",
  rs: "rust",
  go: "go",
  yml: "yaml",
  yaml: "yaml",
  sh: "bash",
  ps1: "powershell",
};

export function languageForPath(file: string): string {
  return EXT_LANG[file.split(".").pop()?.toLowerCase() ?? ""] ?? "";
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "-";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}

type Request = (
  method: "listProjectTree" | "readProjectFile",
  params: Record<string, unknown>,
) => Promise<unknown>;

interface OpenFile {
  path: string;
  text: string;
  truncated: boolean;
  size: number;
}

function countNodes(nodes: TreeNode[]): number {
  return nodes.reduce(
    (sum, node) => sum + 1 + (node.children ? countNodes(node.children) : 0),
    0,
  );
}

function TreeItem({
  node,
  depth,
  selected,
  onOpen,
  expanded,
  onToggle,
}: {
  node: TreeNode;
  depth: number;
  selected?: string;
  onOpen: (path: string) => void;
  expanded: Record<string, boolean>;
  onToggle: (path: string, value: boolean) => void;
}) {
  const isExpanded = expanded[node.path] ?? depth < 1;
  const pad = { paddingInlineStart: depth * 14 + 8 + "px" };
  if (node.children)
    return (
      <li>
        <button
          type="button"
          className="file-tree-row folder"
          style={pad}
          aria-expanded={isExpanded}
          data-tree-row
          onClick={() => onToggle(node.path, !isExpanded)}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight") {
              event.preventDefault();
              onToggle(node.path, true);
            } else if (event.key === "ArrowLeft") {
              event.preventDefault();
              onToggle(node.path, false);
            }
          }}
        >
          <span className="file-tree-chevron" aria-hidden="true">
            {isExpanded ? "▾" : "▸"}
          </span>
          <span className="file-tree-glyph" aria-hidden="true">
            {isExpanded ? "▣" : "▢"}
          </span>
          <span className="file-tree-name">{node.name}</span>
          <span className="file-tree-count">{node.children.length}</span>
        </button>
        {isExpanded && (
          <ul>
            {node.children.map((child) => (
              <TreeItem
                key={child.path}
                node={child}
                depth={depth + 1}
                selected={selected}
                onOpen={onOpen}
                expanded={expanded}
                onToggle={onToggle}
              />
            ))}
          </ul>
        )}
      </li>
    );
  return (
    <li>
      <button
        type="button"
        className={
          "file-tree-row" + (selected === node.path ? " selected" : "")
        }
        style={pad}
        aria-current={selected === node.path ? "true" : undefined}
        data-tree-row
        onClick={() => onOpen(node.path)}
      >
        <span className="file-tree-glyph" aria-hidden="true">
          ▹
        </span>
        <span className="file-tree-name">{node.name}</span>
        {node.gitStatus && (
          <span
            className={`file-tree-status ${node.gitStatus}`}
            title={node.gitStatus}
          >
            {
              (
                {
                  modified: "M",
                  added: "A",
                  deleted: "D",
                  untracked: "U",
                  ignored: "I",
                } as const
              )[node.gitStatus]
            }
          </span>
        )}
      </button>
    </li>
  );
}

export function FileExplorer({
  projectId,
  language,
  request,
}: {
  projectId?: string;
  language: Language;
  request: Request;
}) {
  const zh = language === "zh-CN";
  const [files, setFiles] = useState<ProjectTreeEntry[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<OpenFile>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [wrap, setWrap] = useState(false);

  const [reloadToken, setReloadToken] = useState(0);
  const openRequestRef = useRef(0);
  const reload = () => setReloadToken((token) => token + 1);

  useEffect(() => {
    setFiles([]);
    setOpen(undefined);
    try {
      const saved = JSON.parse(
        localStorage.getItem(`tsunami_file_tree_${projectId}`) ?? "{}",
      );
      setExpanded(
        saved && typeof saved === "object" && !Array.isArray(saved)
          ? saved
          : {},
      );
    } catch {
      setExpanded({});
    }
  }, [projectId]);

  const toggleFolder = (folder: string, value: boolean) => {
    setExpanded((current) => {
      const next = { ...current, [folder]: value };
      try {
        localStorage.setItem(
          `tsunami_file_tree_${projectId}`,
          JSON.stringify(next),
        );
      } catch {}
      return next;
    });
  };

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    setLoading(true);
    void request("listProjectTree", { projectId })
      .then((value) => {
        if (cancelled || !Array.isArray(value)) return;
        setFiles(
          value.filter(
            (entry): entry is ProjectTreeEntry =>
              entry &&
              typeof entry === "object" &&
              typeof entry.path === "string" &&
              (entry.kind === "file" || entry.kind === "directory"),
          ),
        );
        setError(undefined);
      })
      .catch((reason) => {
        if (!cancelled)
          setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, request, reloadToken]);

  const tree = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return buildProjectTree(
      q ? files.filter((entry) => entry.path.toLowerCase().includes(q)) : files,
    );
  }, [files, filter]);

  const openFile = async (path: string) => {
    const token = ++openRequestRef.current;
    setError(undefined);
    setPreviewLoading(true);
    try {
      const value = (await request("readProjectFile", {
        projectId,
        path,
      })) as OpenFile;
      if (token === openRequestRef.current) setOpen(value);
    } catch (reason) {
      if (token === openRequestRef.current)
        setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (token === openRequestRef.current) setPreviewLoading(false);
    }
  };

  const highlighted = useMemo(
    () => (open ? highlightCode(open.text, languageForPath(open.path)) : ""),
    [open],
  );
  const lineCount = open ? open.text.split("\n").length : 0;

  return (
    <section className="file-explorer" aria-label={zh ? "文件" : "Files"}>
      <div className="file-explorer-tree">
        <div className="file-explorer-toolbar">
          <input
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder={zh ? "筛选文件" : "Filter files"}
            aria-label={zh ? "筛选文件" : "Filter files"}
          />
          <button
            type="button"
            onClick={reload}
            disabled={loading || !projectId}
          >
            {loading ? "…" : zh ? "刷新" : "Refresh"}
          </button>
        </div>
        <div className="file-explorer-meta">
          {files.filter((entry) => entry.kind === "file").length}{" "}
          {zh ? "个文件" : "files"}
          {loading ? (zh ? " · 刷新中" : " · Refreshing") : ""}
          {filter.trim()
            ? " · " + countNodes(tree) + (zh ? " 个匹配" : " matches")
            : ""}
        </div>
        {tree.length === 0 ? (
          <p className="file-explorer-empty">
            {filter.trim()
              ? zh
                ? "没有匹配的文件"
                : "No matching files"
              : zh
                ? "这个项目还没有可显示的文件"
                : "No files to show"}
          </p>
        ) : (
          <ul
            className="file-tree"
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              const rows = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>(
                  "[data-tree-row]",
                ),
              );
              const current = rows.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              if (current < 0) return;
              event.preventDefault();
              rows[
                Math.max(
                  0,
                  Math.min(
                    rows.length - 1,
                    current + (event.key === "ArrowDown" ? 1 : -1),
                  ),
                )
              ]?.focus();
            }}
          >
            {tree.map((node) => (
              <TreeItem
                key={node.path}
                node={node}
                depth={0}
                selected={open?.path}
                onOpen={(p) => void openFile(p)}
                expanded={expanded}
                onToggle={toggleFolder}
              />
            ))}
          </ul>
        )}
      </div>
      <div className="file-explorer-viewer">
        {error && (
          <p className="file-explorer-error" role="alert">
            {error}
          </p>
        )}
        {open ? (
          <>
            <header className="file-viewer-header">
              <code title={open.path}>{open.path}</code>
              <span className="file-viewer-stats">
                {formatBytes(open.size)} ·{" "}
                {languageForPath(open.path) || (zh ? "文本" : "Text")} ·{" "}
                {lineCount} {zh ? "行" : "lines"}
                {open.truncated ? (zh ? " · 已截断" : " · truncated") : ""}
              </span>
              <button
                type="button"
                onClick={() => void navigator.clipboard.writeText(open.path)}
              >
                {zh ? "复制路径" : "Copy path"}
              </button>
              <button
                type="button"
                onClick={() =>
                  projectId &&
                  void window.tsunami.revealProjectFile(projectId, open.path)
                }
              >
                {zh ? "定位" : "Reveal"}
              </button>
              <button type="button" onClick={() => setWrap((value) => !value)}>
                {wrap ? (zh ? "不换行" : "No wrap") : zh ? "换行" : "Wrap"}
              </button>
            </header>
            {previewLoading && (
              <span className="file-preview-loading">
                {zh ? "读取中" : "Loading"}
              </span>
            )}
            <pre className={"hljs file-viewer-code" + (wrap ? " wrap" : "")}>
              <code dangerouslySetInnerHTML={{ __html: highlighted }} />
            </pre>
          </>
        ) : (
          <div className="file-explorer-empty">
            <strong>{zh ? "文件预览" : "File preview"}</strong>
            <p>
              {zh
                ? "从左侧选择一个文件查看内容。"
                : "Pick a file on the left to view it."}
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
