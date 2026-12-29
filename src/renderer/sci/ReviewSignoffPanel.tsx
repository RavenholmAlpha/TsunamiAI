import { useCallback, useEffect, useState } from "react";
import type { Language, RunEvent } from "../../shared/contracts.js";
import type {
  SciBlockRecord,
  SciLibraryFault,
  SciReviewEvent,
  SciReviewProposal,
} from "../../shared/sci-contracts.js";
import type { DockRequest } from "../RightDock";
import { describeFailure } from "../ui/TechnicalErrorDetails";
import { FaultList } from "./LibraryFaults";
import { LoadFailure } from "./LoadFailure";
import { useLoaded } from "./libraryData";

export interface ReviewSignoffPanelProps {
  projectId?: string;
  language: Language;
  request: DockRequest;
  subscribe?: (listener: (event: RunEvent) => void) => () => void;
  focusBlockId?: string;
  focusSeq?: number;
  onPendingCountChange?: (count: number) => void;
}

function formatReviewStatus(status: string, zh: boolean): string {
  const map: Record<string, [string, string]> = {
    supported_under_assumptions: ["假设下成立", "Supported"],
    partially_checked: ["部分核验", "Partial"],
    verified_against_source: ["对照原文核实", "Verified"],
    disputed: ["存在争议", "Disputed"],
    unchecked: ["未核验", "Unchecked"],
  };
  return map[status]?.[zh ? 0 : 1] ?? status;
}

