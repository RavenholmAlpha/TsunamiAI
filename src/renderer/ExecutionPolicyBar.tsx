import { useEffect, useState } from "react";
import type {
  EffectiveExecutionConfig,
  Language,
  PermissionMode,
  ProviderConfig,
  RunSummary,
} from "../shared/contracts";
import { Select } from "./ui/index.js";
import {
  describeFailure,
  TechnicalErrorDetails,
} from "./ui/TechnicalErrorDetails";
import type { HistoryRequest } from "./useSessionHistory";

const permissionLabels: Record<PermissionMode, [string, string]> = {
  ask: ["人工审批", "Ask approval"],
  auto: ["自动审批", "Auto approval"],
  full: ["完全权限", "Full access"],
  yolo: ["YOLO（免确认）", "YOLO (auto-approve)"],
};

const PERMISSION_RANK: Record<PermissionMode, number> = {
  ask: 0,
  auto: 1,
  full: 2,
  yolo: 3,
};

const YOLO_EXPLAINER = {
  "zh-CN":
    "YOLO 自动跳过应用内工具确认，但仍保留审计日志、预算上限、AITL 并发路径锁与人类科研签发门禁。",
  "en-US":
    "YOLO skips in-app tool confirmations while preserving audit logs, budget caps, AITL path leases, and human research sign-off gates.",
} as const;
function executionLabel(value: string, zh: boolean) {
  return value === "trusted_local"
    ? zh
      ? "可信本机，无系统隔离"
      : "Trusted local, no OS isolation"
    : value === "isolated"
      ? zh
        ? "系统隔离"
        : "Isolated"
      : zh
        ? "未知模式"
        : "Unknown";
}
function sourceLabel(value: string, zh: boolean) {
  return (
    (
      {
        project: zh ? "项目继承" : "Project inherited",
        parent: zh ? "父任务继承" : "Parent inherited",
        explicit: zh ? "本次明确选择" : "Explicit selection",
      } as Record<string, string>
    )[value] ?? (zh ? "来源未知" : "Unknown source")
  );
}
function backendLabel(value: string | undefined, zh: boolean) {
  if (!value) return zh ? "未知" : "Unknown";
  if (value === "none") return zh ? "无（未安装）" : "None installed";
  if (value === "windows-appcontainer") return "Windows AppContainer";
  return value;
}
function formatProbeTime(value: string | undefined, language: Language) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(language === "zh-CN" ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
function shortHash(value: string | undefined) {
  if (!value) return "—";
  return value.length > 16 ? value.slice(0, 16) + "…" : value;
}
function policyLabel(value: EffectiveExecutionConfig, zh: boolean) {
  return {
    permission: permissionLabels[value.permissionMode] ?? [
      "未知权限",
      "Unknown permission",
    ],
    execution: executionLabel(value.executionMode, zh),
    source: sourceLabel(value.source, zh),
    root: value.projectRoot,
    model: value.model || (zh ? "模型未知" : "Model unknown"),
    provider: value.providerId || (zh ? "供应方未知" : "Provider unknown"),
    budget: [
      // Counted in runs of the goal whose budget this is, not in steps of the model.
      [zh ? "运行次数上限" : "Run limit", value.limits.steps],
      [zh ? "Token上限" : "Token limit", value.limits.tokens],
      [
        zh ? "活跃时间上限" : "Active time limit",
        value.limits.timeMs === undefined
          ? undefined
          : Math.round(value.limits.timeMs / 60000) + (zh ? " 分钟" : " min"),
      ],
      [zh ? "并发上限" : "Concurrency limit", value.limits.concurrency],
    ].filter((item) => item[1] !== undefined),
  };
}

function Chip({
  label,
  value,
  tone,
  whole,
}: {
  label: string;
  value: string;
  tone?: "warning";
  /** Never shortened, however narrow the row is. */
  whole?: boolean;
}) {
  return (
    <span
      className={whole ? "policy-chip policy-chip-whole" : "policy-chip"}
      data-tone={tone}
    >
      <span className="policy-chip-key">{label}</span>
      <span className="policy-chip-value" title={value}>
        {value}
      </span>
    </span>
  );
}

export function ExecutionPolicyBar({
  language,
  cwd,
  permission,
  projectPermission,
  onPermission,
  provider,
  mode,
  onMode,
  request,
  run,
}: {
  language: Language;
  cwd: string;
  permission: PermissionMode;
  projectPermission?: PermissionMode;
  onPermission?: (mode: PermissionMode) => void;
  provider?: ProviderConfig;
  mode: "trusted_local" | "isolated";
  onMode: (mode: "trusted_local" | "isolated") => void;
  request: HistoryRequest;
  run?: RunSummary;
}) {
  const zh = language === "zh-CN";
  const [capability, setCapability] = useState<{
    backend: string;
    policyHash?: string;
    probedAt?: string;
    isolated: { available: boolean; reason?: string };
  }>();
  const [error, setError] = useState<string>();
  const load = () => {
    void request("executionCapabilities")
      .then((value) => {
        setCapability(value as typeof capability);
        setError(undefined);
      })
      .catch((error) => setError(String(error)));
  };
  useEffect(load, [request]);
  const config =
    run?.effectiveConfigStatus === "known" ? run.effectiveConfig : undefined;
  const labels = config ? policyLabel(config, zh) : undefined;
  // A host that answers with an unexpected shape must not crash the shell; treat
  // any missing probe payload as "unknown" instead of throwing on `.available`.
  const isolated = capability?.isolated;
  const isolationState = !isolated
    ? "unknown"
    : isolated.available
      ? "available"
      : "unavailable";
  const isolationText =
    isolationState === "unknown"
      ? zh
        ? "隔离能力未知"
        : "Isolation unknown"
      : isolationState === "available"
        ? zh
          ? "隔离可用"
          : "Isolation available"
        : zh
          ? "隔离不可用"
          : "Isolation unavailable";
  const isolationReason = isolated?.reason
    ? isolationState === "available"
      ? zh
        ? "已检测到可用的 OS 隔离后端。"
        : "A usable OS isolation backend was detected."
      : zh
        ? "未检测到可用的 OS 隔离后端。"
        : "No usable OS isolation backend was detected."
    : zh
      ? "尚未探测。"
      : "Not probed yet.";
  // One capability disclosure for the whole bar: rendered inside the persisted
  // group when a run exists and inside the next request section otherwise.
  const capabilityDetails = (
    <details className="policy-capability-details policy-disclosure">
      <summary>
        <span className="policy-status" data-state={isolationState}>
          <i className="policy-status-dot" aria-hidden="true" />
          {isolationText}
        </span>
      </summary>
      <div className="policy-panel">
        <h4 className="policy-panel-title">
          {zh ? "隔离能力探测" : "Isolation probe"}
        </h4>
        <dl className="policy-fields">
          <dt>{zh ? "后端" : "Backend"}</dt>
          <dd>{backendLabel(capability?.backend, zh)}</dd>
          <dt>{zh ? "状态" : "Status"}</dt>
          <dd>{isolationText}</dd>
          <dt>{zh ? "说明" : "Detail"}</dt>
          <dd className="policy-reason">{isolationReason}</dd>
          <dt>policyHash</dt>
          <dd>
            <span className="policy-hash" title={capability?.policyHash ?? ""}>
              {shortHash(capability?.policyHash)}
            </span>
          </dd>
          <dt>{zh ? "探测时间" : "Probed at"}</dt>
          <dd>{formatProbeTime(capability?.probedAt, language)}</dd>
          <dt>{zh ? "工作目录" : "Working directory"}</dt>
          <dd className="policy-mono">{cwd}</dd>
        </dl>
        <div className="policy-panel-actions">
          <button type="button" className="policy-action" onClick={load}>
            {zh ? "重新探测" : "Probe again"}
          </button>
          {isolated?.reason ? (
            <details className="policy-technical">
              <summary>{zh ? "原始响应" : "Raw response"}</summary>
              <pre>{isolated.reason}</pre>
            </details>
          ) : null}
        </div>
        {error && (
          <div className="policy-error" role="alert">
            {zh
              ? "读取隔离能力失败："
              : "Could not read isolation capability: "}
            {describeFailure(error, language)}
            <TechnicalErrorDetails value={error} language={language} />
          </div>
        )}
      </div>
    </details>
  );
  return (
    <section
      className="execution-policy compact"
      aria-label={zh ? "执行策略" : "Execution policy"}
    >
      {run && (
        <div className="persisted-policy-group">
          <section
            className="effective-policy"
            aria-label={
              zh ? "当前运行生效策略" : "Persisted policy for current run"
            }
          >
            <h3>{zh ? "当前运行" : "Current run"}</h3>
            {labels ? (
              <div
                className="policy-summary"
                aria-label={zh ? "策略摘要" : "Policy summary"}
              >
                <Chip
                  label={zh ? "模式" : "Mode"}
                  value={labels.execution}
                  whole
                />
                <Chip
                  label={zh ? "权限" : "Permission"}
                  value={labels.permission[zh ? 0 : 1]}
                />
                <Chip label={zh ? "模型" : "Model"} value={labels.model} />
                <Chip label={zh ? "来源" : "Source"} value={labels.source} />
                {labels.budget.length > 0 && (
                  <Chip
                    label={zh ? "预算" : "Budget"}
                    value={labels.budget
                      .map(([name, value]) => name + ": " + String(value))
                      .join(" · ")}
                  />
                )}
              </div>
            ) : (
              <p className="policy-unknown">
                {zh
                  ? "策略未知（旧记录或配置损坏）。不会用当前设置推测。"
                  : "Policy unknown (legacy record or damaged configuration). Current settings are not used to infer it."}
              </p>
            )}
            <div className="policy-disclosures">
              {config && (
                <details className="policy-persisted-details policy-disclosure">
                  <summary>{zh ? "原始策略" : "Raw policy"}</summary>
                  <div className="policy-panel">
                    <pre>{JSON.stringify(config, null, 2)}</pre>
                  </div>
                </details>
              )}
              {capabilityDetails}
            </div>
          </section>
        </div>
      )}
      <section
        className="next-request-policy"
        aria-label={zh ? "下次请求设置" : "Next request settings"}
      >
        <h3>{zh ? "下次请求设置" : "Next request settings"}</h3>
        <div className="policy-summary">
          <Chip
            label={zh ? "模型" : "Model"}
            value={provider?.modelId ?? (zh ? "未配置" : "Not configured")}
          />
          {(() => {
            const isCapped =
              Boolean(projectPermission) &&
              PERMISSION_RANK[permission] > PERMISSION_RANK[projectPermission!];
            const effectivePermission = isCapped
              ? projectPermission!
              : permission;
            const permTooltip = isCapped
              ? zh
                ? `项目策略为「${permissionLabels[projectPermission!][0]}」，实际生效权限将被限制为此等级。`
                : `Project policy is "${permissionLabels[projectPermission!][1]}"; effective runs are capped at that ceiling.`
              : permission === "yolo"
                ? YOLO_EXPLAINER[language]
                : undefined;
            if (onPermission) {
              return (
                <label
                  className="policy-chip policy-chip-select"
                  data-tone={
                    isCapped || permission === "yolo" || permission === "full"
                      ? "warning"
                      : undefined
                  }
                  title={permTooltip}
                >
                  <span className="policy-chip-key">
                    {zh ? "权限" : "Permission"}
                  </span>
                  <Select
                    className="policy-meta-select"
                    value={permission}
                    aria-label={zh ? "权限" : "Permission"}
                    onChange={(next) => onPermission(next as PermissionMode)}
                  >
                    {(["ask", "auto", "full", "yolo"] as const).map((item) => (
                      <option key={item} value={item}>
                        {permissionLabels[item][zh ? 0 : 1]}
                      </option>
                    ))}
                  </Select>
                  {isCapped && (
                    <span className="policy-ceiling-warn" role="status">
                      {zh
                        ? `生效: ${permissionLabels[effectivePermission][0]}`
                        : `Effective: ${permissionLabels[effectivePermission][1]}`}
                    </span>
                  )}
                </label>
              );
            }
            return (
              <Chip
                label={zh ? "权限" : "Permission"}
                value={
                  isCapped
                    ? `${permissionLabels[effectivePermission][zh ? 0 : 1]} (${zh ? "受项目策略限制" : "capped by project"})`
                    : permissionLabels[permission][zh ? 0 : 1]
                }
                tone={
                  isCapped || permission === "yolo" || permission === "full"
                    ? "warning"
                    : undefined
                }
              />
            );
          })()}
          <label className="policy-chip policy-chip-select">
            <span className="policy-chip-key">
              {zh ? "执行模式" : "Execution mode"}
            </span>
            <Select
              className="policy-meta-select"
              value={mode}
              onChange={(next) => onMode(next as typeof mode)}
            >
              <option value="trusted_local">
                {executionLabel("trusted_local", zh)}
              </option>
              <option value="isolated" disabled={!isolated?.available}>
                {executionLabel("isolated", zh)}
                {!isolated?.available
                  ? zh
                    ? "（不可用）"
                    : " (unavailable)"
                  : ""}
              </option>
            </Select>
          </label>
        </div>
        {!run && capabilityDetails}
      </section>
    </section>
  );
}
