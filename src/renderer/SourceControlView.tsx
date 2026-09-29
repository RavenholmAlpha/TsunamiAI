import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { GitBranch, Language, Project } from "../shared/contracts";
import { hunkPatch, parseFileDiff, sideBySide } from "./diffModel";
import { getFileIcon, parseGitLog, parseGitStatus } from "./gitUtils";
import { useConfirm } from "./ui";

export function SourceControlView({
  project,
  gitStatusRaw,
  gitLogRaw,
  loading,
  selectedFile,
  onSelectFile,
  onRefresh,
  language,
  aiCommitMessages = false,
}: {
  project?: Project;
  gitStatusRaw: string;
  gitLogRaw: string;
  loading: boolean;
  selectedFile: string | null;
  onSelectFile: (filePath: string, staged?: boolean) => void;
  onRefresh: () => void;
  language: Language;
  /** When true, draft the message with the active model instead of a local rule. */
  aiCommitMessages?: boolean;
}) {
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [commitMessage, setCommitMessage] = useState("");
  const [committing, setCommitting] = useState(false);
  const [initializing, setInitializing] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [stagedExpanded, setStagedExpanded] = useState(true);
  const [changesExpanded, setChangesExpanded] = useState(true);
  const [graphExpanded, setGraphExpanded] = useState(true);
  const [statusMessage, setStatusMessage] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  // Branch picker states
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [branches, setBranches] = useState<GitBranch[]>([]);
  const [branchFilter, setBranchFilter] = useState("");
  const [newBranchInput, setNewBranchInput] = useState("");
  const [isCreatingBranch, setIsCreatingBranch] = useState(false);
  const [switchingBranch, setSwitchingBranch] = useState(false);
  const [showCommitMenu, setShowCommitMenu] = useState(false);
  const [generating, setGenerating] = useState(false);

  const parsedStatus = useMemo(
    () => parseGitStatus(gitStatusRaw),
    [gitStatusRaw],
  );
  const parsedLog = useMemo(() => parseGitLog(gitLogRaw), [gitLogRaw]);

  // Load branches
  const fetchBranches = useCallback(async () => {
    if (!project?.id || !parsedStatus.isGitRepo) return;
    try {
      const res = (await window.tsunami.request("gitBranches", {
        projectId: project.id,
      })) as { branches?: GitBranch[] };
      if (res?.branches) {
        setBranches(res.branches);
      }
    } catch {
      // ignore
    }
  }, [project?.id, parsedStatus.isGitRepo]);

  useEffect(() => {
    if (branchMenuOpen) {
      void fetchBranches();
    }
  }, [branchMenuOpen, fetchBranches]);

  const showStatus = (text: string, isError = false) => {
    setStatusMessage({ text, isError });
    setTimeout(() => {
      setStatusMessage((current) => (current?.text === text ? null : current));
    }, 4000);
  };

  const handleInitRepo = async () => {
    if (!project?.id || initializing) return;
    try {
      setInitializing(true);
      const res = (await window.tsunami.request("gitInit", {
        projectId: project.id,
      })) as { success?: boolean; output?: string };
      if (res?.success === false) {
        showStatus(res.output || "Git init failed", true);
      } else {
        showStatus(
          language === "zh-CN"
            ? "Git 仓库初始化成功！"
            : "Git repository initialized successfully!",
        );
        onRefresh();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setInitializing(false);
    }
  };

  const handleStage = async (filePath: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!project?.id) return;
    try {
      await window.tsunami.request("gitStage", {
        projectId: project.id,
        filePath,
      });
      onRefresh();
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleStageAll = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!project?.id) return;
    try {
      await window.tsunami.request("gitStageAll", { projectId: project.id });
      onRefresh();
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleUnstage = async (filePath: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!project?.id) return;
    try {
      await window.tsunami.request("gitUnstage", {
        projectId: project.id,
        filePath,
      });
      onRefresh();
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleUnstageAll = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!project?.id) return;
    try {
      await window.tsunami.request("gitUnstageAll", { projectId: project.id });
      onRefresh();
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleDiscard = async (filePath: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!project?.id) return;
    const confirmPrompt =
      language === "zh-CN"
        ? `确定要放弃对 "${filePath}" 的更改吗？`
        : `Are you sure you want to discard changes in "${filePath}"?`;
    if (
      !(await confirm({
        title: confirmPrompt,
        danger: true,
        confirmLabel: language === "zh-CN" ? "放弃更改" : "Discard",
        cancelLabel: language === "zh-CN" ? "取消" : "Cancel",
      }))
    )
      return;

    try {
      await window.tsunami.request("gitDiscard", {
        projectId: project.id,
        filePath,
      });
      if (selectedFile === filePath) {
        onSelectFile("");
      }
      onRefresh();
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleDiscardAll = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!project?.id) return;
    const confirmPrompt =
      language === "zh-CN"
        ? "确定要放弃所有未暂存的更改吗？此操作无法撤销！"
        : "Are you sure you want to discard ALL uncommitted changes? This cannot be undone!";
    if (
      !(await confirm({
        title: confirmPrompt,
        danger: true,
        confirmLabel: language === "zh-CN" ? "全部放弃" : "Discard all",
        cancelLabel: language === "zh-CN" ? "取消" : "Cancel",
      }))
    )
      return;

    try {
      await window.tsunami.request("gitDiscardAll", { projectId: project.id });
      onSelectFile("");
      onRefresh();
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleCommit = async (andPush = false) => {
    if (!project?.id || committing) return;
    const hasStagedFiles = parsedStatus.stagedFiles.length > 0;
    const hasUnstagedFiles = parsedStatus.unstagedFiles.length > 0;
    if (!hasStagedFiles && !hasUnstagedFiles) return;

    const msg = commitMessage.trim();
    const targetFiles = hasStagedFiles
      ? parsedStatus.stagedFiles
      : parsedStatus.unstagedFiles;
    const finalMsg =
      msg ||
      `Update ${targetFiles
        .slice(0, 3)
        .map((f) => f.name)
        .join(", ")}${targetFiles.length > 3 ? "..." : ""}`;

    try {
      setCommitting(true);
      const res = (await window.tsunami.request("gitCommit", {
        projectId: project.id,
        message: finalMsg,
        autoStage: !hasStagedFiles,
      })) as { success?: boolean; output?: string };

      if (res?.success === false) {
        showStatus(res.output || "Commit failed", true);
      } else {
        setCommitMessage("");
        setShowCommitMenu(false);
        onRefresh();
        if (andPush) {
          await handlePush();
        }
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setCommitting(false);
    }
  };

  const handlePull = async () => {
    if (!project?.id || pulling) return;
    try {
      setPulling(true);
      const res = (await window.tsunami.request("gitPull", {
        projectId: project.id,
      })) as { success?: boolean; output?: string };
      if (res?.success === false) {
        showStatus(res.output || "Git pull failed", true);
      } else {
        showStatus(
          res?.output?.trim() ||
            (language === "zh-CN" ? "拉取成功" : "Pull successful"),
        );
        onRefresh();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setPulling(false);
    }
  };

  const handlePush = async () => {
    if (!project?.id || pushing) return;
    try {
      setPushing(true);
      const res = (await window.tsunami.request("gitPush", {
        projectId: project.id,
      })) as { success?: boolean; output?: string };
      if (res?.success === false) {
        showStatus(res.output || "Git push failed", true);
      } else {
        showStatus(
          res?.output?.trim() ||
            (language === "zh-CN" ? "推送成功" : "Push successful"),
        );
        onRefresh();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setPushing(false);
    }
  };

  const handleSwitchBranch = async (branchName: string) => {
    if (!project?.id || switchingBranch) return;
    try {
      setSwitchingBranch(true);
      const cleanName = branchName.replace(/^(origin|upstream)\//, "");
      const res = (await window.tsunami.request("gitCheckout", {
        projectId: project.id,
        branch: cleanName,
      })) as { success?: boolean; output?: string };
      if (res?.success === false) {
        showStatus(res.output || "Checkout failed", true);
      } else {
        setBranchMenuOpen(false);
        onRefresh();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSwitchingBranch(false);
    }
  };

  const handleCreateBranch = async () => {
    const branchName = newBranchInput.trim();
    if (!project?.id || !branchName || switchingBranch) return;
    try {
      setSwitchingBranch(true);
      const res = (await window.tsunami.request("gitCreateBranch", {
        projectId: project.id,
        branch: branchName,
      })) as { success?: boolean; output?: string };
      if (res?.success === false) {
        showStatus(res.output || "Create branch failed", true);
      } else {
        setNewBranchInput("");
        setIsCreatingBranch(false);
        setBranchMenuOpen(false);
        onRefresh();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSwitchingBranch(false);
    }
  };

  const fallbackMessage = () => {
    const sourceFiles =
      parsedStatus.stagedFiles.length > 0
        ? parsedStatus.stagedFiles
        : parsedStatus.unstagedFiles;
    if (sourceFiles.length === 0) return "";
    const names = sourceFiles.map((f) => f.name);
    const isStyleOnly = sourceFiles.every(
      (f) => f.ext === "css" || f.ext === "scss" || f.ext === "less",
    );
    const isDocOnly = sourceFiles.every(
      (f) => f.ext === "md" || f.ext === "txt",
    );
    const isFix = sourceFiles.some((f) => f.status === "D");
    const prefix = isFix
      ? "fix"
      : isStyleOnly
        ? "style"
        : isDocOnly
          ? "docs"
          : "feat";
    return `${prefix}: update ${names.slice(0, 3).join(", ")}${names.length > 3 ? " and more" : ""}`;
  };

  const handleGenerateMsg = async () => {
    const changed =
      parsedStatus.stagedFiles.length + parsedStatus.unstagedFiles.length;
    if (!project?.id || generating || changed === 0) return;
    setGenerating(true);
    try {
      if (aiCommitMessages) {
        const result = (await window.tsunami.request("generateCommitMessage", {
          projectId: project.id,
        })) as { message?: string };
        if (result?.message) {
          setCommitMessage(result.message);
          return;
        }
      }
      setCommitMessage(fallbackMessage());
      if (!aiCommitMessages)
        showStatus(
          language === "zh-CN"
            ? "已用本地规则生成。可在设置中开启 AI 提交说明。"
            : "Drafted locally. Enable AI commit messages in Settings.",
        );
    } catch (err) {
      setCommitMessage(fallbackMessage());
      showStatus(
        (language === "zh-CN"
          ? "AI 生成失败，已使用本地草稿："
          : "AI draft failed, used a local draft: ") +
          (err instanceof Error ? err.message : String(err)),
        true,
      );
    } finally {
      setGenerating(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void handleCommit();
    }
  };

  const filteredBranches = useMemo(() => {
    if (!branchFilter.trim()) return branches;
    return branches.filter((b) =>
      b.name.toLowerCase().includes(branchFilter.toLowerCase()),
    );
  }, [branches, branchFilter]);

  const hasStaged = parsedStatus.stagedFiles.length > 0;
  const hasUnstaged = parsedStatus.unstagedFiles.length > 0;
  const totalChanged =
    parsedStatus.stagedFiles.length + parsedStatus.unstagedFiles.length;

  return (
    <div className="sc-panel">
      {confirmDialog}
      {/* ─── Source Control Top Header ─── */}
      <div className="sc-header">
        <span className="sc-title">SOURCE CONTROL</span>
        <div className="sc-header-actions">
          {parsedStatus.isGitRepo && (
            <>
              {/* Branch Selector Button */}
              <button
                type="button"
                className="sc-branch-btn"
                onClick={() => setBranchMenuOpen((open) => !open)}
                title={
                  language === "zh-CN"
                    ? `当前分支: ${parsedStatus.branch || "main"} (点击切换)`
                    : `Branch: ${parsedStatus.branch || "main"} (click to switch)`
                }
              >
                <span className="sc-branch-icon">⑂</span>
                <span className="sc-branch-name">
                  {parsedStatus.branch || "main"}
                </span>
                <span className="sc-branch-arrow">▾</span>
              </button>

              {/* Pull button */}
              <button
                type="button"
                className="sc-icon-btn"
                onClick={handlePull}
                title={
                  language === "zh-CN"
                    ? `从远端拉取代码${parsedStatus.behind ? ` (落后 ${parsedStatus.behind} 个提交)` : ""}`
                    : `Pull from remote${parsedStatus.behind ? ` (${parsedStatus.behind} behind)` : ""}`
                }
                disabled={pulling || loading}
              >
                <span className={pulling ? "spin" : ""}>⤓</span>
                {parsedStatus.behind > 0 && (
                  <span className="sc-sync-badge-tiny">
                    {parsedStatus.behind}
                  </span>
                )}
              </button>

              {/* Push button */}
              <button
                type="button"
                className="sc-icon-btn"
                onClick={handlePush}
                title={
                  language === "zh-CN"
                    ? `推送到远端${parsedStatus.ahead ? ` (领先 ${parsedStatus.ahead} 个提交)` : ""}`
                    : `Push to remote${parsedStatus.ahead ? ` (${parsedStatus.ahead} ahead)` : ""}`
                }
                disabled={pushing || loading}
              >
                <span className={pushing ? "spin" : ""}>⤒</span>
                {parsedStatus.ahead > 0 && (
                  <span className="sc-sync-badge-tiny">
                    {parsedStatus.ahead}
                  </span>
                )}
              </button>
            </>
          )}

          {/* Refresh button */}
          <button
            type="button"
            className="sc-icon-btn"
            onClick={onRefresh}
            title={language === "zh-CN" ? "刷新状态" : "Refresh status"}
            disabled={loading || initializing}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="currentColor"
              className={loading || initializing ? "spin" : ""}
            >
              <path
                fillRule="evenodd"
                d="M8 2.5a5.487 5.487 0 0 0-4.131 1.869l1.204 1.204A.25.25 0 0 1 4.896 6H1.25A.25.25 0 0 1 1 5.75V2.104a.25.25 0 0 1 .427-.177l1.38 1.38A7.001 7.001 0 0 1 14.95 7.16a.75.75 0 1 1-1.49.178A5.5 5.5 0 0 0 8 2.5zM1.05 8.84a.75.75 0 0 1 1.49-.178A5.5 5.5 0 0 0 8 13.5a5.487 5.487 0 0 0 4.131-1.869l-1.204-1.204a.25.25 0 0 1 .177-.427h3.646a.25.25 0 0 1 .25.25v3.646a.25.25 0 0 1-.427.177l-1.38-1.38A7.001 7.001 0 0 1 1.05 8.84z"
              />
            </svg>
          </button>
        </div>
      </div>

      {/* ─── Branch Switcher Dropdown Modal ─── */}
      {branchMenuOpen && (
        <div className="sc-branch-picker-popup">
          <div className="sc-branch-picker-header">
            <span className="sc-branch-picker-title">
              {language === "zh-CN"
                ? "选择或创建分支"
                : "Select or Create Branch"}
            </span>
            <button
              type="button"
              className="sc-branch-picker-close"
              onClick={() => {
                setBranchMenuOpen(false);
                setIsCreatingBranch(false);
              }}
            >
              ✕
            </button>
          </div>

          <div className="sc-branch-picker-search-bar">
            <input
              type="text"
              className="sc-branch-search-input"
              placeholder={
                language === "zh-CN" ? "搜索分支..." : "Filter branches..."
              }
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              autoFocus
            />
          </div>

          <div className="sc-branch-list">
            {filteredBranches.map((b) => (
              <div
                key={b.name}
                className={`sc-branch-item ${b.current ? "current" : ""}`}
                onClick={() => !b.current && handleSwitchBranch(b.name)}
              >
                <span className="sc-branch-item-icon">
                  {b.current ? "✓" : b.isRemote ? "☁" : "⑂"}
                </span>
                <span className="sc-branch-item-name">{b.name}</span>
                {b.current && (
                  <span className="sc-branch-current-badge">HEAD</span>
                )}
              </div>
            ))}
            {filteredBranches.length === 0 && (
              <div className="sc-empty-msg">
                <small>
                  {language === "zh-CN" ? "无匹配分支" : "No matching branch"}
                </small>
              </div>
            )}
          </div>

          <div className="sc-branch-create-box">
            {!isCreatingBranch ? (
              <button
                type="button"
                className="sc-branch-new-btn"
                onClick={() => setIsCreatingBranch(true)}
              >
                ＋{" "}
                {language === "zh-CN"
                  ? "创建新分支..."
                  : "Create new branch..."}
              </button>
            ) : (
              <div className="sc-branch-create-row">
                <input
                  type="text"
                  className="sc-branch-create-input"
                  placeholder={
                    language === "zh-CN"
                      ? "新分支名称 (回车创建)"
                      : "New branch name (Enter to create)"
                  }
                  value={newBranchInput}
                  onChange={(e) => setNewBranchInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleCreateBranch();
                    } else if (e.key === "Escape") {
                      setIsCreatingBranch(false);
                    }
                  }}
                  autoFocus
                />
                <button
                  type="button"
                  className="sc-branch-confirm-btn"
                  onClick={handleCreateBranch}
                  disabled={!newBranchInput.trim() || switchingBranch}
                >
                  {language === "zh-CN" ? "创建" : "Create"}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ─── Banner Notice for feedback/errors ─── */}
      {statusMessage && (
        <div
          className={`sc-banner-notice ${statusMessage.isError ? "error" : "success"}`}
        >
          <span>{statusMessage.text}</span>
          <button type="button" onClick={() => setStatusMessage(null)}>
            ✕
          </button>
        </div>
      )}

      <div className="sc-scroll-body">
        {/* If the current project is NOT a Git repository, show the Initialize Git Repository prompt */}
        {!parsedStatus.isGitRepo ? (
          <div className="sc-uninitialized-view">
            <div className="sc-uninitialized-icon-circle">
              <svg
                width="24"
                height="24"
                viewBox="0 0 16 16"
                fill="currentColor"
              >
                <path
                  fillRule="evenodd"
                  clipRule="evenodd"
                  d="M11.75 1.5a2.25 2.25 0 1 0-1.748 3.666 4.25 4.25 0 0 1-3.415 3.395 2.25 2.25 0 1 0-1.087 1.488V5.951A2.25 2.25 0 1 0 4 3.75a2.25 2.25 0 0 0 1.5 2.122v4.256A2.25 2.25 0 1 0 6.913 11.8a5.75 5.75 0 0 0 4.337-4.55 2.25 2.25 0 1 0 .5-4.75zM4 2.5a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5zm1.25 11a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0zm6.5-9.75a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5z"
                />
              </svg>
            </div>
            <h3>
              {language === "zh-CN"
                ? "初始化 Git 仓库"
                : "Initialize Repository"}
            </h3>
            <p className="sc-uninitialized-desc">
              {language === "zh-CN"
                ? `当前目录 "${project?.name || ""}" 尚未配置为 Git 仓库。初始化后即可使用更改追踪、版本历史、提交与差异对比。`
                : `The folder "${project?.name || ""}" is not a Git repository yet. Initialize it to enable source control features.`}
            </p>
            <button
              type="button"
              className="sc-init-repo-btn"
              onClick={handleInitRepo}
              disabled={initializing}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="currentColor"
              >
                <path
                  fillRule="evenodd"
                  clipRule="evenodd"
                  d="M11.75 1.5a2.25 2.25 0 1 0-1.748 3.666 4.25 4.25 0 0 1-3.415 3.395 2.25 2.25 0 1 0-1.087 1.488V5.951A2.25 2.25 0 1 0 4 3.75a2.25 2.25 0 0 0 1.5 2.122v4.256A2.25 2.25 0 1 0 6.913 11.8a5.75 5.75 0 0 0 4.337-4.55 2.25 2.25 0 1 0 .5-4.75z"
                />
              </svg>
              <span>
                {initializing
                  ? language === "zh-CN"
                    ? "正在初始化…"
                    : "Initializing…"
                  : language === "zh-CN"
                    ? "初始化 Git 仓库"
                    : "Initialize Repository"}
              </span>
            </button>
            <div className="sc-uninitialized-path" title={project?.rootPath}>
              <code>{project?.rootPath}</code>
            </div>
          </div>
        ) : (
          <>
            {/* ─── Changes Top Section Bar with Mini-Icons ─── */}
            <div className="sc-section-bar">
              <div className="sc-section-bar-left">
                <span className="sc-section-chevron">⌄</span>
                <span className="sc-section-bar-title">
                  {language === "zh-CN" ? "源代码管理" : "Source Control"}
                </span>
              </div>
              <div className="sc-section-bar-right">
                <button
                  type="button"
                  className="sc-mini-icon-btn"
                  onClick={() => void handleGenerateMsg()}
                  title={
                    language === "zh-CN"
                      ? "智能生成提交说明"
                      : "Generate commit message"
                  }
                  disabled={totalChanged === 0 || generating}
                >
                  {generating ? "…" : "✦"}
                </button>
                <button
                  type="button"
                  className="sc-mini-icon-btn"
                  onClick={handlePull}
                  title={
                    language === "zh-CN"
                      ? "拉取远程代码 (Pull)"
                      : "Pull from remote"
                  }
                  disabled={pulling}
                >
                  <span className={pulling ? "spin" : ""}>⤓</span>
                </button>
                <button
                  type="button"
                  className="sc-mini-icon-btn"
                  onClick={handlePush}
                  title={
                    language === "zh-CN"
                      ? "推送本地提交 (Push)"
                      : "Push to remote"
                  }
                  disabled={pushing}
                >
                  <span className={pushing ? "spin" : ""}>⤒</span>
                </button>
                <button
                  type="button"
                  className="sc-mini-icon-btn"
                  title={language === "zh-CN" ? "提交图" : "Graph"}
                  onClick={() => setGraphExpanded(!graphExpanded)}
                >
                  ⑂
                </button>
                <button
                  type="button"
                  className="sc-mini-icon-btn"
                  title={
                    hasStaged
                      ? language === "zh-CN"
                        ? "提交已暂存更改"
                        : "Commit Staged"
                      : language === "zh-CN"
                        ? "全部暂存并提交"
                        : "Commit All"
                  }
                  onClick={() => handleCommit(false)}
                  disabled={committing || totalChanged === 0}
                >
                  ✓
                </button>
                <button
                  type="button"
                  className="sc-mini-icon-btn"
                  title={language === "zh-CN" ? "刷新" : "Refresh"}
                  onClick={onRefresh}
                  disabled={loading}
                >
                  ↺
                </button>
              </div>
            </div>

            {/* ─── Commit Input Box ─── */}
            <div className="sc-commit-container">
              <div className="sc-commit-input-wrapper">
                <textarea
                  className="sc-commit-textarea"
                  placeholder={`Message (Ctrl+Enter to commit on "${parsedStatus.branch || "main"}")`}
                  value={commitMessage}
                  onChange={(e) => setCommitMessage(e.target.value)}
                  onKeyDown={handleKeyDown}
                  rows={2}
                />
                <button
                  type="button"
                  className="sc-generate-btn"
                  onClick={() => void handleGenerateMsg()}
                  title={
                    language === "zh-CN"
                      ? "智能生成提交说明"
                      : "Generate commit message"
                  }
                  disabled={totalChanged === 0 || generating}
                >
                  <span>
                    {generating
                      ? language === "zh-CN"
                        ? "生成中"
                        : "Drafting"
                      : "Generate"}
                  </span>
                  <span className="sc-sparkle">✦</span>
                </button>
              </div>

              <div className="sc-commit-btn-group">
                <button
                  type="button"
                  className="sc-commit-btn"
                  onClick={() => handleCommit(false)}
                  disabled={committing || totalChanged === 0}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 16 16"
                    fill="currentColor"
                  >
                    <path
                      fillRule="evenodd"
                      d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0z"
                    />
                  </svg>
                  <span>
                    {committing
                      ? language === "zh-CN"
                        ? "提交中…"
                        : "Committing…"
                      : hasStaged
                        ? language === "zh-CN"
                          ? `提交已暂存更改 (${parsedStatus.stagedFiles.length})`
                          : `Commit Staged (${parsedStatus.stagedFiles.length})`
                        : language === "zh-CN"
                          ? `全部暂存并提交 (${parsedStatus.unstagedFiles.length})`
                          : `Commit All (${parsedStatus.unstagedFiles.length})`}
                  </span>
                </button>
                <button
                  type="button"
                  className="sc-commit-dropdown-btn"
                  title={
                    language === "zh-CN" ? "更多提交选项" : "Commit options"
                  }
                  onClick={() => setShowCommitMenu((open) => !open)}
                  disabled={committing || totalChanged === 0}
                >
                  ▾
                </button>
              </div>

              {/* Commit Dropdown Menu */}
              {showCommitMenu && (
                <div className="sc-commit-dropdown-menu">
                  <button
                    type="button"
                    className="sc-commit-menu-item"
                    onClick={() => handleCommit(true)}
                  >
                    <span>✓ & ⤒</span>
                    <span>
                      {language === "zh-CN"
                        ? "提交并推送到远端 (Commit & Push)"
                        : "Commit & Push"}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="sc-commit-menu-item"
                    onClick={handleStageAll}
                    disabled={!hasUnstaged}
                  >
                    <span>＋</span>
                    <span>
                      {language === "zh-CN"
                        ? "暂存所有更改 (Stage All)"
                        : "Stage All"}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="sc-commit-menu-item"
                    onClick={handleUnstageAll}
                    disabled={!hasStaged}
                  >
                    <span>－</span>
                    <span>
                      {language === "zh-CN"
                        ? "取消所有暂存 (Unstage All)"
                        : "Unstage All"}
                    </span>
                  </button>
                </div>
              )}
            </div>

            {/* ─── SECTION 1: Staged Changes (已暂存的更改) ─── */}
            {hasStaged && (
              <div className="sc-accordion">
                <div
                  className="sc-accordion-header"
                  onClick={() => setStagedExpanded(!stagedExpanded)}
                >
                  <div className="sc-accordion-title">
                    <span className="sc-chevron">
                      {stagedExpanded ? "⌄" : "›"}
                    </span>
                    <span>
                      {language === "zh-CN" ? "已暂存的更改" : "Staged Changes"}
                    </span>
                    <span className="sc-badge-count staged">
                      {parsedStatus.stagedFiles.length}
                    </span>
                  </div>
                  <div
                    className="sc-accordion-actions"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      className="sc-item-icon-btn"
                      onClick={handleUnstageAll}
                      title={
                        language === "zh-CN"
                          ? "取消暂存所有更改"
                          : "Unstage All Changes"
                      }
                    >
                      －
                    </button>
                  </div>
                </div>

                {stagedExpanded && (
                  <div className="sc-file-list">
                    {parsedStatus.stagedFiles.map((file) => {
                      const fileIcon = getFileIcon(file.ext);
                      const isSelected = selectedFile === file.path;

                      return (
                        <div
                          key={`staged-${file.path}`}
                          className={`sc-file-row ${isSelected ? "selected" : ""}`}
                          onClick={() => onSelectFile(file.path, true)}
                          title={`${file.path} (Staged)`}
                        >
                          <div className="sc-file-left">
                            <span
                              className={`sc-syntax-icon ${fileIcon.isCode ? "code-font" : ""}`}
                              style={{ color: fileIcon.color }}
                            >
                              {fileIcon.symbol}
                            </span>
                            <span className="sc-file-name">{file.name}</span>
                            {file.dir && (
                              <span className="sc-file-dir">{file.dir}</span>
                            )}
                          </div>

                          <div className="sc-file-right">
                            <div className="sc-file-hover-tools">
                              <button
                                type="button"
                                className="sc-file-tool-btn"
                                title={
                                  language === "zh-CN" ? "取消暂存" : "Unstage"
                                }
                                onClick={(e) => handleUnstage(file.path, e)}
                              >
                                －
                              </button>
                            </div>
                            <span
                              className={`sc-status-tag status-${file.status}`}
                            >
                              {file.status}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* ─── SECTION 2: Changes (未暂存的更改) ─── */}
            <div className="sc-accordion">
              <div
                className="sc-accordion-header"
                onClick={() => setChangesExpanded(!changesExpanded)}
              >
                <div className="sc-accordion-title">
                  <span className="sc-chevron">
                    {changesExpanded ? "⌄" : "›"}
                  </span>
                  <span>{language === "zh-CN" ? "更改" : "Changes"}</span>
                  {parsedStatus.unstagedFiles.length > 0 && (
                    <span className="sc-badge-count">
                      {parsedStatus.unstagedFiles.length}
                    </span>
                  )}
                </div>
                <div
                  className="sc-accordion-actions"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="sc-item-icon-btn"
                    onClick={handleDiscardAll}
                    title={
                      language === "zh-CN"
                        ? "放弃所有更改"
                        : "Discard All Changes"
                    }
                    disabled={!hasUnstaged}
                  >
                    ↺
                  </button>
                  <button
                    type="button"
                    className="sc-item-icon-btn"
                    onClick={handleStageAll}
                    title={
                      language === "zh-CN"
                        ? "暂存所有更改"
                        : "Stage All Changes"
                    }
                    disabled={!hasUnstaged}
                  >
                    ＋
                  </button>
                </div>
              </div>

              {changesExpanded && (
                <div className="sc-file-list">
                  {parsedStatus.unstagedFiles.map((file) => {
                    const fileIcon = getFileIcon(file.ext);
                    const isSelected = selectedFile === file.path;

                    return (
                      <div
                        key={`unstaged-${file.path}`}
                        className={`sc-file-row ${isSelected ? "selected" : ""}`}
                        onClick={() => onSelectFile(file.path, false)}
                        title={file.path}
                      >
                        <div className="sc-file-left">
                          <span
                            className={`sc-syntax-icon ${fileIcon.isCode ? "code-font" : ""}`}
                            style={{ color: fileIcon.color }}
                          >
                            {fileIcon.symbol}
                          </span>
                          <span className="sc-file-name">{file.name}</span>
                          {file.dir && (
                            <span className="sc-file-dir">{file.dir}</span>
                          )}
                        </div>

                        <div className="sc-file-right">
                          <div className="sc-file-hover-tools">
                            <button
                              type="button"
                              className="sc-file-tool-btn"
                              title={
                                language === "zh-CN" ? "放弃更改" : "Discard"
                              }
                              onClick={(e) => handleDiscard(file.path, e)}
                            >
                              ↺
                            </button>
                            <button
                              type="button"
                              className="sc-file-tool-btn"
                              title={
                                language === "zh-CN" ? "暂存更改" : "Stage"
                              }
                              onClick={(e) => handleStage(file.path, e)}
                            >
                              ＋
                            </button>
                          </div>
                          <span
                            className={`sc-status-tag status-${file.status}`}
                          >
                            {file.status}
                          </span>
                        </div>
                      </div>
                    );
                  })}

                  {parsedStatus.unstagedFiles.length === 0 && !hasStaged && (
                    <div className="sc-empty-msg">
                      <small>
                        {language === "zh-CN"
                          ? "工作区无未提交更改"
                          : "No uncommitted changes"}
                      </small>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* ─── SECTION 3: Graph (VS Code Git Graph) ─── */}
            <div className="sc-accordion">
              <div
                className="sc-accordion-header"
                onClick={() => setGraphExpanded(!graphExpanded)}
              >
                <div className="sc-accordion-title">
                  <span className="sc-chevron">
                    {graphExpanded ? "⌄" : "›"}
                  </span>
                  <span>{language === "zh-CN" ? "提交历史" : "Graph"}</span>
                </div>
                <div
                  className="sc-graph-subbar"
                  onClick={(e) => e.stopPropagation()}
                >
                  <span
                    className="sc-graph-icon"
                    title={
                      language === "zh-CN" ? "刷新历史" : "Refresh commits"
                    }
                    onClick={onRefresh}
                  >
                    ↺
                  </span>
                </div>
              </div>

              {graphExpanded && (
                <div className="sc-graph-body">
                  {parsedStatus.ahead > 0 && (
                    <div className="sc-graph-node-row outgoing">
                      <span className="sc-graph-node-dot outgoing">◌</span>
                      <span className="sc-graph-text-main">
                        {language === "zh-CN"
                          ? `待推送 (${parsedStatus.ahead})`
                          : `Outgoing (${parsedStatus.ahead})`}
                      </span>
                      <span className="sc-graph-branch-label">
                        {parsedStatus.branch}
                      </span>
                    </div>
                  )}

                  {parsedLog.map((commit, idx) => {
                    const isFirst = idx === 0;
                    return (
                      <div
                        key={commit.hash || idx}
                        className="sc-graph-node-row"
                        title={`${commit.hash}: ${commit.subject} (${commit.author})`}
                      >
                        <span
                          className={`sc-graph-node-dot ${isFirst ? "head" : "commit"}`}
                        >
                          {isFirst ? "◎" : "●"}
                        </span>
                        <span className="sc-graph-commit-title">
                          {commit.subject}
                        </span>
                        <span className="sc-graph-commit-author">
                          {commit.author}
                        </span>

                        {commit.branchName && (
                          <span className="sc-graph-pill head">
                            ◎ {commit.branchName}
                          </span>
                        )}
                        {commit.upstreamName && (
                          <span className="sc-graph-pill upstream">
                            ☁ {commit.upstreamName}
                          </span>
                        )}
                      </div>
                    );
                  })}

                  {parsedLog.length === 0 && (
                    <div className="sc-empty-msg">
                      <small>
                        {language === "zh-CN"
                          ? "暂无提交记录"
                          : "No commit history"}
                      </small>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function DiffViewer({
  filePath,
  isStaged = false,
  diffText,
  language,
  onClose,
  onStage,
  onUnstage,
  onDiscard,
  onApplyHunk,
}: {
  filePath: string;
  isStaged?: boolean;
  diffText: string;
  language: Language;
  onClose: () => void;
  onStage?: () => void;
  onUnstage?: () => void;
  onDiscard?: () => void;
  /** Stage (or unstage, when the diff is staged) a single-hunk patch. */
  onApplyHunk?: (patch: string, reverse: boolean) => void;
}) {
  const zh = language === "zh-CN";
  const [split, setSplit] = React.useState(false);
  const parsed = React.useMemo(() => parseFileDiff(diffText), [diffText]);
  const isNotRepo =
    diffText.includes("not a git repository") ||
    diffText.includes("Not a git repository");

  const lines = diffText.split(/\r?\n/);
  return (
    <div className="diff-viewer-container">
      <div className="diff-viewer-header">
        <div className="diff-viewer-title-group">
          <span className="diff-viewer-icon">∆</span>
          <span className="diff-viewer-path">{filePath}</span>
          <span
            className={
              isStaged
                ? "diff-viewer-staged-tag"
                : "diff-viewer-working-tree-tag"
            }
          >
            {isStaged
              ? language === "zh-CN"
                ? "已暂存 (Index)"
                : "Staged"
              : language === "zh-CN"
                ? "工作区 (Working Tree)"
                : "Working Tree"}
          </span>
        </div>
        <div className="diff-viewer-actions">
          {/* Stage / Unstage button */}
          {isStaged && onUnstage && (
            <button
              type="button"
              className="diff-action-btn"
              onClick={onUnstage}
              title={
                language === "zh-CN"
                  ? "取消暂存该文件"
                  : "Unstage changes for this file"
              }
            >
              － {language === "zh-CN" ? "取消暂存" : "Unstage"}
            </button>
          )}
          {!isStaged && onStage && (
            <button
              type="button"
              className="diff-action-btn"
              onClick={onStage}
              title={
                language === "zh-CN"
                  ? "暂存该文件"
                  : "Stage changes for this file"
              }
            >
              <span aria-hidden="true">＋</span>{" "}
              {language === "zh-CN" ? "暂存更改" : "Stage"}
            </button>
          )}

          {/* Discard button (only for unstaged) */}
          {!isStaged && onDiscard && !isNotRepo && (
            <button
              type="button"
              className="diff-action-btn discard"
              onClick={onDiscard}
              title={
                language === "zh-CN" ? "放弃此文件更改" : "Discard changes"
              }
            >
              ↺ {language === "zh-CN" ? "放弃更改" : "Discard"}
            </button>
          )}

          <button
            type="button"
            className="diff-action-btn"
            aria-pressed={split}
            onClick={() => setSplit((v) => !v)}
          >
            {split ? (zh ? "统一视图" : "Unified") : zh ? "并排视图" : "Split"}
          </button>
          {/* Close / Back to Chat button */}
          <button
            type="button"
            className="diff-action-btn close"
            onClick={onClose}
            title={language === "zh-CN" ? "返回对话" : "Back to Chat"}
          >
            ✕ {language === "zh-CN" ? "返回对话" : "Back to Chat"}
          </button>
        </div>
      </div>
      <div className="diff-viewer-body">
        {isNotRepo ? (
          <div className="diff-empty-notice">
            {language === "zh-CN"
              ? "当前项目尚未初始化为 Git 仓库"
              : "Project is not a Git repository"}
          </div>
        ) : (
          <>
            {parsed.hunks.length > 0 && (split || onApplyHunk)
              ? parsed.hunks.map((hunk, hunkIndex) => (
                  <div
                    className="diff-hunk"
                    key={`${hunk.header}-${hunkIndex}`}
                  >
                    <div className="diff-line diff-line-hunk diff-hunk-head">
                      <span className="diff-line-content">{hunk.header}</span>
                      {onApplyHunk && (
                        <button
                          type="button"
                          className="diff-hunk-action"
                          onClick={() =>
                            onApplyHunk(hunkPatch(parsed, hunkIndex), isStaged)
                          }
                        >
                          {isStaged
                            ? zh
                              ? "取消暂存此块"
                              : "Unstage hunk"
                            : zh
                              ? "暂存此块"
                              : "Stage hunk"}
                        </button>
                      )}
                    </div>
                    {split ? (
                      <div className="diff-split">
                        {sideBySide(hunk).map((row, rowIndex) => (
                          <div className="diff-split-row" key={rowIndex}>
                            <span className="diff-line-num">
                              {row.left?.num ?? ""}
                            </span>
                            <span
                              className={`diff-split-cell ${row.left ? (row.left.kind === "del" ? "diff-line-deletion" : "") : "diff-split-empty"}`}
                            >
                              {row.left?.text ?? ""}
                            </span>
                            <span className="diff-line-num">
                              {row.right?.num ?? ""}
                            </span>
                            <span
                              className={`diff-split-cell ${row.right ? (row.right.kind === "add" ? "diff-line-addition" : "") : "diff-split-empty"}`}
                            >
                              {row.right?.text ?? ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      hunk.lines.map((line, idx) => (
                        <div
                          key={idx}
                          className={`diff-line diff-line-${line.startsWith("+") ? "addition" : line.startsWith("-") ? "deletion" : "context"}`}
                        >
                          <span className="diff-line-content">
                            {line || " "}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                ))
              : lines.map((line, idx) => {
                  let lineType = "context";
                  if (line.startsWith("+") && !line.startsWith("+++"))
                    lineType = "addition";
                  else if (line.startsWith("-") && !line.startsWith("---"))
                    lineType = "deletion";
                  else if (line.startsWith("@@")) lineType = "hunk";

                  return (
                    <div
                      key={idx}
                      className={`diff-line diff-line-${lineType}`}
                    >
                      <span className="diff-line-num">{idx + 1}</span>
                      <span className="diff-line-content">{line || " "}</span>
                    </div>
                  );
                })}
            {diffText.trim().length === 0 && (
              <div className="diff-empty-notice">
                {language === "zh-CN"
                  ? "此文件暂无更改"
                  : "No changes in this file"}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