export function ReviewSignoffPanel({
  projectId,
  language,
  request,
  subscribe,
  focusBlockId,
  focusSeq,
  onPendingCountChange,
}: ReviewSignoffPanelProps) {
  const zh = language === "zh-CN";
  const [blockView, setBlockView] = useState<SciBlockRecord>();
  const [reviewerName, setReviewerName] = useState("researcher");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  // Manual direct human review form
  const [manualBlockId, setManualBlockId] = useState("");
  const [manualKind, setManualKind] = useState<"transcription" | "derivation">(
    "derivation",
  );
  const [manualStatus, setManualStatus] = useState("partially_checked");
  const [manualScope, setManualScope] = useState("");
  const [manualEvidence, setManualEvidence] = useState("");
  const [manualAssumptions, setManualAssumptions] = useState("");
  const [manualLimitations, setManualLimitations] = useState("");

  const signoffs = useLoaded(
    useCallback(async () => {
      const res = (await request("sciReviewList", {
        projectId,
      })) as
        | {
            reviews?: SciReviewEvent[];
            proposals?: SciReviewProposal[];
            unreadable?: SciLibraryFault[];
          }
        | undefined;
      const reviews = Array.isArray(res?.reviews) ? res.reviews : [];
      const proposals = Array.isArray(res?.proposals) ? res.proposals : [];
      const unreadable = Array.isArray(res?.unreadable) ? res.unreadable : [];
      return {
        reviews,
        unreadable,
        pending: proposals.filter((item) => item?.status === "pending"),
      };
    }, [projectId, request]),
    Boolean(projectId),
  );
  const { data, reload } = signoffs;
  useEffect(() => {
    if (data) onPendingCountChange?.(data.pending.length);
  }, [data, onPendingCountChange]);
  const showFailure = useCallback(
    (reason: unknown) => setError(describeFailure(reason, language)),
    [language],
  );

  const inspectBlock = useCallback(
    async (blockId: string) => {
      if (!projectId) return;
      try {
        const blk = (await request("sciShow", {
          projectId,
          blockId,
        })) as SciBlockRecord | undefined;
        if (blk && typeof blk.block_id === "string") {
          setBlockView(blk);
        }
      } catch (err) {
        showFailure(err);
      }
    },
    [projectId, request, showFailure],
  );

  useEffect(() => {
    if (!focusBlockId || !projectId) return;
    void reload();
    void inspectBlock(focusBlockId);
  }, [focusBlockId, focusSeq, projectId, reload, inspectBlock]);

  useEffect(() => {
    if (!subscribe || !projectId) return;
    return subscribe((event) => {
      if (event.projectId && event.projectId !== projectId) return;
      if (
        event.type === "sci.review.proposed" ||
        event.type === "sci.review.signed"
      ) {
        void reload();
      }
    });
  }, [subscribe, projectId, reload]);

  const decideProposal = async (
    proposal: SciReviewProposal,
    decision: "approve" | "reject",
  ) => {
    if (!projectId) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await request("sciReviewSignoff", {
        projectId,
        proposalId: proposal.id,
        decision,
        reviewer: reviewerName.trim() || "human-user",
        blockId: proposal.blockId,
        kind: proposal.kind,
        status: proposal.proposedStatus,
        scope: proposal.scope,
        evidence: proposal.evidence,
        assumptions: proposal.assumptions,
        limitations: proposal.limitations,
      });
      const shortBlockId = String(proposal.blockId ?? "").slice(0, 10);
      setNotice(
        decision === "approve"
          ? zh
            ? `已人工签核并写入不可变核查记录 (${shortBlockId})`
            : `Signed off and recorded immutable review for ${shortBlockId}`
          : zh
            ? "已驳回该 AI 核查建议"
            : "Rejected AI review proposal",
      );
      await reload();
    } catch (err) {
      showFailure(err);
    } finally {
      setBusy(false);
    }
  };

  const submitManualReview = async () => {
    if (
      !projectId ||
      !manualBlockId.trim() ||
      !manualScope.trim() ||
      !manualEvidence.trim()
    )
      return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const assumptions = manualAssumptions
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      await request("sciReviewSignoff", {
        projectId,
        decision: "approve",
        reviewer: reviewerName.trim() || "human-user",
        blockId: manualBlockId.trim(),
        kind: manualKind,
        status: manualStatus,
        scope: manualScope.trim(),
        evidence: manualEvidence.trim(),
        ...(assumptions.length ? { assumptions } : {}),
        ...(manualLimitations.trim()
          ? { limitations: manualLimitations.trim() }
          : {}),
      });
      setNotice(zh ? "已追加人工核查事件" : "Appended human review event");
      setManualScope("");
      setManualEvidence("");
      await reload();
    } catch (err) {
      showFailure(err);
    } finally {
      setBusy(false);
    }
  };

  if (!projectId) {
    return (
      <div className="sci-panel">
        <p className="dock-artifact-hint">
          {zh
            ? "请先选择项目以管理转录核对与推导核查签核。"
            : "Select a project to manage transcription and derivation review sign-offs."}
        </p>
      </div>
    );
  }

  return (
    <div className="sci-panel">
      <div className="sci-reviewer-bar">
        <span className="sci-reviewer-label">{zh ? "签核人" : "Reviewer"}</span>
        <input
          className="sci-input"
          style={{ flex: 1 }}
          value={reviewerName}
          onChange={(e) => setReviewerName(e.target.value)}
          placeholder={zh ? "人工核查人署名" : "Human reviewer signature"}
        />
        <button
          type="button"
          className="sci-mini-btn"
          onClick={() => {
            setError(undefined);
            void reload();
          }}
        >
          {zh ? "刷新" : "Refresh"}
        </button>
      </div>

      {error && (
        <div className="sci-card" role="alert">
          <span className="sci-pill err">{error}</span>
        </div>
      )}
      {notice && (
        <div className="sci-card" role="status">
          <span className="sci-pill ok">{notice}</span>
        </div>
      )}

      {blockView && (
        <div className="sci-verbatim-box">
          <div className="sci-card-head">
            <strong>
              {blockView.relative_path}{" "}
              <code className="sci-badge-mono">
                {(blockView.block_id ?? "").slice(0, 12)}
              </code>
            </strong>
            <button
              type="button"
              className="sci-mini-btn"
              onClick={() => setBlockView(undefined)}
            >
              ×
            </button>
          </div>
          <pre className="sci-verbatim-pre">{blockView.text}</pre>
        </div>
      )}

      <div className="sci-channel-title">
        <span>
          {zh ? "待人工签核建议" : "Pending AI Proposals"}
          {data && ` (${data.pending.length})`}
        </span>
      </div>

      <LoadFailure
        loaded={signoffs}
        what={zh ? "核查记录" : "The reviews"}
        language={language}
      />
      {!data ? (
        signoffs.loading && (
          <p className="dock-artifact-hint">{zh ? "正在加载…" : "Loading…"}</p>
        )
      ) : data.pending.length === 0 ? (
        <p className="dock-artifact-hint">
          {zh
            ? "暂无待签核建议。AI 代理不能自行升级核查状态，其核查建议会汇总于此由你对照原文签核。"
            : "No pending proposals. AI agents cannot self-promote verification states; proposals appear here for human sign-off."}
        </p>
      ) : (
        data.pending.map((p) => {
          const proposalBlockId = String(p.blockId ?? "");
          const proposalAssumptions = Array.isArray(p.assumptions)
            ? p.assumptions
            : [];
          return (
            <div key={p.id} className="sci-card">
              <div className="sci-card-head">
                <strong>
                  {p.kind} →{" "}
                  <span className="sci-pill warn" title={p.proposedStatus}>
                    {formatReviewStatus(p.proposedStatus ?? "", zh)}
                  </span>
                </strong>
                <code className="sci-badge-mono">
                  {proposalBlockId.slice(0, 12)}
                </code>
              </div>
              <div style={{ fontSize: 11.5 }}>
                <strong>{zh ? "范围：" : "Scope: "}</strong>
                {p.scope}
              </div>
              <div style={{ fontSize: 11.5 }}>
                <strong>{zh ? "依据：" : "Evidence: "}</strong>
                {p.evidence}
              </div>
              {proposalAssumptions.length > 0 && (
                <div style={{ fontSize: 11.5 }}>
                  <strong>{zh ? "假设：" : "Assumptions: "}</strong>
                  {proposalAssumptions.join("; ")}
                </div>
              )}
              {p.limitations && (
                <div style={{ fontSize: 11.5 }}>
                  <strong>{zh ? "局限：" : "Limitations: "}</strong>
                  {p.limitations}
                </div>
              )}
              <div className="sci-row">
                <button
                  type="button"
                  className="sci-mini-btn"
                  disabled={!proposalBlockId}
                  onClick={() => void inspectBlock(proposalBlockId)}
                >
                  {zh ? "对照原文" : "Inspect source"}
                </button>
                <button
                  type="button"
                  className="sci-mini-btn primary"
                  disabled={busy}
                  onClick={() => void decideProposal(p, "approve")}
                >
                  {zh ? "人工签核通过" : "Approve & Sign"}
                </button>
                <button
                  type="button"
                  className="sci-mini-btn danger"
                  disabled={busy}
                  onClick={() => void decideProposal(p, "reject")}
                >
                  {zh ? "驳回" : "Reject"}
                </button>
              </div>
            </div>
          );
        })
      )}

      <details className="sci-card">
        <summary style={{ cursor: "pointer", fontWeight: 600 }}>
          {zh ? "手动追加人工核查事件" : "Record Manual Human Review"}
        </summary>
        <form
          className="sci-form-stack"
          style={{ marginTop: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            void submitManualReview();
          }}
        >
          <input
            className="sci-input"
            value={manualBlockId}
            onChange={(e) => setManualBlockId(e.target.value)}
            placeholder="block_id"
          />
          <div className="sci-row">
            <select
              className="sci-select"
              style={{ flex: 1 }}
              value={manualKind}
              onChange={(e) => {
                const next = e.target.value as "transcription" | "derivation";
                setManualKind(next);
                setManualStatus(
                  next === "transcription" ? "checked" : "partially_checked",
                );
              }}
            >
              <option value="transcription">transcription</option>
              <option value="derivation">derivation</option>
            </select>
            <select
              className="sci-select"
              style={{ flex: 1 }}
              value={manualStatus}
              onChange={(e) => setManualStatus(e.target.value)}
            >
              {manualKind === "transcription" ? (
                <>
                  <option value="checked">checked</option>
                  <option value="disputed">disputed</option>
                  <option value="unreviewed">unreviewed</option>
                </>
              ) : (
                <>
                  <option value="partially_checked">partially_checked</option>
                  <option value="supported_under_assumptions">
                    supported_under_assumptions
                  </option>
                  <option value="disputed">disputed</option>
                </>
              )}
            </select>
          </div>
          <input
            className="sci-input"
            value={manualScope}
            onChange={(e) => setManualScope(e.target.value)}
            placeholder={
              zh ? "核查范围（如 Eq. 4 符号与定义域）" : "Review scope"
            }
          />
          <input
            className="sci-input"
            value={manualEvidence}
            onChange={(e) => setManualEvidence(e.target.value)}
            placeholder={
              zh
                ? "核查依据（如 run_id 或原 PDF 第 3 页核对）"
                : "Evidence / run_id"
            }
          />
          <textarea
            className="sci-textarea"
            rows={2}
            value={manualAssumptions}
            onChange={(e) => setManualAssumptions(e.target.value)}
            placeholder={
              zh
                ? "显式假设（每行一条，supported_under_assumptions 必填）"
                : "Explicit assumptions (one per line)"
            }
          />
          <input
            className="sci-input"
            value={manualLimitations}
            onChange={(e) => setManualLimitations(e.target.value)}
            placeholder={
              zh
                ? "适用局限（supported_under_assumptions 必填）"
                : "Explicit limitations"
            }
          />
          <button
            type="submit"
            className="sci-mini-btn primary"
            disabled={busy}
          >
            {zh ? "提交不可变人工核查记录" : "Commit Human Review"}
          </button>
        </form>
      </details>

      <div className="sci-channel-title">
        <span>
          {zh ? "已归档核查事件" : "Committed Review Events"}
          {data && ` (${data.reviews.length})`}
        </span>
      </div>
      {data && data.unreadable.length > 0 && (
        <div className="sci-notice-banner err">
          <FaultList
            label={
              zh
                ? `有 ${data.unreadable.length} 条核查记录无法读取，没有计入`
                : `${data.unreadable.length} ${data.unreadable.length === 1 ? "review cannot be read and does" : "reviews cannot be read and do"} not count`
            }
            faults={data.unreadable}
            language={language}
          />
        </div>
      )}
      {(data?.reviews ?? []).slice(0, 20).map((ev) => (
        <div key={ev.review_id} className="sci-card">
          <div className="sci-card-head">
            <strong>
              {ev.kind}: <span className="sci-pill ok">{ev.status}</span>
            </strong>
            <code className="sci-badge-mono">
              {String(ev.block_id ?? "").slice(0, 12)}
            </code>
          </div>
          <div className="sci-card-meta">
            <span>
              {ev.reviewer} ({ev.reviewer_type})
            </span>
            <span>{ev.scope}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
