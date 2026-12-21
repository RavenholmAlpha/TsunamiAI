import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { Language, ProjectTreeEntry } from "../shared/contracts";
import { AppIcon } from "./AppIcons";
import { loadEditorState, type OpenDoc, saveEditorState } from "./editorStore";
import { Button, EmptyState, IconButton, StatusBadge } from "./ui/primitives";
import { describeFailure } from "./ui/TechnicalErrorDetails";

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

/** Single git letter per status, with a localized tooltip. */
const GIT_LETTER: Record<NonNullable<ProjectTreeEntry["gitStatus"]>, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  untracked: "U",
  ignored: "I",
};

function gitStatusLabel(
  status: NonNullable<ProjectTreeEntry["gitStatus"]>,
  zh: boolean,
): string {
  const labels: Record<typeof status, [string, string]> = {
    modified: ["已修改", "Modified"],
    added: ["新增", "Added"],
    deleted: ["已删除", "Deleted"],
    untracked: ["未跟踪", "Untracked"],
    ignored: ["已忽略", "Ignored"],
  };
  const [zhLabel, enLabel] = labels[status];
  return zh ? zhLabel : enLabel;
}

type Request = (
  method: "listProjectTree" | "readProjectFile" | "writeProjectFile",
  params: Record<string, unknown>,
) => Promise<unknown>;

const CodeEditor = lazy(() => import("./CodeEditor"));

