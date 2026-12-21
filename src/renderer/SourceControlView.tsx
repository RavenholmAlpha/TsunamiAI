import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { GitBranch, Language, Project } from "../shared/contracts";
import { AppIcon } from "./AppIcons";
import {
  diffStats,
  hunkPatch,
  parseFileDiff,
  sideBySide,
  unifiedLines,
} from "./diffModel";
import {
  buildFileTree,
  type ChangedFile,
  type CommitItem,
  type FileTreeNode,
  type GitCommitDetail,
  type GitStashItem,
  getFileIcon,
  parseGitLog,
  parseGitStatus,
} from "./gitUtils";
import { SegmentedControl, Switch, useConfirm } from "./ui";
import { ContextMenu, type ContextMenuItem } from "./ui/ContextMenu";
import { describeFailure } from "./ui/TechnicalErrorDetails";

export interface CustomDiffPayload {
  title: string;
  subtitle?: string;
  diffText: string;
  readOnly?: boolean;
}

type MenuState = {
  x: number;
  y: number;
  items: ContextMenuItem[];
  label: string;
} | null;

export function SourceControlView({
  project,
  gitStatusRaw,
  gitLogRaw,
  loading,
  selectedFile,
  onSelectFile,
  onOpenCustomDiff,
  onRevealFile,
  onRefresh,
  onOpenPullRequests,
  language,
  aiCommitMessages = false,
}: {
  project?: Project;
  gitStatusRaw: string;
  gitLogRaw: string;
  loading: boolean;
  selectedFile: string | null;
  onSelectFile: (filePath: string, staged?: boolean) => void;
  onOpenCustomDiff?: (payload: CustomDiffPayload) => void;
  onRevealFile?: (filePath: string) => void;
  onRefresh: () => void;
  onOpenPullRequests?: () => void;
  language: Language;
  /** When true, draft the message with the active model instead of a local rule. */
  aiCommitMessages?: boolean;
}) {
  const zh = language === "zh-CN";
  const { confirm, dialog: confirmDialog } = useConfirm();

  // Commit & busy states
  const [commitMessage, setCommitMessage] = useState("");
  const [committing, setCommitting] = useState(false);
  const [initializing, setInitializing] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [generating, setGenerating] = useState(false);

  // View preferences
  const [viewMode, setViewMode] = useState<"tree" | "list">("tree");
  const [showFilter, setShowFilter] = useState(false);
  const [fileFilter, setFileFilter] = useState("");
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>(
    {},
  );

  // Accordion states
  const [conflictsExpanded, setConflictsExpanded] = useState(true);
  const [stagedExpanded, setStagedExpanded] = useState(true);
  const [changesExpanded, setChangesExpanded] = useState(true);
  const [stashesExpanded, setStashesExpanded] = useState(false);
  const [graphExpanded, setGraphExpanded] = useState(true);

  // Feedback banner
  const [statusMessage, setStatusMessage] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  // Branch picker (portaled)
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [branches, setBranches] = useState<GitBranch[]>([]);
  const [branchFilter, setBranchFilter] = useState("");
  const [newBranchInput, setNewBranchInput] = useState("");
  const [isCreatingBranch, setIsCreatingBranch] = useState(false);
  const [switchingBranch, setSwitchingBranch] = useState(false);
  const branchBtnRef = useRef<HTMLButtonElement>(null);
  const branchPopupRef = useRef<HTMLDivElement>(null);
  const branchFilterRef = useRef<HTMLInputElement>(null);
  const [branchPopupPos, setBranchPopupPos] = useState<{
    left: number;
    top: number;
    width: number;
  }>();

  // Stash states
  const [stashes, setStashes] = useState<GitStashItem[]>([]);
  const [showStashForm, setShowStashForm] = useState(false);
  const [stashMessage, setStashMessage] = useState("");
  const [stashIncludeUntracked, setStashIncludeUntracked] = useState(true);
  const [stashing, setStashing] = useState(false);

  // Commit graph detail inspection
  const [expandedCommit, setExpandedCommit] = useState<string | null>(null);
  const [commitDetails, setCommitDetails] = useState<
    Record<string, GitCommitDetail>
  >({});
  const [loadingCommitHash, setLoadingCommitHash] = useState<string | null>(
    null,
  );

  // Unified ContextMenu state (used for header "...", commit split menu, file & commit right-click)
  const [contextMenu, setContextMenu] = useState<MenuState>(null);

  const parsedStatus = useMemo(
    () => parseGitStatus(gitStatusRaw),
    [gitStatusRaw],
  );
  const parsedLog = useMemo(() => parseGitLog(gitLogRaw), [gitLogRaw]);

  const showStatus = useCallback(
    (message: string, isError = false) => {
      const shown = {
        text: isError ? describeFailure(message, language) : message,
        isError,
      };
      setStatusMessage(shown);
      window.setTimeout(() => {
        setStatusMessage((current) => (current === shown ? null : current));
      }, 4200);
    },
    [language],
  );

  const fetchBranches = useCallback(async () => {
    if (!project?.id || !parsedStatus.isGitRepo) return;
    try {
      const res = (await window.tsunami.request("gitBranches", {
        projectId: project.id,
      })) as { branches?: GitBranch[] };
      if (Array.isArray(res?.branches)) {
        setBranches(res.branches);
      }
    } catch {
      // ignore
    }
  }, [project?.id, parsedStatus.isGitRepo]);

  const fetchStashes = useCallback(async () => {
    if (!project?.id || !parsedStatus.isGitRepo) return;
    try {
      const res = (await window.tsunami.request("gitStashList", {
        projectId: project.id,
      })) as { stashes?: GitStashItem[] };
      if (Array.isArray(res?.stashes)) {
        setStashes(res.stashes);
        if (res.stashes.length > 0) {
          setStashesExpanded((prev) => prev || res.stashes!.length > 0);
        }
      }
    } catch {
      // ignore
    }
  }, [project?.id, parsedStatus.isGitRepo]);

  useEffect(() => {
    void fetchStashes();
  }, [fetchStashes, gitStatusRaw]);

  useEffect(() => {
    if (branchMenuOpen) {
      void fetchBranches();
    }
  }, [branchMenuOpen, fetchBranches]);

  // Position portaled branch picker below trigger
  const placeBranchPopup = useCallback(() => {
    const btn = branchBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const width = Math.min(286, window.innerWidth - 16);
    const left = Math.max(
      8,
      Math.min(rect.left, window.innerWidth - width - 8),
    );
    setBranchPopupPos({ left, top: rect.bottom + 6, width });
  }, []);

  useLayoutEffect(() => {
    if (branchMenuOpen) placeBranchPopup();
  }, [branchMenuOpen, placeBranchPopup]);

  // The popup is hidden until it is placed, and a hidden field takes no focus.
  const branchMenuPlaced = branchMenuOpen && Boolean(branchPopupPos);
  useEffect(() => {
    if (branchMenuPlaced) branchFilterRef.current?.focus();
  }, [branchMenuPlaced]);

  useEffect(() => {
    if (!branchMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        !branchBtnRef.current?.contains(target) &&
        !branchPopupRef.current?.contains(target)
      ) {
        setBranchMenuOpen(false);
        setIsCreatingBranch(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setBranchMenuOpen(false);
        setIsCreatingBranch(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", placeBranchPopup);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", placeBranchPopup);
    };
  }, [branchMenuOpen, placeBranchPopup]);

  const refreshAll = useCallback(() => {
    onRefresh();
    void fetchStashes();
    if (branchMenuOpen) void fetchBranches();
  }, [onRefresh, fetchStashes, branchMenuOpen, fetchBranches]);

  // ── Git Operations ────────────────────────────────────────────────────────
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
        showStatus(zh ? "Git 仓库初始化成功" : "Git repository initialized");
        refreshAll();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setInitializing(false);
    }
  };

  const stageFiles = async (paths: string[]) => {
    if (!project?.id || paths.length === 0) return;
    try {
      for (const filePath of paths) {
        await window.tsunami.request("gitStage", {
          projectId: project.id,
          filePath,
        });
      }
      refreshAll();
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const unstageFiles = async (paths: string[]) => {
    if (!project?.id || paths.length === 0) return;
    try {
      for (const filePath of paths) {
        await window.tsunami.request("gitUnstage", {
          projectId: project.id,
          filePath,
        });
      }
      refreshAll();
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleStageAll = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!project?.id) return;
    try {
      await window.tsunami.request("gitStageAll", { projectId: project.id });
      refreshAll();
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleUnstageAll = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!project?.id) return;
    try {
      await window.tsunami.request("gitUnstageAll", { projectId: project.id });
      refreshAll();
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const discardFiles = async (paths: string[], label?: string) => {
    if (!project?.id || paths.length === 0) return;
    const desc =
      label ??
      (paths.length === 1
        ? paths[0]
        : zh
          ? `${paths.length} 个文件`
          : `${paths.length} files`);
    const ok = await confirm({
      title: zh
        ? `确定要放弃对 "${desc}" 的更改吗？`
        : `Discard changes in "${desc}"?`,
      description: zh
        ? "未跟踪的文件会被永久删除，且无法恢复。"
        : "Untracked files will be deleted permanently and cannot be recovered.",
      danger: true,
      confirmLabel: zh ? "放弃更改" : "Discard",
      cancelLabel: zh ? "取消" : "Cancel",
    });
    if (!ok) return;
    try {
      for (const filePath of paths) {
        await window.tsunami.request("gitDiscard", {
          projectId: project.id,
          filePath,
        });
        if (selectedFile === filePath) onSelectFile("");
      }
      refreshAll();
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleDiscardAll = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!project?.id) return;
    const ok = await confirm({
      title: zh
        ? "确定要放弃所有未暂存的更改吗？"
        : "Discard ALL uncommitted changes?",
      description: zh
        ? "工作区修改和未跟踪文件将被彻底清除，无法撤销。"
        : "All unstaged edits and untracked files will be permanently lost.",
      danger: true,
      confirmLabel: zh ? "全部放弃" : "Discard all",
      cancelLabel: zh ? "取消" : "Cancel",
    });
    if (!ok) return;
    try {
      await window.tsunami.request("gitDiscardAll", { projectId: project.id });
      onSelectFile("");
      refreshAll();
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleFetch = async () => {
    if (!project?.id || fetching) return;
    try {
      setFetching(true);
      const res = (await window.tsunami.request("gitFetch", {
        projectId: project.id,
      })) as { success?: boolean; output?: string };
      if (res?.success === false) {
        showStatus(res.output || "Git fetch failed", true);
      } else {
        showStatus(zh ? "已从远端抓取最新状态" : "Fetched latest from remote");
        refreshAll();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setFetching(false);
    }
  };

  const handlePull = async () => {
    if (!project?.id || syncing) return;
    try {
      setSyncing(true);
      const res = (await window.tsunami.request("gitPull", {
        projectId: project.id,
      })) as { success?: boolean; output?: string };
      if (res?.success === false) {
        showStatus(res.output || "Git pull failed", true);
      } else {
        showStatus(
          res?.output?.trim() || (zh ? "拉取成功" : "Pull successful"),
        );
        refreshAll();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSyncing(false);
    }
  };

  const handlePush = async () => {
    if (!project?.id || syncing) return;
    try {
      setSyncing(true);
      const res = (await window.tsunami.request("gitPush", {
        projectId: project.id,
      })) as { success?: boolean; output?: string };
      if (res?.success === false) {
        showStatus(res.output || "Git push failed", true);
      } else {
        showStatus(
          res?.output?.trim() || (zh ? "推送成功" : "Push successful"),
        );
        refreshAll();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSyncing(false);
    }
  };

  const handleSync = async () => {
    if (!project?.id || syncing) return;
    try {
      setSyncing(true);
      const pullRes = (await window.tsunami.request("gitPull", {
        projectId: project.id,
      })) as { success?: boolean; output?: string };
      if (pullRes?.success === false) {
        showStatus(pullRes.output || "Sync pull failed", true);
        return;
      }
      const pushRes = (await window.tsunami.request("gitPush", {
        projectId: project.id,
      })) as { success?: boolean; output?: string };
      if (pushRes?.success === false) {
        showStatus(pushRes.output || "Sync push failed", true);
        return;
      }
      showStatus(zh ? "同步完成（已拉取并推送）" : "Synced with remote");
      refreshAll();
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSyncing(false);
    }
  };

  const handleCommit = async (
    postAction: "none" | "push" | "sync" = "none",
  ) => {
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
        showStatus(zh ? "提交成功" : "Committed changes");
        refreshAll();
        if (postAction === "push") await handlePush();
        else if (postAction === "sync") await handleSync();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setCommitting(false);
    }
  };

  const handleAmend = async () => {
    if (!project?.id || committing) return;
    const msg = commitMessage.trim() || parsedLog[0]?.subject || "";
    const ok = await confirm({
      title: zh ? "修改最近一次提交 (Amend)？" : "Amend last commit?",
      description: zh
        ? "会将已暂存更改并入最近一次提交并重写其提交哈希。"
        : "Staged changes will be folded into the latest commit, rewriting its hash.",
      confirmLabel: zh ? "确认 Amend" : "Amend",
      cancelLabel: zh ? "取消" : "Cancel",
    });
    if (!ok) return;
    try {
      setCommitting(true);
      const res = (await window.tsunami.request("gitAmend", {
        projectId: project.id,
        message: msg,
        autoStage:
          parsedStatus.stagedFiles.length === 0 &&
          parsedStatus.unstagedFiles.length > 0,
      })) as { success?: boolean; output?: string };
      if (res?.success === false) {
        showStatus(res.output || "Amend failed", true);
      } else {
        setCommitMessage("");
        showStatus(zh ? "已修改最近一次提交" : "Amended last commit");
        refreshAll();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setCommitting(false);
    }
  };

  const handleUndoLastCommit = async () => {
    if (!project?.id || parsedLog.length === 0) return;
    const last = parsedLog[0];
    const ok = await confirm({
      title: zh ? "撤回最近一次提交？" : "Undo last commit?",
      description: zh
        ? `将回退 "${last?.subject || "HEAD"}"，更改会保留在暂存区。`
        : `Soft-resets "${last?.subject || "HEAD"}" and keeps its changes staged.`,
      confirmLabel: zh ? "撤回提交" : "Undo commit",
      cancelLabel: zh ? "取消" : "Cancel",
    });
    if (!ok) return;
    try {
      const res = (await window.tsunami.request("gitUndoCommit", {
        projectId: project.id,
      })) as { success?: boolean; output?: string };
      if (res?.success === false) {
        showStatus(res.output || "Undo commit failed", true);
      } else {
        if (last?.subject && !commitMessage.trim()) {
          setCommitMessage(last.subject);
        }
        showStatus(
          zh
            ? "已撤回上次提交，更改已回到暂存区"
            : "Undid last commit; changes are staged",
        );
        refreshAll();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  // ── Stash Operations ──────────────────────────────────────────────────────
  const handleStashPush = async () => {
    if (!project?.id || stashing) return;
    try {
      setStashing(true);
      const res = (await window.tsunami.request("gitStashPush", {
        projectId: project.id,
        message: stashMessage.trim() || undefined,
        includeUntracked: stashIncludeUntracked,
      })) as { success?: boolean; output?: string };
      if (res?.success === false) {
        showStatus(res.output || "Stash failed", true);
      } else {
        setStashMessage("");
        setShowStashForm(false);
        setStashesExpanded(true);
        showStatus(zh ? "已储藏当前工作区更改" : "Stashed working changes");
        refreshAll();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setStashing(false);
    }
  };

  const handleStashAction = async (
    action: "apply" | "pop" | "drop",
    item: GitStashItem,
  ) => {
    if (!project?.id) return;
    if (action === "drop") {
      const ok = await confirm({
        title: zh ? `删除储藏 ${item.ref}？` : `Drop ${item.ref}?`,
        description: item.message,
        danger: true,
        confirmLabel: zh ? "删除" : "Drop",
        cancelLabel: zh ? "取消" : "Cancel",
      });
      if (!ok) return;
    }
    const method =
      action === "apply"
        ? "gitStashApply"
        : action === "pop"
          ? "gitStashPop"
          : "gitStashDrop";
    try {
      const res = (await window.tsunami.request(method, {
        projectId: project.id,
        ref: item.ref,
      })) as { success?: boolean; output?: string };
      if (res?.success === false) {
        showStatus(res.output || `Stash ${action} failed`, true);
      } else {
        showStatus(
          action === "apply"
            ? zh
              ? `已应用 ${item.ref}`
              : `Applied ${item.ref}`
            : action === "pop"
              ? zh
                ? `已弹出 ${item.ref}`
                : `Popped ${item.ref}`
              : zh
                ? `已删除 ${item.ref}`
                : `Dropped ${item.ref}`,
        );
        refreshAll();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleViewStash = async (item: GitStashItem) => {
    if (!project?.id || !onOpenCustomDiff) return;
    try {
      const diff = (await window.tsunami.request("gitStashShow", {
        projectId: project.id,
        ref: item.ref,
      })) as string;
      onOpenCustomDiff({
        title: `${item.ref}`,
        subtitle: item.message,
        diffText: typeof diff === "string" ? diff : "",
        readOnly: true,
      });
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  // ── Branch Operations ─────────────────────────────────────────────────────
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
        showStatus(
          zh ? `已切换到分支 ${cleanName}` : `Switched to ${cleanName}`,
        );
        refreshAll();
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
        showStatus(
          zh ? `已创建并切换到 ${branchName}` : `Created branch ${branchName}`,
        );
        refreshAll();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSwitchingBranch(false);
    }
  };

  const handleMergeBranch = async (branchName: string) => {
    if (!project?.id || switchingBranch) return;
    const ok = await confirm({
      title: zh
        ? `将 "${branchName}" 合并到 "${parsedStatus.branch}"？`
        : `Merge "${branchName}" into "${parsedStatus.branch}"?`,
      confirmLabel: zh ? "合并" : "Merge",
      cancelLabel: zh ? "取消" : "Cancel",
    });
    if (!ok) return;
    try {
      setSwitchingBranch(true);
      const res = (await window.tsunami.request("gitMergeBranch", {
        projectId: project.id,
        branch: branchName,
      })) as { success?: boolean; output?: string; conflicts?: string[] };
      if (res?.success === false) {
        showStatus(res.output || "Merge failed", true);
      } else {
        setBranchMenuOpen(false);
        showStatus(zh ? `已合并 ${branchName}` : `Merged ${branchName}`);
        refreshAll();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSwitchingBranch(false);
    }
  };

  const handleDeleteBranch = async (branchName: string) => {
    if (!project?.id || switchingBranch) return;
    const ok = await confirm({
      title: zh
        ? `删除本地分支 "${branchName}"？`
        : `Delete branch "${branchName}"?`,
      description: zh
        ? "未合并的更改在安全模式下会被保护。"
        : "Unmerged commits are protected unless force-deleted.",
      danger: true,
      confirmLabel: zh ? "删除分支" : "Delete",
      cancelLabel: zh ? "取消" : "Cancel",
    });
    if (!ok) return;
    try {
      setSwitchingBranch(true);
      const res = (await window.tsunami.request("gitDeleteBranch", {
        projectId: project.id,
        branch: branchName,
      })) as { success?: boolean; output?: string };
      if (res?.success === false) {
        showStatus(res.output || "Delete branch failed", true);
      } else {
        showStatus(zh ? `已删除分支 ${branchName}` : `Deleted ${branchName}`);
        void fetchBranches();
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSwitchingBranch(false);
    }
  };

  // ── Commit Detail Inspection ──────────────────────────────────────────────
  const toggleCommitDetail = async (commit: CommitItem) => {
    if (!project?.id) return;
    const key = commit.hash;
    if (expandedCommit === key) {
      setExpandedCommit(null);
      return;
    }
    setExpandedCommit(key);
    if (commitDetails[key]) return;
    try {
      setLoadingCommitHash(key);
      const detail = (await window.tsunami.request("gitShowCommit", {
        projectId: project.id,
        hash: commit.fullHash || commit.hash,
      })) as GitCommitDetail;
      if (detail?.hash) {
        setCommitDetails((prev) => ({ ...prev, [key]: detail }));
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setLoadingCommitHash((cur) => (cur === key ? null : cur));
    }
  };

  const openCommitFileDiff = async (commit: CommitItem, filePath: string) => {
    if (!project?.id || !onOpenCustomDiff) return;
    try {
      const res = (await window.tsunami.request("gitShowCommit", {
        projectId: project.id,
        hash: commit.fullHash || commit.hash,
        filePath,
      })) as GitCommitDetail;
      onOpenCustomDiff({
        title: filePath,
        subtitle: `${commit.hash} · ${commit.subject}`,
        diffText: res?.diff ?? "",
        readOnly: true,
      });
    } catch (err) {
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  // ── Message Generator ─────────────────────────────────────────────────────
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
          zh
            ? "已用本地规则生成。可在设置中开启 AI 提交说明。"
            : "Drafted locally. Enable AI commit messages in Settings.",
        );
    } catch (err) {
      setCommitMessage(fallbackMessage());
      showStatus(
        (zh
          ? "AI 生成失败，已使用本地草稿："
          : "AI draft failed, used a local draft: ") +
          describeFailure(err, language),
        true,
      );
    } finally {
      setGenerating(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void handleCommit("none");
    }
  };

  // ── Derived & Filtered Data ───────────────────────────────────────────────
  const filterQuery = fileFilter.trim().toLowerCase();
  const filterFiles = useCallback(
    (list: ChangedFile[]) =>
      filterQuery
        ? list.filter((f) => f.path.toLowerCase().includes(filterQuery))
        : list,
    [filterQuery],
  );

  const conflictFiles = useMemo(
    () => filterFiles(parsedStatus.conflictFiles),
    [parsedStatus.conflictFiles, filterFiles],
  );
  const stagedFiles = useMemo(
    () => filterFiles(parsedStatus.stagedFiles),
    [parsedStatus.stagedFiles, filterFiles],
  );
  const unstagedFiles = useMemo(
    () => filterFiles(parsedStatus.unstagedFiles),
    [parsedStatus.unstagedFiles, filterFiles],
  );

  const stagedTree = useMemo(() => buildFileTree(stagedFiles), [stagedFiles]);
  const unstagedTree = useMemo(
    () => buildFileTree(unstagedFiles),
    [unstagedFiles],
  );

  const localBranches = useMemo(
    () =>
      branches.filter(
        (b) =>
          !b.isRemote &&
          (!branchFilter.trim() ||
            b.name.toLowerCase().includes(branchFilter.trim().toLowerCase())),
      ),
    [branches, branchFilter],
  );

  const remoteBranches = useMemo(
    () =>
      branches.filter(
        (b) =>
          b.isRemote &&
          (!branchFilter.trim() ||
            b.name.toLowerCase().includes(branchFilter.trim().toLowerCase())),
      ),
    [branches, branchFilter],
  );

  const hasConflicts = parsedStatus.conflictFiles.length > 0;
  const hasStaged = parsedStatus.stagedFiles.length > 0;
  const hasUnstaged = parsedStatus.unstagedFiles.length > 0;
  const totalChanged =
    parsedStatus.conflictFiles.length +
    parsedStatus.stagedFiles.length +
    parsedStatus.unstagedFiles.length;
  const needsSync = parsedStatus.ahead > 0 || parsedStatus.behind > 0;
  const firstLineLen = (commitMessage.split(/\r?\n/)[0] ?? "").length;

  // ── Context Menu Builders ─────────────────────────────────────────────────
  const openHeaderMoreMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const items: ContextMenuItem[] = [
      {
        label: zh ? "拉取 (Pull)" : "Pull",
        disabled: !parsedStatus.isGitRepo || syncing,
        onSelect: () => void handlePull(),
      },
      {
        label: zh ? "推送 (Push)" : "Push",
        disabled: !parsedStatus.isGitRepo || syncing,
        onSelect: () => void handlePush(),
      },
      {
        label: zh ? "同步更改 (Pull & Push)" : "Sync Changes",
        disabled: !parsedStatus.isGitRepo || syncing,
        onSelect: () => void handleSync(),
      },
      {
        label: zh ? "抓取远端 (Fetch)" : "Fetch",
        disabled: !parsedStatus.isGitRepo || fetching,
        onSelect: () => void handleFetch(),
      },
      { type: "separator" },
      {
        label: zh ? "修改上次提交 (Amend)" : "Commit (Amend)",
        disabled: !parsedStatus.isGitRepo || parsedLog.length === 0,
        onSelect: () => void handleAmend(),
      },
      {
        label: zh ? "撤回上次提交 (Undo Last Commit)" : "Undo Last Commit",
        disabled: !parsedStatus.isGitRepo || parsedLog.length === 0,
        onSelect: () => void handleUndoLastCommit(),
      },
      { type: "separator" },
      {
        label: zh ? "储藏全部更改 (Stash)…" : "Stash Changes…",
        disabled: !parsedStatus.isGitRepo || totalChanged === 0,
        onSelect: () => {
          setStashesExpanded(true);
          setShowStashForm(true);
        },
      },
      {
        label: zh ? "暂存全部更改" : "Stage All Changes",
        disabled: !hasUnstaged,
        onSelect: () => void handleStageAll(),
      },
      {
        label: zh ? "取消全部暂存" : "Unstage All Changes",
        disabled: !hasStaged,
        onSelect: () => void handleUnstageAll(),
      },
      {
        label: zh ? "放弃全部未暂存更改" : "Discard All Changes",
        danger: true,
        disabled: !hasUnstaged,
        onSelect: () => void handleDiscardAll(),
      },
      ...(onOpenPullRequests
        ? [
            { type: "separator" as const },
            {
              label: zh ? "打开拉取请求与 CI" : "Pull Requests & CI",
              disabled: !project,
              onSelect: onOpenPullRequests,
            },
          ]
        : []),
    ];
    setContextMenu({
      x: rect.right - 200,
      y: rect.bottom + 4,
      items,
      label: zh ? "源代码管理更多操作" : "More Source Control Actions",
    });
  };

  const openCommitSplitMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const items: ContextMenuItem[] = [
      {
        label: zh ? "提交并推送 (Commit & Push)" : "Commit & Push",
        disabled: committing || totalChanged === 0,
        onSelect: () => void handleCommit("push"),
      },
      {
        label: zh ? "提交并同步 (Commit & Sync)" : "Commit & Sync",
        disabled: committing || totalChanged === 0,
        onSelect: () => void handleCommit("sync"),
      },
      { type: "separator" },
      {
        label: zh ? "修改上次提交 (Amend)" : "Commit (Amend)",
        disabled: committing || parsedLog.length === 0,
        onSelect: () => void handleAmend(),
      },
      {
        label: zh ? "撤回上次提交 (Undo Last Commit)" : "Undo Last Commit",
        disabled: committing || parsedLog.length === 0,
        onSelect: () => void handleUndoLastCommit(),
      },
      { type: "separator" },
      {
        label: zh ? "储藏更改 (Stash)…" : "Stash Changes…",
        disabled: totalChanged === 0,
        onSelect: () => {
          setStashesExpanded(true);
          setShowStashForm(true);
        },
      },
    ];
    setContextMenu({
      x: rect.right - 220,
      y: rect.bottom + 4,
      items,
      label: zh ? "提交选项" : "Commit Options",
    });
  };

  const openFileContextMenu = (
    e: React.MouseEvent,
    file: ChangedFile,
    section: "staged" | "unstaged" | "conflict",
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const items: ContextMenuItem[] = [
      {
        label: zh ? "打开更改 (Diff)" : "Open Changes",
        onSelect: () => onSelectFile(file.path, section === "staged"),
      },
      ...(section === "staged"
        ? [
            {
              label: zh ? "取消暂存" : "Unstage Changes",
              onSelect: () => void unstageFiles([file.path]),
            },
          ]
        : [
            {
              label:
                section === "conflict"
                  ? zh
                    ? "标记已解决 (暂存)"
                    : "Mark Resolved (Stage)"
                  : zh
                    ? "暂存更改"
                    : "Stage Changes",
              onSelect: () => void stageFiles([file.path]),
            },
            {
              label: zh ? "放弃更改" : "Discard Changes",
              danger: true,
              onSelect: () => void discardFiles([file.path], file.name),
            },
          ]),
      { type: "separator" },
      {
        label: zh ? "复制相对路径" : "Copy Relative Path",
        onSelect: () => {
          void navigator.clipboard?.writeText(file.path);
          showStatus(zh ? "已复制路径" : "Path copied");
        },
      },
      ...(onRevealFile
        ? [
            {
              label: zh ? "在文件资源管理器中显示" : "Reveal in File Explorer",
              onSelect: () => onRevealFile(file.path),
            },
          ]
        : []),
    ];
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items,
      label: file.path,
    });
  };

  const openCommitContextMenu = (
    e: React.MouseEvent,
    commit: CommitItem,
    isHeadCommit: boolean,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const items: ContextMenuItem[] = [
      {
        label: zh ? "展开 / 收起改动文件" : "Inspect Changed Files",
        onSelect: () => void toggleCommitDetail(commit),
      },
      {
        label: zh ? "复制 Commit Hash" : "Copy Commit Hash",
        onSelect: () => {
          void navigator.clipboard?.writeText(commit.fullHash || commit.hash);
          showStatus(zh ? `已复制 ${commit.hash}` : `Copied ${commit.hash}`);
        },
      },
      ...(isHeadCommit
        ? [
            { type: "separator" as const },
            {
              label: zh ? "撤回此提交 (Soft Reset)" : "Undo This Commit",
              onSelect: () => void handleUndoLastCommit(),
            },
          ]
        : []),
    ];
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items,
      label: commit.hash,
    });
  };

  // ── Renderers for Flat List & Compressed Folder Tree ──────────────────────
  const renderFileRow = (
    file: ChangedFile,
    section: "staged" | "unstaged" | "conflict",
    depth = 0,
    hideDir = false,
  ) => {
    const fileIcon = getFileIcon(file.ext);
    const isSelected = selectedFile === file.path;
    return (
      <div
        key={`${section}-${file.path}`}
        className={`sc-file-row${isSelected ? " selected" : ""}`}
        style={depth > 0 ? { paddingLeft: `${12 + depth * 14}px` } : undefined}
        onClick={() => onSelectFile(file.path, section === "staged")}
        onContextMenu={(e) => openFileContextMenu(e, file, section)}
        title={`${file.path}${section === "staged" ? (zh ? " (已暂存)" : " (Staged)") : ""}`}
      >
        <div className="sc-file-left">
          <span
            className={`sc-syntax-icon${fileIcon.isCode ? " code-font" : ""}`}
            style={{ color: fileIcon.color }}
          >
            {fileIcon.symbol}
          </span>
          <span className="sc-file-name">{file.name}</span>
          {!hideDir && file.dir && (
            <span className="sc-file-dir">{file.dir}</span>
          )}
        </div>

        <div className="sc-file-right">
          <div className="sc-file-hover-tools">
            {section === "staged" ? (
              <button
                type="button"
                className="sc-file-tool-btn"
                title={zh ? "取消暂存" : "Unstage"}
                onClick={(e) => {
                  e.stopPropagation();
                  void unstageFiles([file.path]);
                }}
              >
                <AppIcon name="undo" size={13} />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="sc-file-tool-btn danger"
                  title={zh ? "放弃更改" : "Discard"}
                  onClick={(e) => {
                    e.stopPropagation();
                    void discardFiles([file.path], file.name);
                  }}
                >
                  <AppIcon name="undo" size={13} />
                </button>
                <button
                  type="button"
                  className="sc-file-tool-btn"
                  title={
                    section === "conflict"
                      ? zh
                        ? "标记已解决"
                        : "Mark resolved"
                      : zh
                        ? "暂存更改"
                        : "Stage"
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    void stageFiles([file.path]);
                  }}
                >
                  <AppIcon name="plus" size={13} />
                </button>
              </>
            )}
          </div>
          <span className={`sc-status-tag status-${file.status}`}>
            {file.status}
          </span>
        </div>
      </div>
    );
  };

  const renderTreeNodes = (
    nodes: FileTreeNode[],
    section: "staged" | "unstaged",
    depth = 0,
  ): React.ReactNode =>
    nodes.map((node) => {
      if (node.kind === "file" && node.file) {
        return renderFileRow(node.file, section, depth, true);
      }
      const key = `${section}:${node.path}`;
      const collapsed = Boolean(collapsedDirs[key]);
      const paths = node.files.map((f) => f.path);
      return (
        <div key={key} className="sc-tree-branch">
          <div
            className="sc-dir-row"
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            onClick={() =>
              setCollapsedDirs((prev) => ({ ...prev, [key]: !prev[key] }))
            }
            title={node.path}
          >
            <div className="sc-file-left">
              <span className="sc-chevron">
                <AppIcon
                  name={collapsed ? "chevronRight" : "chevronDown"}
                  size={12}
                />
              </span>
              <AppIcon name="folder" size={13} className="sc-folder-icon" />
              <span className="sc-dir-name">{node.label}</span>
            </div>
            <div className="sc-file-right">
              <div className="sc-file-hover-tools">
                {section === "staged" ? (
                  <button
                    type="button"
                    className="sc-file-tool-btn"
                    title={zh ? "取消暂存此目录" : "Unstage folder"}
                    onClick={(e) => {
                      e.stopPropagation();
                      void unstageFiles(paths);
                    }}
                  >
                    <AppIcon name="undo" size={13} />
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="sc-file-tool-btn danger"
                      title={zh ? "放弃此目录更改" : "Discard folder"}
                      onClick={(e) => {
                        e.stopPropagation();
                        void discardFiles(paths, node.label);
                      }}
                    >
                      <AppIcon name="undo" size={13} />
                    </button>
                    <button
                      type="button"
                      className="sc-file-tool-btn"
                      title={zh ? "暂存此目录" : "Stage folder"}
                      onClick={(e) => {
                        e.stopPropagation();
                        void stageFiles(paths);
                      }}
                    >
                      <AppIcon name="plus" size={13} />
                    </button>
                  </>
                )}
              </div>
              <span className="sc-dir-count">{node.files.length}</span>
            </div>
          </div>
          {!collapsed && renderTreeNodes(node.children, section, depth + 1)}
        </div>
      );
    });

  // ── Portaled Branch Picker Popup ──────────────────────────────────────────
  const branchPopup = branchMenuOpen ? (
    <div
      ref={branchPopupRef}
      className="sc-branch-picker-popup sc-branch-portal"
      style={{
        left: branchPopupPos?.left ?? 8,
        top: branchPopupPos?.top ?? 80,
        width: branchPopupPos?.width ?? 280,
        visibility: branchPopupPos ? "visible" : "hidden",
      }}
    >
      <div className="sc-branch-picker-header">
        <span className="sc-branch-picker-title">
          {zh ? "分支管理" : "Branches"}
        </span>
        <button
          type="button"
          className="ui-icon-button ui-icon-button-sm sc-branch-picker-close"
          onClick={() => {
            setBranchMenuOpen(false);
            setIsCreatingBranch(false);
          }}
          aria-label={zh ? "关闭" : "Close"}
        >
          <AppIcon name="x" size={13} />
        </button>
      </div>

      <div className="sc-branch-picker-search-bar">
        <AppIcon name="search" size={13} />
        <input
          type="text"
          className="sc-branch-search-input"
          placeholder={zh ? "搜索分支…" : "Filter branches…"}
          ref={branchFilterRef}
          value={branchFilter}
          onChange={(e) => setBranchFilter(e.target.value)}
        />
      </div>

      <div className="sc-branch-list">
        {localBranches.length > 0 && (
          <div className="sc-branch-group-label">
            {zh ? "本地分支" : "Local"}
          </div>
        )}
        {localBranches.map((b) => (
          <div
            key={b.name}
            className={`sc-branch-item${b.current ? " current" : ""}`}
            onClick={() => !b.current && void handleSwitchBranch(b.name)}
          >
            <span className="sc-branch-item-icon">
              <AppIcon name={b.current ? "check" : "gitBranch"} size={13} />
            </span>
            <span className="sc-branch-item-name">{b.name}</span>
            {b.current ? (
              <span className="sc-branch-current-badge">HEAD</span>
            ) : (
              <span
                className="sc-branch-item-actions"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  className="sc-file-tool-btn"
                  title={
                    zh
                      ? `合并 ${b.name} 到当前分支`
                      : `Merge ${b.name} into current`
                  }
                  onClick={() => void handleMergeBranch(b.name)}
                >
                  <AppIcon name="gitPull" size={12} />
                </button>
                <button
                  type="button"
                  className="sc-file-tool-btn danger"
                  title={zh ? `删除分支 ${b.name}` : `Delete ${b.name}`}
                  onClick={() => void handleDeleteBranch(b.name)}
                >
                  <AppIcon name="trash" size={12} />
                </button>
              </span>
            )}
          </div>
        ))}

        {remoteBranches.length > 0 && (
          <div className="sc-branch-group-label">
            {zh ? "远程分支" : "Remote"}
          </div>
        )}
        {remoteBranches.map((b) => (
          <div
            key={b.name}
            className="sc-branch-item remote"
            onClick={() => void handleSwitchBranch(b.name)}
          >
            <span className="sc-branch-item-icon">
              <AppIcon name="cloud" size={13} />
            </span>
            <span className="sc-branch-item-name">{b.name}</span>
          </div>
        ))}

        {localBranches.length === 0 && remoteBranches.length === 0 && (
          <div className="sc-empty-msg">
            <small>{zh ? "无匹配分支" : "No matching branch"}</small>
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
            <AppIcon name="plus" size={13} />
            <span>{zh ? "创建并切换新分支…" : "Create new branch…"}</span>
          </button>
        ) : (
          <div className="sc-branch-create-row">
            <input
              type="text"
              className="sc-branch-create-input"
              placeholder={zh ? "分支名 (Enter 创建)" : "Branch name (Enter)"}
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
              onClick={() => void handleCreateBranch()}
              disabled={!newBranchInput.trim() || switchingBranch}
            >
              {zh ? "创建" : "Create"}
            </button>
          </div>
        )}
      </div>
    </div>
  ) : null;

  return (
    <div className="sc-panel">
      {confirmDialog}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextMenu.items}
          label={contextMenu.label}
          onClose={() => setContextMenu(null)}
        />
      )}
      {branchPopup &&
        (typeof document !== "undefined"
          ? createPortal(branchPopup, document.body)
          : branchPopup)}

      {/* ─── Source Control Top Header ─── */}
      <div className="sc-header">
        <div className="sc-title-wrap">
          <span className="sc-title">
            {zh ? "源代码管理" : "Source Control"}
          </span>
          {parsedStatus.isGitRepo && totalChanged > 0 && (
            <span className="sc-header-count">{totalChanged}</span>
          )}
        </div>
        <div className="sc-header-actions">
          {parsedStatus.isGitRepo && (
            <>
              <button
                type="button"
                className={`sc-icon-btn${showFilter ? " active" : ""}`}
                onClick={() => {
                  setShowFilter((v) => !v);
                  if (showFilter) setFileFilter("");
                }}
                title={zh ? "筛选变更文件" : "Filter changed files"}
                aria-label={zh ? "筛选变更文件" : "Filter changed files"}
              >
                <AppIcon name="search" size={14} />
              </button>
              <button
                type="button"
                className={`sc-icon-btn${viewMode === "tree" ? " active" : ""}`}
                onClick={() =>
                  setViewMode((m) => (m === "tree" ? "list" : "tree"))
                }
                title={
                  viewMode === "tree"
                    ? zh
                      ? "切换为列表视图"
                      : "View as List"
                    : zh
                      ? "切换为目录树视图"
                      : "View as Tree"
                }
                aria-label={zh ? "切换树形/列表视图" : "Toggle Tree/List View"}
              >
                <AppIcon
                  name={viewMode === "tree" ? "files" : "menu"}
                  size={14}
                />
              </button>
            </>
          )}
          <button
            type="button"
            className="sc-icon-btn"
            onClick={refreshAll}
            title={zh ? "刷新状态" : "Refresh"}
            aria-label={zh ? "刷新状态" : "Refresh"}
            disabled={loading || initializing}
          >
            <AppIcon
              name="refresh"
              size={14}
              className={
                loading || initializing || fetching ? "spin" : undefined
              }
            />
          </button>
          <button
            type="button"
            className="sc-icon-btn"
            onClick={openHeaderMoreMenu}
            title={zh ? "更多操作…" : "Views and More Actions…"}
            aria-label={zh ? "更多操作" : "More Actions"}
          >
            <AppIcon name="more" size={14} />
          </button>
        </div>
      </div>

      {/* ─── Branch & Sync Ribbon ─── */}
      {parsedStatus.isGitRepo && (
        <div className="sc-branch-bar">
          <button
            ref={branchBtnRef}
            type="button"
            className={`sc-branch-btn${branchMenuOpen ? " active" : ""}`}
            onClick={() => setBranchMenuOpen((open) => !open)}
            title={
              zh
                ? `当前分支: ${parsedStatus.branch || "main"} (点击管理分支)`
                : `Branch: ${parsedStatus.branch || "main"}`
            }
          >
            <AppIcon name="gitBranch" size={13} className="sc-branch-icon" />
            <span className="sc-branch-name">
              {parsedStatus.branch || "main"}
            </span>
            <AppIcon name="chevronDown" size={11} className="sc-branch-arrow" />
          </button>

          <div className="sc-sync-group">
            <button
              type="button"
              className={`sc-sync-pill${needsSync ? " has-delta" : ""}`}
              onClick={() => void (needsSync ? handleSync() : handleFetch())}
              disabled={syncing || fetching || loading}
              title={
                needsSync
                  ? zh
                    ? `同步更改：拉取 ${parsedStatus.behind}，推送 ${parsedStatus.ahead}`
                    : `Sync Changes (${parsedStatus.behind} down, ${parsedStatus.ahead} up)`
                  : zh
                    ? "从远端抓取更新 (Fetch)"
                    : "Fetch from remote"
              }
            >
              <AppIcon
                name="refresh"
                size={12}
                className={syncing || fetching ? "spin" : undefined}
              />
              {parsedStatus.behind > 0 && (
                <span className="sc-delta-item">↓{parsedStatus.behind}</span>
              )}
              {parsedStatus.ahead > 0 && (
                <span className="sc-delta-item">↑{parsedStatus.ahead}</span>
              )}
              {!needsSync && (
                <span className="sc-delta-idle">{zh ? "同步" : "Sync"}</span>
              )}
            </button>
            {onOpenPullRequests && (
              <button
                type="button"
                className="sc-icon-btn"
                onClick={onOpenPullRequests}
                disabled={!project}
                title={zh ? "拉取请求与 CI" : "Pull requests & CI"}
                aria-label={zh ? "拉取请求与 CI" : "Pull requests & CI"}
              >
                <AppIcon name="gitPull" size={13} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* ─── Optional File Filter Bar ─── */}
      {showFilter && parsedStatus.isGitRepo && (
        <div className="sc-filter-bar">
          <AppIcon name="search" size={12} />
          <input
            type="text"
            value={fileFilter}
            onChange={(e) => setFileFilter(e.target.value)}
            placeholder={zh ? "按文件名或路径筛选…" : "Filter files…"}
            autoFocus
          />
          {fileFilter && (
            <button
              type="button"
              className="sc-file-tool-btn"
              onClick={() => setFileFilter("")}
              aria-label={zh ? "清除筛选" : "Clear filter"}
            >
              <AppIcon name="x" size={12} />
            </button>
          )}
        </div>
      )}

      {/* ─── Feedback Banner ─── */}
      {statusMessage && (
        <div
          className={`sc-banner-notice ${statusMessage.isError ? "error" : "success"}`}
        >
          <span>{statusMessage.text}</span>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            aria-label={zh ? "关闭提示" : "Dismiss"}
          >
            <AppIcon name="x" size={12} />
          </button>
        </div>
      )}

      <div className="sc-scroll-body">
        {!parsedStatus.isGitRepo ? (
          <div className="sc-uninitialized-view">
            <div className="sc-uninitialized-icon-circle">
              <AppIcon name="gitBranch" size={22} />
            </div>
            {parsedStatus.problem ? (
              <>
                <h3>
                  {zh ? "读不到 Git 状态" : "The Git status is not available"}
                </h3>
                <p className="sc-uninitialized-desc" role="alert">
                  {parsedStatus.problem}
                </p>
              </>
            ) : (
              <>
                <h3>{zh ? "初始化 Git 仓库" : "Initialize Repository"}</h3>
                <p className="sc-uninitialized-desc">
                  {zh
                    ? `当前目录 "${project?.name || ""}" 尚未配置为 Git 仓库。初始化后即可使用更改追踪、储藏、分支与差异对比。`
                    : `The folder "${project?.name || ""}" is not a Git repository yet. Initialize it to enable full source control.`}
                </p>
                <button
                  type="button"
                  className="sc-init-repo-btn"
                  onClick={() => void handleInitRepo()}
                  disabled={initializing}
                >
                  <AppIcon name="gitBranch" size={14} />
                  <span>
                    {initializing
                      ? zh
                        ? "正在初始化…"
                        : "Initializing…"
                      : zh
                        ? "初始化 Git 仓库"
                        : "Initialize Repository"}
                  </span>
                </button>
              </>
            )}
            <div className="sc-uninitialized-path" title={project?.rootPath}>
              <code>{project?.rootPath}</code>
            </div>
          </div>
        ) : (
          <>
            {/* ─── Smart Commit Box ─── */}
            <div className="sc-commit-container">
              <div className="sc-commit-input-wrapper">
                <textarea
                  className="sc-commit-textarea"
                  placeholder={
                    zh
                      ? `消息（Ctrl+Enter 在 "${parsedStatus.branch || "main"}" 上提交）`
                      : `Message (Ctrl+Enter to commit on "${parsedStatus.branch || "main"}")`
                  }
                  value={commitMessage}
                  onChange={(e) => setCommitMessage(e.target.value)}
                  onKeyDown={handleKeyDown}
                  rows={2}
                />
                <div className="sc-commit-input-footer">
                  <span
                    className={`sc-char-counter${firstLineLen > 72 ? " over" : firstLineLen > 50 ? " warn" : ""}`}
                    title={
                      zh
                        ? "Git 建议标题行不超过 50–72 个字符"
                        : "Recommended subject length: 50–72 chars"
                    }
                  >
                    {firstLineLen > 0 ? `${firstLineLen}` : ""}
                  </span>
                  <button
                    type="button"
                    className="sc-generate-btn"
                    onClick={() => void handleGenerateMsg()}
                    title={zh ? "智能生成提交说明" : "Generate commit message"}
                    disabled={totalChanged === 0 || generating}
                  >
                    <AppIcon name="sparkles" size={12} className="sc-sparkle" />
                    <span>
                      {generating
                        ? zh
                          ? "生成中…"
                          : "Drafting…"
                        : zh
                          ? "生成说明"
                          : "Draft"}
                    </span>
                  </button>
                </div>
              </div>

              <div className="sc-commit-btn-group">
                {totalChanged === 0 && needsSync ? (
                  <button
                    type="button"
                    className="sc-commit-btn is-sync"
                    onClick={() => void handleSync()}
                    disabled={syncing}
                  >
                    <AppIcon
                      name="refresh"
                      size={13}
                      className={syncing ? "spin" : undefined}
                    />
                    <span>
                      {syncing
                        ? zh
                          ? "同步中…"
                          : "Syncing…"
                        : zh
                          ? `同步更改${parsedStatus.behind ? ` ↓${parsedStatus.behind}` : ""}${parsedStatus.ahead ? ` ↑${parsedStatus.ahead}` : ""}`
                          : `Sync Changes${parsedStatus.behind ? ` ↓${parsedStatus.behind}` : ""}${parsedStatus.ahead ? ` ↑${parsedStatus.ahead}` : ""}`}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="sc-commit-btn"
                    onClick={() => void handleCommit("none")}
                    disabled={committing || totalChanged === 0 || hasConflicts}
                  >
                    <AppIcon name="check" size={14} />
                    <span>
                      {committing
                        ? zh
                          ? "提交中…"
                          : "Committing…"
                        : hasConflicts
                          ? zh
                            ? "请先解决合并冲突"
                            : "Resolve conflicts first"
                          : hasStaged
                            ? zh
                              ? `提交已暂存 (${parsedStatus.stagedFiles.length})`
                              : `Commit Staged (${parsedStatus.stagedFiles.length})`
                            : totalChanged > 0
                              ? zh
                                ? `提交全部更改 (${parsedStatus.unstagedFiles.length})`
                                : `Commit (${parsedStatus.unstagedFiles.length})`
                              : zh
                                ? "提交"
                                : "Commit"}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  className="sc-commit-dropdown-btn"
                  title={zh ? "更多提交操作" : "More Commit Actions"}
                  onClick={openCommitSplitMenu}
                  disabled={
                    committing || (totalChanged === 0 && parsedLog.length === 0)
                  }
                  aria-label={zh ? "更多提交操作" : "More Commit Actions"}
                >
                  <AppIcon name="chevronDown" size={13} />
                </button>
              </div>
            </div>

            {/* ─── SECTION 0: Merge Conflicts (合并冲突) ─── */}
            {hasConflicts && (
              <div className="sc-accordion sc-accordion-conflict">
                <div
                  className="sc-accordion-header"
                  onClick={() => setConflictsExpanded(!conflictsExpanded)}
                >
                  <div className="sc-accordion-title">
                    <span className="sc-chevron">
                      <AppIcon
                        name={
                          conflictsExpanded ? "chevronDown" : "chevronRight"
                        }
                        size={13}
                      />
                    </span>
                    <AppIcon
                      name="alert"
                      size={12}
                      className="sc-conflict-icon"
                    />
                    <span>{zh ? "合并冲突" : "Merge Changes"}</span>
                    <span className="sc-badge-count conflict">
                      {conflictFiles.length}
                    </span>
                  </div>
                </div>
                {conflictsExpanded && (
                  <div className="sc-file-list">
                    {conflictFiles.map((file) =>
                      renderFileRow(file, "conflict"),
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ─── SECTION 1: Staged Changes (已暂存的更改) ─── */}
            {hasStaged && (
              <div className="sc-accordion">
                <div
                  className="sc-accordion-header"
                  onClick={() => setStagedExpanded(!stagedExpanded)}
                >
                  <div className="sc-accordion-title">
                    <span className="sc-chevron">
                      <AppIcon
                        name={stagedExpanded ? "chevronDown" : "chevronRight"}
                        size={13}
                      />
                    </span>
                    <span>{zh ? "已暂存的更改" : "Staged Changes"}</span>
                    <span className="sc-badge-count staged">
                      {stagedFiles.length}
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
                      title={zh ? "取消暂存所有更改" : "Unstage All Changes"}
                    >
                      <AppIcon name="undo" size={13} />
                    </button>
                  </div>
                </div>

                {stagedExpanded && (
                  <div className="sc-file-list">
                    {viewMode === "tree"
                      ? renderTreeNodes(stagedTree, "staged")
                      : stagedFiles.map((file) =>
                          renderFileRow(file, "staged"),
                        )}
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
                    <AppIcon
                      name={changesExpanded ? "chevronDown" : "chevronRight"}
                      size={13}
                    />
                  </span>
                  <span>{zh ? "更改" : "Changes"}</span>
                  {unstagedFiles.length > 0 && (
                    <span className="sc-badge-count">
                      {unstagedFiles.length}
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
                    onClick={() => {
                      setStashesExpanded(true);
                      setShowStashForm((v) => !v);
                    }}
                    title={zh ? "储藏更改 (Stash)" : "Stash Changes"}
                    disabled={!hasUnstaged && !hasStaged}
                  >
                    <AppIcon name="download" size={13} />
                  </button>
                  <button
                    type="button"
                    className="sc-item-icon-btn danger"
                    onClick={handleDiscardAll}
                    title={zh ? "放弃所有更改" : "Discard All Changes"}
                    disabled={!hasUnstaged}
                  >
                    <AppIcon name="undo" size={13} />
                  </button>
                  <button
                    type="button"
                    className="sc-item-icon-btn"
                    onClick={handleStageAll}
                    title={zh ? "暂存所有更改" : "Stage All Changes"}
                    disabled={!hasUnstaged}
                  >
                    <AppIcon name="plus" size={13} />
                  </button>
                </div>
              </div>

              {changesExpanded && (
                <div className="sc-file-list">
                  {viewMode === "tree"
                    ? renderTreeNodes(unstagedTree, "unstaged")
                    : unstagedFiles.map((file) =>
                        renderFileRow(file, "unstaged"),
                      )}

                  {unstagedFiles.length === 0 &&
                    !hasStaged &&
                    !hasConflicts && (
                      <div className="sc-empty-msg">
                        <small>
                          {filterQuery
                            ? zh
                              ? "没有匹配的变更文件"
                              : "No matching files"
                            : zh
                              ? "工作区干净，暂无未提交更改"
                              : "Working tree clean"}
                        </small>
                      </div>
                    )}
                </div>
              )}
            </div>

            {/* ─── SECTION 3: Stashes (储藏区) ─── */}
            <div className="sc-accordion">
              <div
                className="sc-accordion-header"
                onClick={() => setStashesExpanded(!stashesExpanded)}
              >
                <div className="sc-accordion-title">
                  <span className="sc-chevron">
                    <AppIcon
                      name={stashesExpanded ? "chevronDown" : "chevronRight"}
                      size={13}
                    />
                  </span>
                  <span>{zh ? "储藏" : "Stashes"}</span>
                  {stashes.length > 0 && (
                    <span className="sc-badge-count">{stashes.length}</span>
                  )}
                </div>
                <div
                  className="sc-accordion-actions"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="sc-item-icon-btn"
                    onClick={() => {
                      setStashesExpanded(true);
                      setShowStashForm((v) => !v);
                    }}
                    title={zh ? "新建储藏" : "Create Stash"}
                    disabled={totalChanged === 0}
                  >
                    <AppIcon name="plus" size={13} />
                  </button>
                </div>
              </div>

              {stashesExpanded && (
                <div className="sc-stash-body">
                  {showStashForm && (
                    <div className="sc-stash-form">
                      <input
                        type="text"
                        value={stashMessage}
                        onChange={(e) => setStashMessage(e.target.value)}
                        placeholder={
                          zh ? "储藏备注（可选）…" : "Stash message (optional)…"
                        }
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void handleStashPush();
                          } else if (e.key === "Escape") {
                            setShowStashForm(false);
                          }
                        }}
                        autoFocus
                      />
                      <div className="sc-stash-form-footer">
                        <Switch
                          size="sm"
                          checked={stashIncludeUntracked}
                          onChange={setStashIncludeUntracked}
                          label={zh ? "含未跟踪" : "Untracked"}
                        />
                        <div className="sc-stash-form-btns">
                          <button
                            type="button"
                            className="sc-mini-btn ghost"
                            onClick={() => setShowStashForm(false)}
                          >
                            {zh ? "取消" : "Cancel"}
                          </button>
                          <button
                            type="button"
                            className="sc-mini-btn primary"
                            disabled={stashing || totalChanged === 0}
                            onClick={() => void handleStashPush()}
                          >
                            {stashing
                              ? zh
                                ? "储藏中…"
                                : "Stashing…"
                              : zh
                                ? "储藏"
                                : "Stash"}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {stashes.map((item) => (
                    <div
                      key={item.ref}
                      className="sc-stash-row"
                      onClick={() => void handleViewStash(item)}
                      title={`${item.ref}: ${item.message}`}
                    >
                      <div className="sc-stash-copy">
                        <span className="sc-stash-title">{item.message}</span>
                        <span className="sc-stash-meta">
                          <code>{item.ref}</code>
                          {item.date && <span>· {item.date}</span>}
                        </span>
                      </div>
                      <div
                        className="sc-file-hover-tools"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          className="sc-file-tool-btn"
                          title={zh ? "应用储藏 (保留)" : "Apply Stash"}
                          onClick={() => void handleStashAction("apply", item)}
                        >
                          <AppIcon name="check" size={12} />
                        </button>
                        <button
                          type="button"
                          className="sc-file-tool-btn"
                          title={zh ? "弹出并应用 (Pop)" : "Pop Stash"}
                          onClick={() => void handleStashAction("pop", item)}
                        >
                          <AppIcon name="upload" size={12} />
                        </button>
                        <button
                          type="button"
                          className="sc-file-tool-btn danger"
                          title={zh ? "删除储藏 (Drop)" : "Drop Stash"}
                          onClick={() => void handleStashAction("drop", item)}
                        >
                          <AppIcon name="trash" size={12} />
                        </button>
                      </div>
                    </div>
                  ))}

                  {stashes.length === 0 && !showStashForm && (
                    <div className="sc-empty-msg">
                      <small>{zh ? "暂无储藏记录" : "No stashes"}</small>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* ─── SECTION 4: Graph (提交历史 + 可展开提交详情) ─── */}
            <div className="sc-accordion">
              <div
                className="sc-accordion-header"
                onClick={() => setGraphExpanded(!graphExpanded)}
              >
                <div className="sc-accordion-title">
                  <span className="sc-chevron">
                    <AppIcon
                      name={graphExpanded ? "chevronDown" : "chevronRight"}
                      size={13}
                    />
                  </span>
                  <span>{zh ? "提交历史" : "Graph"}</span>
                  {parsedLog.length > 0 && (
                    <span className="sc-badge-count">{parsedLog.length}</span>
                  )}
                </div>
                <div
                  className="sc-accordion-actions"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="sc-item-icon-btn"
                    title={zh ? "抓取远端" : "Fetch"}
                    onClick={() => void handleFetch()}
                  >
                    <AppIcon name="cloud" size={13} />
                  </button>
                  <button
                    type="button"
                    className="sc-item-icon-btn"
                    title={zh ? "刷新历史" : "Refresh history"}
                    onClick={refreshAll}
                  >
                    <AppIcon name="refresh" size={13} />
                  </button>
                </div>
              </div>

              {graphExpanded && (
                <div className="sc-graph-body">
                  {parsedStatus.ahead > 0 && (
                    <div
                      className="sc-graph-node-row outgoing"
                      onClick={() => void handlePush()}
                      title={
                        zh
                          ? "点击推送待提交记录"
                          : "Click to push outgoing commits"
                      }
                    >
                      <span className="sc-graph-rail" aria-hidden="true">
                        <span className="sc-graph-dot outgoing" />
                        <span className="sc-graph-line bottom" />
                      </span>
                      <span className="sc-graph-commit-title">
                        {zh
                          ? `待推送 (${parsedStatus.ahead})`
                          : `Outgoing (${parsedStatus.ahead})`}
                      </span>
                      <span className="sc-graph-pill upstream">
                        ↑{parsedStatus.ahead}
                      </span>
                    </div>
                  )}

                  {parsedLog.map((commit, idx) => {
                    const isFirst = idx === 0;
                    const isLast = idx === parsedLog.length - 1;
                    const isExpanded = expandedCommit === commit.hash;
                    const detail = commitDetails[commit.hash];
                    return (
                      <div key={commit.hash || idx} className="sc-graph-entry">
                        <div
                          className={`sc-graph-node-row${isExpanded ? " expanded" : ""}`}
                          onClick={() => void toggleCommitDetail(commit)}
                          onContextMenu={(e) =>
                            openCommitContextMenu(e, commit, isFirst)
                          }
                          title={`${commit.hash} · ${commit.subject} (${commit.author}${commit.relativeDate ? `, ${commit.relativeDate}` : ""})`}
                        >
                          <span className="sc-graph-rail" aria-hidden="true">
                            {(!isFirst || parsedStatus.ahead > 0) && (
                              <span className="sc-graph-line top" />
                            )}
                            <span
                              className={`sc-graph-dot ${isFirst ? "head" : "commit"}`}
                            />
                            {!isLast && (
                              <span className="sc-graph-line bottom" />
                            )}
                          </span>
                          <div className="sc-graph-main">
                            <div className="sc-graph-top-line">
                              <span className="sc-graph-commit-title">
                                {commit.subject}
                              </span>
                              {commit.branchName && (
                                <span className="sc-graph-pill head">
                                  <AppIcon name="gitBranch" size={10} />
                                  {commit.branchName}
                                </span>
                              )}
                              {commit.upstreamName && (
                                <span className="sc-graph-pill upstream">
                                  {commit.upstreamName}
                                </span>
                              )}
                            </div>
                            <div className="sc-graph-sub-line">
                              <code className="sc-graph-hash">
                                {commit.hash}
                              </code>
                              <span className="sc-graph-commit-author">
                                {commit.author}
                              </span>
                              {commit.relativeDate && (
                                <span className="sc-graph-commit-date">
                                  {commit.relativeDate}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="sc-commit-detail-card">
                            {loadingCommitHash === commit.hash && !detail ? (
                              <div className="sc-commit-detail-loading">
                                {zh ? "正在加载提交详情…" : "Loading commit…"}
                              </div>
                            ) : detail ? (
                              <>
                                <div className="sc-commit-detail-meta">
                                  <button
                                    type="button"
                                    className="sc-hash-copy-btn"
                                    onClick={() => {
                                      void navigator.clipboard?.writeText(
                                        detail.hash,
                                      );
                                      showStatus(
                                        zh
                                          ? `已复制 ${detail.shortHash}`
                                          : `Copied ${detail.shortHash}`,
                                      );
                                    }}
                                    title={
                                      zh ? "复制完整 Hash" : "Copy full hash"
                                    }
                                  >
                                    <code>{detail.shortHash}</code>
                                    <AppIcon name="copy" size={11} />
                                  </button>
                                  <span className="sc-commit-detail-date">
                                    {detail.date.slice(0, 16)}
                                  </span>
                                </div>
                                {detail.body && (
                                  <p className="sc-commit-detail-body">
                                    {detail.body}
                                  </p>
                                )}
                                <div className="sc-commit-detail-files">
                                  {detail.files.map((f) => {
                                    const lastSlash = f.path.lastIndexOf("/");
                                    const fname =
                                      lastSlash >= 0
                                        ? f.path.slice(lastSlash + 1)
                                        : f.path;
                                    const fext = fname.includes(".")
                                      ? fname.split(".").pop()?.toLowerCase() ||
                                        ""
                                      : "";
                                    const icon = getFileIcon(fext);
                                    return (
                                      <button
                                        key={f.path}
                                        type="button"
                                        className="sc-commit-file-btn"
                                        onClick={() =>
                                          void openCommitFileDiff(
                                            commit,
                                            f.path,
                                          )
                                        }
                                        title={f.path}
                                      >
                                        <span
                                          className="sc-syntax-icon code-font"
                                          style={{ color: icon.color }}
                                        >
                                          {icon.symbol}
                                        </span>
                                        <span className="sc-commit-file-name">
                                          {fname}
                                        </span>
                                        <span className="sc-commit-file-stats">
                                          {f.added > 0 && (
                                            <em className="add">+{f.added}</em>
                                          )}
                                          {f.removed > 0 && (
                                            <em className="del">
                                              -{f.removed}
                                            </em>
                                          )}
                                        </span>
                                        <span
                                          className={`sc-status-tag status-${f.status}`}
                                        >
                                          {f.status}
                                        </span>
                                      </button>
                                    );
                                  })}
                                  {detail.files.length === 0 && (
                                    <small className="sc-commit-detail-empty">
                                      {zh ? "无文件变更" : "No file changes"}
                                    </small>
                                  )}
                                </div>
                              </>
                            ) : null}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {parsedLog.length === 0 && (
                    <div className="sc-empty-msg">
                      <small>{zh ? "暂无提交记录" : "No commit history"}</small>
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

/* ════════════════════════════════════════════════════════════════════════════
   DiffViewer — VS Code–caliber Unified & Side-by-Side Diff Editor
   ════════════════════════════════════════════════════════════════════════════ */
export function DiffViewer({
  filePath,
  subtitle,
  isStaged = false,
  readOnly = false,
  diffText,
  language,
  onClose,
  onStage,
  onUnstage,
  onDiscard,
  onApplyHunk,
}: {
  filePath: string;
  subtitle?: string;
  isStaged?: boolean;
  readOnly?: boolean;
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
  const [viewMode, setViewMode] = React.useState<"unified" | "split">(
    "unified",
  );
  const [activeHunk, setActiveHunk] = React.useState(0);
  const hunkRefs = useRef<(HTMLDivElement | null)[]>([]);

  const parsed = React.useMemo(() => parseFileDiff(diffText), [diffText]);
  const stats = React.useMemo(() => diffStats(parsed), [parsed]);
  const split = viewMode === "split";
  const isNotRepo =
    diffText.includes("not a git repository") ||
    diffText.includes("Not a git repository");

  useEffect(() => {
    setActiveHunk(0);
  }, [filePath, isStaged]);

  const jumpHunk = (delta: number) => {
    if (parsed.hunks.length === 0) return;
    const next =
      (activeHunk + delta + parsed.hunks.length) % parsed.hunks.length;
    setActiveHunk(next);
    hunkRefs.current[next]?.scrollIntoView({
      behavior: "smooth",
      block: "nearest",
    });
  };

  // Compute 5-block visual diff ratio bar
  const statBlocks = useMemo(() => {
    const total = stats.added + stats.removed;
    if (total === 0) return [];
    const blocks = 5;
    const addCount =
      stats.added === 0
        ? 0
        : stats.removed === 0
          ? blocks
          : Math.max(
              1,
              Math.min(blocks - 1, Math.round((stats.added / total) * blocks)),
            );
    return Array.from({ length: blocks }, (_, i) =>
      i < addCount ? "add" : "del",
    );
  }, [stats.added, stats.removed]);

  const pathParts = filePath.replace(/\\/g, "/").split("/");
  const fileName = pathParts[pathParts.length - 1] ?? filePath;
  const dirPart = pathParts.slice(0, -1).join("/");
  const lines = diffText.split(/\r?\n/);

  return (
    <div className="diff-viewer-container">
      <div className="diff-viewer-header">
        <div className="diff-viewer-title-group">
          <AppIcon name="file" size={14} className="diff-viewer-icon" />
          <div className="diff-viewer-crumb">
            {dirPart && <span className="diff-viewer-dir">{dirPart}/</span>}
            <span className="diff-viewer-path">{fileName}</span>
          </div>
          <span
            className={
              readOnly
                ? "diff-viewer-readonly-tag"
                : isStaged
                  ? "diff-viewer-staged-tag"
                  : "diff-viewer-working-tree-tag"
            }
          >
            {readOnly
              ? zh
                ? "只读快照"
                : "Read-only"
              : isStaged
                ? zh
                  ? "已暂存"
                  : "Staged"
                : zh
                  ? "工作区"
                  : "Working Tree"}
          </span>
          {subtitle && (
            <span className="diff-viewer-subtitle" title={subtitle}>
              {subtitle}
            </span>
          )}
          {(stats.added > 0 || stats.removed > 0) && (
            <span className="diff-viewer-stats">
              <em className="add">+{stats.added}</em>
              <em className="del">−{stats.removed}</em>
              <span className="diff-stat-bars" aria-hidden="true">
                {statBlocks.map((kind, i) => (
                  <i key={i} className={kind} />
                ))}
              </span>
            </span>
          )}
        </div>

        <div className="diff-viewer-actions">
          {parsed.hunks.length > 1 && (
            <div className="diff-hunk-nav">
              <button
                type="button"
                className="ui-icon-button ui-icon-button-sm"
                onClick={() => jumpHunk(-1)}
                title={zh ? "上一个变更块" : "Previous change"}
                aria-label={zh ? "上一个变更块" : "Previous change"}
              >
                <AppIcon name="arrowUp" size={13} />
              </button>
              <span className="diff-hunk-counter">
                {activeHunk + 1}/{parsed.hunks.length}
              </span>
              <button
                type="button"
                className="ui-icon-button ui-icon-button-sm"
                onClick={() => jumpHunk(1)}
                title={zh ? "下一个变更块" : "Next change"}
                aria-label={zh ? "下一个变更块" : "Next change"}
              >
                <AppIcon name="arrowDown" size={13} />
              </button>
            </div>
          )}

          {!readOnly && isStaged && onUnstage && (
            <button
              type="button"
              className="diff-action-btn"
              onClick={onUnstage}
              title={zh ? "取消暂存该文件" : "Unstage file"}
            >
              <AppIcon name="undo" size={13} />
              <span>{zh ? "取消暂存" : "Unstage"}</span>
            </button>
          )}
          {!readOnly && !isStaged && onStage && (
            <button
              type="button"
              className="diff-action-btn accent"
              onClick={onStage}
              title={zh ? "暂存该文件" : "Stage file"}
            >
              <AppIcon name="plus" size={13} />
              <span>{zh ? "暂存更改" : "Stage"}</span>
            </button>
          )}
          {!readOnly && !isStaged && onDiscard && !isNotRepo && (
            <button
              type="button"
              className="diff-action-btn discard"
              onClick={onDiscard}
              title={zh ? "放弃此文件更改" : "Discard changes"}
            >
              <AppIcon name="trash" size={13} />
              <span>{zh ? "放弃" : "Discard"}</span>
            </button>
          )}

          <SegmentedControl
            size="sm"
            value={viewMode}
            onChange={setViewMode}
            aria-label={zh ? "差异视图模式" : "Diff view mode"}
            options={[
              { value: "unified", label: zh ? "统一" : "Unified" },
              { value: "split", label: zh ? "并排" : "Split" },
            ]}
          />

          <button
            type="button"
            className="ui-icon-button ui-icon-button-sm diff-close-icon"
            onClick={onClose}
            title={zh ? "关闭并返回对话" : "Close diff"}
            aria-label={zh ? "关闭差异视图" : "Close diff"}
          >
            <AppIcon name="close" size={14} />
          </button>
        </div>
      </div>

      <div className="diff-viewer-body">
        {isNotRepo ? (
          <div className="diff-empty-notice">
            {zh
              ? "当前项目尚未初始化为 Git 仓库"
              : "Project is not a Git repository"}
          </div>
        ) : (
          <>
            {parsed.hunks.length > 0
              ? parsed.hunks.map((hunk, hunkIndex) => (
                  <div
                    ref={(el) => {
                      hunkRefs.current[hunkIndex] = el;
                    }}
                    className={`diff-hunk${activeHunk === hunkIndex ? " is-active" : ""}`}
                    key={`${hunk.header}-${hunkIndex}`}
                  >
                    <div className="diff-line diff-line-hunk diff-hunk-head">
                      <span className="diff-line-content">{hunk.header}</span>
                      {!readOnly && onApplyHunk && (
                        <button
                          type="button"
                          className="diff-hunk-action"
                          onClick={() =>
                            onApplyHunk(hunkPatch(parsed, hunkIndex), isStaged)
                          }
                        >
                          <AppIcon
                            name={isStaged ? "undo" : "plus"}
                            size={11}
                          />
                          <span>
                            {isStaged
                              ? zh
                                ? "取消暂存此块"
                                : "Unstage hunk"
                              : zh
                                ? "暂存此块"
                                : "Stage hunk"}
                          </span>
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
                      unifiedLines(hunk).map((row, idx) => (
                        <div
                          key={idx}
                          className={`diff-line diff-line-${row.kind === "add" ? "addition" : row.kind === "del" ? "deletion" : "context"}`}
                        >
                          <span className="diff-line-num old">
                            {row.oldNum ?? ""}
                          </span>
                          <span className="diff-line-num new">
                            {row.newNum ?? ""}
                          </span>
                          <span className="diff-line-sign" aria-hidden="true">
                            {row.prefix}
                          </span>
                          <span className="diff-line-content">
                            {row.text || " "}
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
                {zh ? "此文件暂无差异内容" : "No diff content to display"}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
