import { useCallback, useEffect, useState } from "react";
import type { Language } from "../shared/contracts";
import { describeFailure } from "./ui/TechnicalErrorDetails";

interface WorktreeRow {
  id: string;
  path: string;
  branch?: string;
  status: string;
  createdAt: string;
}

type Request = (
  method: "listWorktrees" | "createWorktree" | "removeWorktree",
  params: Record<string, unknown>,
) => Promise<unknown>;

/** Branch names git accepts and that are safe as a directory name. */
export function isValidBranchName(name: string): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(name) &&
    !name.includes("..") &&
    !name.endsWith("/") &&
    !name.endsWith(".lock")
  );
}

/** Worktrees live next to the project: <root>-worktrees/<branch>. */
export function worktreePathFor(rootPath: string, branch: string): string {
  const sep = rootPath.includes("\\") ? "\\" : "/";
  const root = rootPath.replace(/[\\/]+$/, "");
  return `${root}-worktrees${sep}${branch.replace(/\//g, "-")}`;
}

export function WorktreePanel({
  projectId,
  rootPath,
  language,
  request,
}: {
  projectId?: string;
  rootPath?: string;
  language: Language;
  request: Request;
}) {
  const zh = language === "zh-CN";
  const [rows, setRows] = useState<WorktreeRow[]>([]);
  const [branch, setBranch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    if (!projectId) return setRows([]);
    try {
      const result = await request("listWorktrees", { projectId });
      setRows(
        Array.isArray(result)
          ? (result as WorktreeRow[]).filter((row) => row.status !== "removed")
          : [],
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [projectId, request]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (operation: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await operation();
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const name = branch.trim();
  const valid = isValidBranchName(name);
  return (
    <section
      className="worktree-panel"
      aria-label={zh ? "Git 工作树" : "Git worktrees"}
    >
      <h2>{zh ? "工作树" : "Worktrees"}</h2>
      <p className="worktree-hint">
        {zh
          ? "在独立目录的新分支上并行工作，互不影响当前工作区。"
          : "Work on a new branch in a separate directory without touching the current checkout."}
      </p>
      <form
        className="worktree-create"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid || !rootPath || !projectId) return;
          void run(async () => {
            await request("createWorktree", {
              projectId,
              branch: name,
              targetPath: worktreePathFor(rootPath, name),
            });
            setBranch("");
          });
        }}
      >
        <input
          value={branch}
          onChange={(event) => setBranch(event.target.value)}
          placeholder={
            zh ? "新分支名，如 feature/login" : "New branch, e.g. feature/login"
          }
          aria-label={zh ? "分支名" : "Branch name"}
          aria-invalid={Boolean(name) && !valid}
        />
        <button type="submit" disabled={busy || !valid || !projectId}>
          {zh ? "创建" : "Create"}
        </button>
      </form>
      {error && (
        <p className="worktree-error" role="alert">
          {describeFailure(error, language)}
        </p>
      )}
      {rows.length === 0 ? (
        <p className="worktree-empty">
          {zh ? "还没有工作树" : "No worktrees yet"}
        </p>
      ) : (
        <ul className="worktree-list">
          {rows.map((row) => (
            <li key={row.id}>
              <div className="truncate">
                <strong>
                  {row.branch ?? (zh ? "(分离 HEAD)" : "(detached)")}
                </strong>
                <code title={row.path}>{row.path}</code>
              </div>
              <button
                type="button"
                disabled={busy}
                aria-label={`${zh ? "移除" : "Remove"} ${row.branch ?? row.path}`}
                onClick={() =>
                  void run(async () => {
                    const result = (await request("removeWorktree", {
                      projectId,
                      targetPath: row.path,
                    })) as { ok?: boolean; stderr?: string };
                    if (result && result.ok === false)
                      throw new Error(
                        result.stderr ||
                          (zh
                            ? "移除失败：工作树可能有未提交的改动"
                            : "Remove failed: the worktree may have uncommitted changes"),
                      );
                  })
                }
              >
                {zh ? "移除" : "Remove"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