interface ReadResult {
  path: string;
  text: string;
  truncated: boolean;
  size: number;
  mtimeMs: number;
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
  zh,
}: {
  node: TreeNode;
  depth: number;
  selected?: string;
  onOpen: (path: string) => void;
  expanded: Record<string, boolean>;
  onToggle: (path: string, value: boolean) => void;
  zh: boolean;
}) {
  const isExpanded = expanded[node.path] ?? depth < 1;
  const pad = { paddingInlineStart: depth * 14 + 4 + "px" };
  if (node.children)
    return (
      <li>
        <button
          type="button"
          className="file-tree-row folder"
          style={pad}
          aria-expanded={isExpanded}
          data-tree-row
          title={node.path}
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
            <AppIcon
              name={isExpanded ? "chevronDown" : "chevronRight"}
              size={12}
            />
          </span>
          <span className="file-tree-glyph" aria-hidden="true">
            <AppIcon name="folder" size={13} />
          </span>
          <span className="file-tree-name">{node.name}</span>
          <span className="file-tree-count">
            {node.children.length}
            <span className="sr-only">{zh ? " 个项目" : " items"}</span>
          </span>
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
                zh={zh}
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
        title={node.path}
        onClick={() => onOpen(node.path)}
      >
        <span className="file-tree-glyph" aria-hidden="true">
          <AppIcon name="file" size={13} />
        </span>
        <span className="file-tree-name">{node.name}</span>
        {node.gitStatus && (
          <span
            className={`file-tree-status ${node.gitStatus}`}
            title={gitStatusLabel(node.gitStatus, zh)}
          >
            {GIT_LETTER[node.gitStatus]}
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
  const [docs, setDocs] = useState<OpenDoc[]>(() =>
    projectId ? loadEditorState(projectId).docs : [],
  );
  const [active, setActive] = useState<string | undefined>(() =>
    projectId ? loadEditorState(projectId).active : undefined,
  );
  const [error, setError] = useState<string>();
  const [conflict, setConflict] = useState<{ path: string; text: string }>();
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [wrap, setWrap] = useState(false);

  const [reloadToken, setReloadToken] = useState(0);
  const openRequestRef = useRef(0);
  const filterRef = useRef<HTMLInputElement>(null);
  const reload = () => setReloadToken((token) => token + 1);
  const open = docs.find((doc) => doc.path === active);
  // Project whose tabs `docs` currently holds; guards the save effect from
  // writing the previous project's tabs under a newly selected project id.
  const docsProjectRef = useRef(projectId);

  useEffect(() => {
    if (projectId && docsProjectRef.current === projectId)
      saveEditorState(projectId, { docs, active });
  }, [projectId, docs, active]);

  useEffect(() => {
    setFiles([]);
    docsProjectRef.current = projectId;
    const saved = projectId ? loadEditorState(projectId) : { docs: [] };
    setDocs(saved.docs);
    setActive(saved.active);
    setConflict(undefined);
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

  const readFile = async (path: string): Promise<ReadResult> =>
    (await request("readProjectFile", { projectId, path })) as ReadResult;

  const openFile = async (path: string) => {
    setError(undefined);
    if (docs.some((doc) => doc.path === path)) {
      setActive(path);
      return;
    }
    const token = ++openRequestRef.current;
    setPreviewLoading(true);
    try {
      const value = await readFile(path);
      if (token !== openRequestRef.current) return;
      setDocs((current) =>
        current.some((doc) => doc.path === value.path)
          ? current
          : [...current, { ...value, revision: 0, dirty: false }],
      );
      setActive(value.path);
    } catch (reason) {
      if (token === openRequestRef.current)
        setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (token === openRequestRef.current) setPreviewLoading(false);
    }
  };

  const setDirty = (path: string, dirty: boolean) =>
    setDocs((current) =>
      current.map((doc) =>
        doc.path === path && doc.dirty !== dirty ? { ...doc, dirty } : doc,
      ),
    );

  const saveFile = async (
    path: string,
    text: string,
    expectedMtimeMs?: number,
  ): Promise<boolean> => {
    const doc = docs.find((item) => item.path === path);
    if (!doc || doc.truncated) return false;
    setSaving(true);
    setError(undefined);
    try {
      const result = (await request("writeProjectFile", {
        projectId,
        path,
        text,
        expectedMtimeMs: expectedMtimeMs ?? doc.mtimeMs,
      })) as { size: number; mtimeMs: number };
      setDocs((current) =>
        current.map((item) =>
          item.path === path
            ? { ...item, size: result.size, mtimeMs: result.mtimeMs }
            : item,
        ),
      );
      setConflict(undefined);
      return true;
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      if (/changed on disk/.test(message)) setConflict({ path, text });
      else setError(message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  /** Drop local edits and load the file as it is on disk now. */
  const reloadFromDisk = async (path: string) => {
    try {
      const value = await readFile(path);
      setDocs((current) =>
        current.map((doc) =>
          doc.path === path
            ? { ...value, revision: doc.revision + 1, dirty: false }
            : doc,
        ),
      );
      setConflict(undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  /** Keep local edits: adopt the disk mtime so the next save overwrites. */
  const overwriteDisk = async (path: string, text: string) => {
    try {
      const value = await readFile(path);
      if (!(await saveFile(path, text, value.mtimeMs))) return;
      if (projectId) {
        const mod = await import("./CodeEditor");
        setDirty(path, !mod.markModelSaved(projectId, path, text));
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const closeDoc = (path: string) => {
    const doc = docs.find((item) => item.path === path);
    if (
      doc?.dirty &&
      !window.confirm(
        zh
          ? `${path} 有未保存的修改，确定关闭？`
          : `${path} has unsaved changes. Close anyway?`,
      )
    )
      return;
    if (projectId)
      void import("./CodeEditor").then((mod) =>
        mod.disposeModel(projectId, path),
      );
    const index = docs.findIndex((item) => item.path === path);
    const rest = docs.filter((item) => item.path !== path);
    setDocs(rest);
    if (active === path)
      setActive(rest[Math.min(index, rest.length - 1)]?.path);
    if (conflict?.path === path) setConflict(undefined);
  };

  const fileCount = files.filter((entry) => entry.kind === "file").length;
  const filtering = Boolean(filter.trim());
  const previewLanguage = open
    ? languageForPath(open.path) || (zh ? "文本" : "Text")
    : "";

  return (
    <section className="file-explorer" aria-label={zh ? "文件" : "Files"}>
      <div className="file-explorer-tree">
        <div className="file-explorer-toolbar">
          <label className="file-explorer-search">
            <AppIcon name="search" size={13} />
            <input
              ref={filterRef}
              type="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder={zh ? "筛选文件" : "Filter files"}
              aria-label={zh ? "筛选文件" : "Filter files"}
            />
          </label>
          <IconButton
            label={zh ? "刷新文件列表" : "Refresh file list"}
            title={zh ? "刷新" : "Refresh"}
            onClick={reload}
            disabled={loading || !projectId}
          >
            <AppIcon name={loading ? "loader" : "refresh"} size={14} />
          </IconButton>
        </div>
        <div className="file-explorer-meta">
          <span>
            {fileCount} {zh ? "个文件" : "files"}
            {filtering
              ? ` · ${countNodes(tree)} ${zh ? "个匹配" : "matches"}`
              : ""}
            {loading ? (zh ? " · 刷新中" : " · Refreshing") : ""}
          </span>
        </div>
        {tree.length === 0 ? (
          <div className="file-explorer-empty-state">
            <span className="file-explorer-empty-icon" aria-hidden="true">
              <AppIcon name={filtering ? "search" : "files"} size={18} />
            </span>
            <EmptyState
              className="file-explorer-empty-body"
              variant={filtering ? "search" : "default"}
              title={
                filtering
                  ? zh
                    ? "没有匹配的文件"
                    : "No matching files"
                  : zh
                    ? "这个项目还没有文件"
                    : "No files in this project"
              }
              description={
                filtering
                  ? zh
                    ? "换一个关键词，或清空筛选查看全部文件。"
                    : "Try another keyword, or clear the filter to see every file."
                  : zh
                    ? "刷新一下；项目写入文件后会出现在这里。"
                    : "Refresh; files appear here once the project writes them."
              }
              action={
                filtering ? (
                  <Button type="button" size="sm" onClick={() => setFilter("")}>
                    {zh ? "清空筛选" : "Clear filter"}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    onClick={reload}
                    disabled={loading || !projectId}
                  >
                    {zh ? "刷新" : "Refresh"}
                  </Button>
                )
              }
            />
          </div>
        ) : (
          <div className="file-explorer-tree-scroll">
            <ul
              className="file-tree"
              onKeyDown={(event) => {
                if (event.key !== "ArrowDown" && event.key !== "ArrowUp")
                  return;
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
                  zh={zh}
                />
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className="file-explorer-viewer">
        {error && (
          <p className="file-explorer-error" role="alert">
            {describeFailure(error, language)}
          </p>
        )}
        {docs.length > 0 && (
          <div
            className="file-editor-tabs"
            role="tablist"
            aria-label={zh ? "已打开的文件" : "Open files"}
          >
            {docs.map((doc) => {
              const name = doc.path.split("/").pop() ?? doc.path;
              return (
                <div
                  key={doc.path}
                  className={
                    "file-editor-tab" + (doc.path === active ? " active" : "")
                  }
                  title={doc.path}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={doc.path === active}
                    onClick={() => setActive(doc.path)}
                    onAuxClick={(event) => {
                      if (event.button === 1) closeDoc(doc.path);
                    }}
                  >
                    <AppIcon name="file" size={12} />
                    {name}
                    {doc.dirty && (
                      <span
                        className="file-editor-dirty"
                        aria-label={zh ? "未保存" : "Unsaved"}
                      >
                        ●
                      </span>
                    )}
                  </button>
                  <IconButton
                    className="file-editor-tab-close"
                    size="sm"
                    label={zh ? `关闭 ${name}` : `Close ${name}`}
                    onClick={() => closeDoc(doc.path)}
                  >
                    <AppIcon name="close" size={11} />
                  </IconButton>
                </div>
              );
            })}
          </div>
        )}
        {conflict && (
          <div className="file-editor-conflict" role="alert">
            <span>
              {zh
                ? `${conflict.path} 在磁盘上已被修改。`
                : `${conflict.path} changed on disk.`}
            </span>
            <Button
              type="button"
              size="sm"
              onClick={() => void reloadFromDisk(conflict.path)}
            >
              {zh ? "重新加载" : "Reload"}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => void overwriteDisk(conflict.path, conflict.text)}
            >
              {zh ? "覆盖" : "Overwrite"}
            </Button>
          </div>
        )}
        {open && projectId ? (
          <>
            <header className="file-viewer-header">
              <div className="file-viewer-title">
                <AppIcon name="file" size={14} />
                <code title={open.path}>{open.path}</code>
                {open.truncated && (
                  <StatusBadge
                    status="paused"
                    label={zh ? "只读" : "Read only"}
                  />
                )}
              </div>
              <div className="file-viewer-meta">
                <span className="file-viewer-stats">
                  {[
                    formatBytes(open.size),
                    previewLanguage,
                    open.dirty ? (zh ? "未保存" : "unsaved") : "",
                    saving ? (zh ? "保存中" : "saving") : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                <div className="file-viewer-actions">
                  <IconButton
                    label={zh ? "复制路径" : "Copy path"}
                    title={open.path}
                    onClick={() =>
                      void navigator.clipboard.writeText(open.path)
                    }
                  >
                    <AppIcon name="copy" size={13} />
                  </IconButton>
                  <IconButton
                    label={zh ? "在系统中定位" : "Reveal in file manager"}
                    title={zh ? "定位" : "Reveal"}
                    onClick={() =>
                      projectId &&
                      void window.tsunami.revealProjectFile(
                        projectId,
                        open.path,
                      )
                    }
                  >
                    <AppIcon name="external" size={13} />
                  </IconButton>
                  <Button
                    type="button"
                    size="sm"
                    aria-pressed={wrap}
                    onClick={() => setWrap((value) => !value)}
                  >
                    {wrap ? (zh ? "不换行" : "No wrap") : zh ? "换行" : "Wrap"}
                  </Button>
                </div>
              </div>
            </header>
            {previewLoading && (
              <span className="file-preview-loading">
                {zh ? "读取中" : "Loading"}
              </span>
            )}
            <Suspense
              fallback={
                <span className="file-preview-loading">
                  {zh ? "加载编辑器" : "Loading editor"}
                </span>
              }
            >
              <CodeEditor
                projectId={projectId}
                path={open.path}
                text={open.text}
                revision={open.revision}
                readOnly={open.truncated}
                wrap={wrap}
                onDirtyChange={setDirty}
                onSave={saveFile}
              />
            </Suspense>
          </>
        ) : (
          <div className="file-explorer-empty-state file-explorer-preview-empty">
            <span className="file-explorer-empty-icon" aria-hidden="true">
              <AppIcon name="file" size={18} />
            </span>
            <EmptyState
              className="file-explorer-empty-body"
              title={zh ? "文件预览" : "File preview"}
              description={
                zh
                  ? "从左侧选择一个文件查看内容，文件夹可以展开或收起。"
                  : "Pick a file on the left to view it; folders expand and collapse."
              }
              action={
                <Button
                  type="button"
                  size="sm"
                  onClick={() => filterRef.current?.focus()}
                >
                  {zh ? "查找文件" : "Find a file"}
                </Button>
              }
            />
          </div>
        )}
      </div>
    </section>
  );
}
