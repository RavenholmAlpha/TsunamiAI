import { useEffect, useMemo, useRef, useState } from "react";
import type {
  AppSnapshot,
  Language,
  ProviderConfig,
  ProviderQuotaInfo,
} from "../shared/contracts.js";
import {
  type Copy,
  DEFAULT_CODEX_CREDENTIAL_REF,
  type OAuthStatus,
} from "./App.js";
import {
  formatClock,
  formatDateTime,
  formatDuration,
  formatPercent,
  formatTokens,
} from "./format.js";
import { Button, EmptyState, useConfirm } from "./ui/index.js";
import { describeFailure } from "./ui/TechnicalErrorDetails";

interface ModelManagementProps {
  snapshot?: AppSnapshot;
  t: Copy;
  language: Language;
  activeProviderId?: string;
  onProvider: () => void;
  onAddToProvider: (p: ProviderConfig) => void;
  onEditProvider: (p: ProviderConfig) => void;
  onDeleteProvider: (id: string) => Promise<void>;
  onSetActiveProvider: (id: string) => void;
  onRefresh: () => Promise<void>;
  /** ChatGPT authorization state per credentialRef, one entry per account. */
  oauthStatuses: Record<string, OAuthStatus>;
  onLoginOAuth?: (credentialRef?: string) => Promise<boolean>;
}

function isLocalEndpoint(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(
    baseUrl.trim(),
  );
}

function renderApiQuotaPanel(
  qInfo?: ProviderQuotaInfo,
  isZh = true,
  baseUrl?: string,
) {
  const summary = qInfo?.usageSummary;
  if (
    !summary &&
    !qInfo?.quota?.formattedUsed &&
    !qInfo?.quota?.formattedTotal &&
    isLocalEndpoint(baseUrl)
  ) {
    return (
      <div className="card-quota-section card-quota-local">
        <div className="quota-head-row">
          <span className="quota-local-dot" aria-hidden="true" />
          <strong>{isZh ? "本地推理端点" : "Local inference endpoint"}</strong>
          <span className="quota-local-meta">
            {isZh ? "无上游云端额度消耗" : "No upstream cloud quota"}
          </span>
        </div>
      </div>
    );
  }

  if (summary && summary.mode === "deepseek") {
    const totalBal =
      summary.balance != null ? `¥${summary.balance.toFixed(2)}` : "-";
    const grantedBal = summary.details?.find((d) => d.key === "grantedBalance")
      ?.value
      ? `¥${Number(
          summary.details.find((d) => d.key === "grantedBalance")!.value,
        ).toFixed(2)}`
      : "-";
    const toppedBal = summary.details?.find((d) => d.key === "toppedUpBalance")
      ?.value
      ? `¥${Number(
          summary.details.find((d) => d.key === "toppedUpBalance")!.value,
        ).toFixed(2)}`
      : "-";

    return (
      <div className="card-quota-section codex-api-key-usage-panel sub2api">
        <div className="codex-api-key-usage-grid">
          <div>
            <span>{isZh ? "总余额" : "Total Balance"}</span>
            <strong>{totalBal}</strong>
          </div>
          <div>
            <span>{isZh ? "赠金余额" : "Granted Balance"}</span>
            <strong>{grantedBal}</strong>
          </div>
          <div>
            <span>{isZh ? "充值余额" : "Topped-up Balance"}</span>
            <strong>{toppedBal}</strong>
          </div>
        </div>
        {qInfo?.quota?.source === "upstream" && (
          <small className="quota-probe-badge">
            {isZh ? "上游实时额度" : "Upstream Verified"}
          </small>
        )}
      </div>
    );
  }

  if (summary && summary.mode === "token_plan") {
    const remainingVal =
      summary.remaining != null ? formatPercent(summary.remaining) : "—";
    const planVal = summary.planName || "Token Plan";
    const resetTs = summary.details?.find(
      (d) => d.key === "expiresAt" || d.key === "nextResetTime",
    )?.value;
    const resetVal =
      resetTs && !Number.isNaN(Number(resetTs))
        ? new Date(Number(resetTs) * 1000).toLocaleDateString()
        : "—";
    const usedPct =
      summary.quotaUsed ??
      (summary.remaining != null ? 100 - summary.remaining : 0);

    return (
      <div className="card-quota-section codex-api-key-usage-panel token-plan">
        <div className="codex-api-key-usage-grid">
          <div>
            <span>{isZh ? "剩余" : "Remaining"}</span>
            <strong>{remainingVal}</strong>
          </div>
          <div>
            <span>{isZh ? "套餐" : "Plan"}</span>
            <strong>{planVal}</strong>
          </div>
          <div>
            <span>{isZh ? "下次重置" : "Next Reset"}</span>
            <strong>{resetVal}</strong>
          </div>
        </div>
        <div className="provider-quota-bar-track" style={{ marginTop: 8 }}>
          <div
            className="provider-quota-bar-fill green-gradient"
            style={{ width: `${Math.max(4, Math.min(100, 100 - usedPct))}%` }}
          />
        </div>
      </div>
    );
  }

  if (summary && summary.mode === "sub2api") {
    const balVal =
      summary.remaining != null
        ? `$${summary.remaining.toFixed(2)}`
        : summary.balance != null
          ? `$${summary.balance.toFixed(2)}`
          : "—";
    const reqVal =
      summary.todayRequests != null
        ? summary.todayRequests.toLocaleString("en-US")
        : "—";
    const tokVal =
      summary.todayTotalTokens != null
        ? formatTokens(summary.todayTotalTokens)
        : "—";

    return (
      <div className="card-quota-section codex-api-key-usage-panel sub2api">
        <div className="codex-api-key-usage-grid">
          <div>
            <span>{isZh ? "账户余额" : "Account Balance"}</span>
            <strong>{balVal}</strong>
          </div>
          <div>
            <span>{isZh ? "今日请求" : "Today Requests"}</span>
            <strong>{reqVal}</strong>
          </div>
          <div>
            <span>{isZh ? "今日 Token" : "Today Tokens"}</span>
            <strong>{tokVal}</strong>
          </div>
        </div>
        {qInfo?.quota?.source === "upstream" && (
          <small className="quota-probe-badge">
            {isZh ? "上游实时额度" : "Upstream Verified"}
          </small>
        )}
      </div>
    );
  }

  // Default: new_api / OneAPI / standard proxy
  const snapshot = qInfo?.newApiSnapshot;
  const isUnlimited =
    summary?.quotaUnlimited ??
    (snapshot?.granted != null && snapshot.granted >= 100_000_000);
  // Upstream figures only. An unprobed or offline provider shows "-" rather
  // than invented amounts that look like a real balance.
  const usedStr = qInfo?.quota?.formattedUsed;
  const totalStr = isUnlimited
    ? isZh
      ? "不限量"
      : "Unlimited"
    : qInfo?.quota?.formattedTotal;
  const pct = isUnlimited ? 100 : qInfo?.quota?.percentage;
  const expiresAtTs = snapshot?.expiresAt;
  const expiresText =
    expiresAtTs && expiresAtTs > 0
      ? new Date(expiresAtTs * 1000).toLocaleDateString()
      : undefined;

  return (
    <div className="card-quota-section">
      <div className="quota-head-row">
        <div className="quota-icon-title">
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="quota-icon"
            aria-hidden="true"
          >
            <ellipse cx="12" cy="5" rx="9" ry="3" />
            <path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3" />
            <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" />
          </svg>
          <strong>{isZh ? "额度" : "Quota"}</strong>
        </div>
        <div className="quota-values">
          {isUnlimited ? (
            <span className="quota-used">{isZh ? "不限量" : "Unlimited"}</span>
          ) : usedStr === undefined && totalStr === undefined ? (
            <span className="quota-used">
              {isZh ? "额度未知" : "Quota unknown"}
            </span>
          ) : (
            <>
              <span className="quota-used">{usedStr ?? "-"}</span>
              <span className="quota-slash"> / </span>
              <span className="quota-total">{totalStr ?? "-"}</span>
            </>
          )}
        </div>
      </div>
      <div
        className="provider-quota-bar-track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct === undefined ? undefined : Math.round(pct)}
        aria-label={isZh ? "额度使用比例" : "Quota usage"}
      >
        <div
          className="provider-quota-bar-fill green-gradient"
          style={{
            width: `${Math.max(4, Math.min(100, pct ?? 0))}%`,
            // An unknown percentage draws no bar at all.
            opacity: pct === undefined ? 0 : 1,
          }}
        />
      </div>
      <div className="quota-footer-details">
        {pct !== undefined ? (
          <span className="quota-pct">{formatPercent(pct)}</span>
        ) : null}
        {expiresText ? (
          <span className="quota-reset-text">
            {isZh ? "过期时间: " : "Expires: "} {expiresText}
          </span>
        ) : qInfo?.quota?.source === "upstream" ? (
          <small className="quota-probe-badge">
            {isZh ? "上游实时额度" : "Upstream Verified"}
          </small>
        ) : null}
      </div>
    </div>
  );
}

export function ModelManagement({
  snapshot,
  t,
  language,
  activeProviderId,
  onProvider,
  onAddToProvider,
  onEditProvider,
  onDeleteProvider,
  onSetActiveProvider,
  onRefresh,
  oauthStatuses,
  onLoginOAuth,
}: ModelManagementProps) {
  const [quotas, setQuotas] = useState<Record<string, ProviderQuotaInfo>>({});
  const [loadingQuotas, setLoadingQuotas] = useState<Record<string, boolean>>(
    {},
  );
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testNotice, setTestNotice] = useState<{
    id: string;
    ok: boolean;
    msg: string;
  } | null>(null);
  const { confirm, dialog: confirmDialog } = useConfirm();

  // Group providers by connection: [name, protocol, baseUrl, credentialRef]
  const providerGroups = useMemo(() => {
    const groups = new Map<string, ProviderConfig[]>();
    for (const provider of snapshot?.providers ?? []) {
      const key = JSON.stringify([
        provider.name,
        provider.protocol,
        provider.baseUrl,
        provider.credentialRef,
      ]);
      groups.set(key, [...(groups.get(key) ?? []), provider]);
    }
    return [...groups.values()];
  }, [snapshot?.providers]);

  const apiGroups = useMemo(
    () => providerGroups.filter((g) => g[0]?.protocol !== "openai-codex"),
    [providerGroups],
  );
  const oauthGroups = useMemo(
    () => providerGroups.filter((g) => g[0]?.protocol === "openai-codex"),
    [providerGroups],
  );

  // Fetch quota for a specific provider
  const fetchQuota = async (providerId: string, isOAuth = false) => {
    setLoadingQuotas((prev) => ({ ...prev, [providerId]: true }));
    try {
      const res = (await window.tsunami.request("providerQuota", {
        id: providerId,
        isOAuth,
      })) as ProviderQuotaInfo;
      setQuotas((prev) => ({ ...prev, [providerId]: res }));
    } catch (err) {
      console.warn("Failed to fetch quota for", providerId, err);
    } finally {
      setLoadingQuotas((prev) => ({ ...prev, [providerId]: false }));
    }
  };

  // Stable key of primary connection identities so 15s background snapshot
  // refreshes do not re-poll upstream quota endpoints unnecessarily.
  const providerGroupKey = useMemo(
    () =>
      providerGroups
        .map((group) => {
          const p = group[0];
          return p
            ? `${p.id}:${p.protocol}:${p.baseUrl}:${p.credentialRef ?? ""}`
            : "";
        })
        .join("|"),
    [providerGroups],
  );
  const providerGroupsRef = useRef(providerGroups);
  providerGroupsRef.current = providerGroups;

  // Fetch all quotas on mount and only when the connection set actually changes.
  useEffect(() => {
    for (const group of providerGroupsRef.current) {
      const primary = group[0];
      if (primary) {
        void fetchQuota(primary.id, primary.protocol === "openai-codex");
      }
    }
  }, [providerGroupKey]);

  const refreshAll = async () => {
    await onRefresh();
    for (const group of providerGroups) {
      const primary = group[0];
      if (primary) {
        void fetchQuota(primary.id, primary.protocol === "openai-codex");
      }
    }
  };

  const testConnection = async (provider: ProviderConfig) => {
    setTestingId(provider.id);
    setTestNotice(null);
    try {
      const res = (await window.tsunami.request("testProvider", {
        id: provider.id,
      })) as { ok: boolean; message?: string; latencyMs?: number };
      setTestNotice({
        id: provider.id,
        ok: Boolean(res.ok),
        msg: res.ok
          ? `${language === "zh-CN" ? "测试成功" : "Success"} (${formatDuration(res.latencyMs)})`
          : res.message || (language === "zh-CN" ? "测试失败" : "Failed"),
      });
      setTimeout(() => setTestNotice(null), 4000);
    } catch (err) {
      setTestNotice({
        id: provider.id,
        ok: false,
        msg: describeFailure(err, language),
      });
      setTimeout(() => setTestNotice(null), 4000);
    } finally {
      setTestingId(null);
    }
  };

  const toggleRevealKey = (id: string) => {
    setRevealedKeys((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  /** Copies the endpoint so it can be pasted into another tool. */
  const copyBaseUrl = async (provider: ProviderConfig) => {
    setTestNotice(null);
    try {
      await navigator.clipboard.writeText(provider.baseUrl);
      setTestNotice({
        id: provider.id,
        ok: true,
        msg: language === "zh-CN" ? "已复制基础地址" : "Base URL copied",
      });
    } catch (err) {
      setTestNotice({
        id: provider.id,
        ok: false,
        msg: err instanceof Error ? err.message : String(err),
      });
    }
    setTimeout(() => setTestNotice(null), 4000);
  };

  const isZh = language === "zh-CN";

  return (
    <div className="model-management-view">
      {confirmDialog}
      {/* ── Header: summary + primary actions (the tab already names the page) ── */}
      <div className="model-mgmt-header">
        <div className="model-mgmt-heading">
          <h2>{isZh ? "模型连接" : "Model connections"}</h2>
          <p>
            {isZh
              ? `已配置 ${snapshot?.providers.length || 0} 个模型连接 · 支持 API 上游额度智能探测与 OAuth 实时配额监控`
              : `${snapshot?.providers.length || 0} connections configured · Intelligent quota probing for API & OAuth`}
          </p>
        </div>
        <div className="model-mgmt-header-actions">
          <button
            type="button"
            className="settings-secondary-action refresh-all-btn"
            onClick={() => void refreshAll()}
            title={isZh ? "重新探测并刷新全部额度" : "Refresh all quotas"}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polyline points="23 4 23 10 17 10" />
              <polyline points="1 20 1 14 7 14" />
              <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
            </svg>
            <span>{isZh ? "刷新全部额度" : "Refresh Quotas"}</span>
          </button>
          <button
            type="button"
            className="settings-primary-action add-provider-btn"
            onClick={onProvider}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            <span>{isZh ? "添加供应商" : "Add Provider"}</span>
          </button>
        </div>
      </div>

      {providerGroups.length === 0 && (
        <EmptyState
          className="model-mgmt-empty"
          title={isZh ? "还没有模型供应商" : "No model providers yet"}
          description={
            isZh
              ? "添加一个 API Key 连接，或登录 ChatGPT OAuth，即可在这里查看额度与模型。"
              : "Add an API key connection or sign in with ChatGPT OAuth to see quotas and models here."
          }
          action={
            <Button variant="primary" onClick={onProvider}>
              {isZh ? "添加第一个供应商" : "Add the first provider"}
            </Button>
          }
        />
      )}

      <div className="provider-cards-grid">
        {/* Section headings keep the API-key and OAuth clusters visually
            apart while the card markup stays a flat grid. */}
        {apiGroups.length > 0 && (
          <h3 className="provider-group-title provider-group-span">
            {isZh ? "API Key 连接" : "API key connections"}
            <small>{apiGroups.length}</small>
          </h3>
        )}
        {/* 1. API Provider Cards */}
        {apiGroups.map((group) => {
          const primary = group[0]!;
          const qInfo = quotas[primary.id];
          const isLoading = loadingQuotas[primary.id];
          const isCurrent = group.some((p) => p.id === activeProviderId);
          const isRevealed = Boolean(revealedKeys[primary.id]);
          const notice = testNotice?.id === primary.id ? testNotice : null;
          const updatedAt = primary.updatedAt;

          return (
            <div
              key={primary.id}
              className={`provider-card-item${isCurrent ? " current-card" : ""}`}
            >
              {/* Top Row: Name, Badges */}
              <div className="card-head-row">
                <span className="card-title">{primary.name}</span>
                <div className="card-badges">
                  {isCurrent && (
                    <span className="card-badge badge-current">
                      {isZh ? "当前" : "Active"}
                    </span>
                  )}
                  <span className="card-badge badge-api">API</span>
                </div>
              </div>

              {/* Key Information Table: fixed label column, monospace values,
                  copy affordances for the values people paste elsewhere. */}
              <div className="card-info-table">
                <div className="card-info-row">
                  <span className="info-label">API Key</span>
                  <span className="info-value key-val">
                    {isRevealed
                      ? qInfo?.apiKey || "sk-••••••••••••••"
                      : qInfo?.apiKeyMasked || "sk-••••••••••••••"}
                  </span>
                  <button
                    type="button"
                    className="eye-toggle-btn"
                    onClick={() => toggleRevealKey(primary.id)}
                    title={
                      isRevealed
                        ? isZh
                          ? "隐藏"
                          : "Hide"
                        : isZh
                          ? "显示"
                          : "Show"
                    }
                  >
                    {isRevealed ? (
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                        <line x1="1" y1="1" x2="23" y2="23" />
                      </svg>
                    ) : (
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    )}
                  </button>
                </div>

                <div className="card-info-row">
                  <span className="info-label">
                    {isZh ? "基础地址" : "Base URL"}
                  </span>
                  <span className="info-value url-val" title={primary.baseUrl}>
                    {primary.baseUrl}
                  </span>
                  <button
                    type="button"
                    className="info-copy-btn"
                    onClick={() => void copyBaseUrl(primary)}
                    title={isZh ? "复制基础地址" : "Copy base URL"}
                    aria-label={isZh ? "复制基础地址" : "Copy base URL"}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <rect x="9" y="9" width="12" height="12" rx="2" />
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                    </svg>
                  </button>
                </div>
              </div>

              {/* Quota Progress / Grid Section Aligned with cockpit-tools */}
              {renderApiQuotaPanel(qInfo, isZh, primary.baseUrl)}

              {/* Configured Models in this Group */}
              <div className="card-models-summary">
                <div className="models-header-row">
                  <span>
                    {isZh ? "模型列表" : "Models"} ({group.length})
                  </span>
                  <button
                    type="button"
                    className="add-model-inline-btn"
                    onClick={() => onAddToProvider(primary)}
                  >
                    + {isZh ? "添加模型" : "Add Model"}
                  </button>
                </div>
                <div className="models-pill-tags">
                  {group.map((m) => {
                    const isModelActive = m.id === activeProviderId;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        className={`model-tag-pill ${isModelActive ? "active-model" : ""}`}
                        onClick={() => onSetActiveProvider(m.id)}
                        title={
                          isZh
                            ? `切换至 ${m.modelId}`
                            : `Switch to ${m.modelId}`
                        }
                      >
                        {isModelActive && <span className="active-dot" />}
                        <span>{m.modelId}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Inline Notice if Test Run */}
              {notice && (
                <div
                  className={`card-test-notice ${notice.ok ? "success" : "fail"}`}
                >
                  {notice.msg}
                </div>
              )}

              {/* Bottom Footer Row */}
              <div className="card-footer-row">
                {updatedAt ? (
                  <time
                    className="card-timestamp"
                    dateTime={updatedAt}
                    title={formatDateTime(updatedAt, language)}
                  >
                    {formatClock(updatedAt)}
                  </time>
                ) : (
                  <span
                    className="card-timestamp"
                    title={isZh ? "未知" : "Unknown"}
                  >
                    —
                  </span>
                )}
                <div className="card-toolbar-btns">
                  {/* 1. Set Active Model */}
                  <button
                    type="button"
                    className={`tool-btn${isCurrent ? " active" : ""}`}
                    onClick={() => onSetActiveProvider(primary.id)}
                    title={isZh ? "设为当前活动模型" : "Set Active"}
                    aria-label={isZh ? "设为当前活动模型" : "Set Active"}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <circle cx="12" cy="12" r="9" />
                      <path d="m9 12 2 2 4-4" />
                    </svg>
                  </button>

                  {/* 2. Edit Pencil */}
                  <button
                    type="button"
                    className="tool-btn"
                    onClick={() => onEditProvider(primary)}
                    title={isZh ? "编辑配置" : "Edit Provider"}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
                    </svg>
                  </button>

                  {/* 3. Play / Test */}
                  <button
                    type="button"
                    className={`tool-btn ${testingId === primary.id ? "spinning" : ""}`}
                    onClick={() => void testConnection(primary)}
                    disabled={testingId === primary.id}
                    title={isZh ? "测试连通性" : "Test Connection"}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <polygon points="5 3 19 12 5 21 5 3" />
                    </svg>
                  </button>

                  {/* 4. Refresh Quota */}
                  <button
                    type="button"
                    className={`tool-btn ${isLoading ? "spinning" : ""}`}
                    onClick={() => void fetchQuota(primary.id, false)}
                    disabled={isLoading}
                    title={isZh ? "重新获取额度" : "Probe Quota"}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <polyline points="23 4 23 10 17 10" />
                      <polyline points="1 20 1 14 7 14" />
                      <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                    </svg>
                  </button>

                  {/* 5. Delete Trash */}
                  <button
                    type="button"
                    className="tool-btn danger"
                    onClick={async () => {
                      const ok = await confirm({
                        title: isZh
                          ? `确定删除供应商「${primary.name}」吗？`
                          : `Delete provider "${primary.name}"?`,
                        description: isZh
                          ? `将移除该连接下的 ${group.length} 个模型配置。`
                          : `This removes ${group.length} model configuration(s) under this connection.`,
                        danger: true,
                        confirmLabel: isZh ? "删除" : "Delete",
                        cancelLabel: isZh ? "取消" : "Cancel",
                      });
                      if (ok) {
                        for (const p of group) {
                          await onDeleteProvider(p.id);
                        }
                      }
                    }}
                    title={isZh ? "删除供应商" : "Delete Provider"}
                    aria-label={isZh ? "删除供应商" : "Delete Provider"}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <polyline points="3 6 5 6 21 6" />
                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                    </svg>
                  </button>
                </div>
              </div>
            </div>
          );
        })}

        {/* 2. OAuth Provider Cards */}
        {oauthGroups.length > 0 && (
          <h3 className="provider-group-title provider-group-span">
            {isZh ? "OAuth 账号" : "OAuth accounts"}
            <small>{oauthGroups.length}</small>
          </h3>
        )}
        {oauthGroups.map((group) => {
          const primary = group[0]!;
          const qInfo = quotas[primary.id];
          const isLoading = loadingQuotas[primary.id];
          const notice = testNotice?.id === primary.id ? testNotice : null;
          const oauthData = qInfo?.oauth;
          const credentialRef =
            primary.credentialRef ?? DEFAULT_CODEX_CREDENTIAL_REF;
          const currentOauthStatus = oauthStatuses[credentialRef];
          const isAuthorized =
            primary.hasCredential &&
            oauthData?.status !== 401 &&
            currentOauthStatus?.authorized !== false &&
            currentOauthStatus?.state !== "expired";

          return (
            <div
              key={primary.id}
              className="provider-card-item oauth-card-item"
            >
              {/* Test Notice Pill */}
              {notice && (
                <div
                  className={`test-notice-pill ${notice.ok ? "notice-ok" : "notice-fail"}`}
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    {notice.ok ? (
                      <polyline points="20 6 9 17 4 12" />
                    ) : (
                      <>
                        <circle cx="12" cy="12" r="10" />
                        <line x1="12" y1="8" x2="12" y2="12" />
                        <line x1="12" y1="16" x2="12.01" y2="16" />
                      </>
                    )}
                  </svg>
                  <span>{notice.msg}</span>
                </div>
              )}

              {/* Top Row: Email, Badges */}
              <div className="card-head-row">
                <span className="card-title oauth-title">
                  {oauthData?.email ||
                    primary.name ||
                    oauthStatuses[
                      primary.credentialRef ?? DEFAULT_CODEX_CREDENTIAL_REF
                    ]?.accountId ||
                    "ChatGPT OAuth"}
                </span>
                <div className="card-badges">
                  {oauthData?.status === 402 ? (
                    <span className="card-badge badge-err-402">
                      <svg
                        width="11"
                        height="11"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <circle cx="12" cy="12" r="10" />
                        <line x1="12" y1="8" x2="12" y2="12" />
                        <line x1="12" y1="16" x2="12.01" y2="16" />
                      </svg>
                      <span>402</span>
                    </span>
                  ) : isAuthorized ? (
                    <span className="card-badge badge-current">
                      {isZh ? "已授权" : "ACTIVE"}
                    </span>
                  ) : currentOauthStatus?.state === "expired" ||
                    oauthData?.status === 401 ? (
                    <span className="card-badge badge-err-402">
                      {isZh ? "授权失效" : "EXPIRED"}
                    </span>
                  ) : (
                    <span className="card-badge badge-model-count">
                      {isZh ? "未连接" : "DISCONNECTED"}
                    </span>
                  )}
                  {oauthData?.planType && (
                    <span className="card-badge badge-plan">
                      {oauthData.planType}
                    </span>
                  )}
                </div>
              </div>

              {/* Sub-row: team, remove the OAuth connection */}
              <div className="card-links-row oauth-sub-row">
                <span className="team-name-text">
                  {isZh
                    ? `团队：${oauthData?.teamName || primary.name || "个人"}`
                    : `Team: ${oauthData?.teamName || primary.name || "Personal"}`}
                </span>
                <button
                  type="button"
                  className="card-link-btn"
                  onClick={async () => {
                    const ok = await confirm({
                      title: isZh
                        ? `移除 OAuth 连接「${primary.name}」？`
                        : `Remove OAuth connection "${primary.name}"?`,
                      description: isZh
                        ? "将解绑此账号下的所有模型配置，需要时可重新登录。"
                        : "Removes all models linked to this OAuth account. You can sign in again anytime.",
                      danger: true,
                      confirmLabel: isZh ? "移除" : "Remove",
                      cancelLabel: isZh ? "取消" : "Cancel",
                    });
                    if (ok) {
                      for (const p of group) {
                        await onDeleteProvider(p.id);
                      }
                    }
                  }}
                >
                  <svg
                    width="11"
                    height="11"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                  </svg>
                  <span>
                    {isZh ? "移除 OAuth 连接" : "Remove OAuth connection"}
                  </span>
                </button>
              </div>

              {/* Models List Pills */}
              <div className="card-models-list-wrap">
                <div className="card-models-list">
                  {group.map((p) => {
                    const isActive = p.id === activeProviderId;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`model-tag-pill ${isActive ? "active-model-pill" : ""}`}
                        onClick={() => onSetActiveProvider(p.id)}
                        title={
                          isZh
                            ? `设为当前活跃模型: ${p.modelId}`
                            : `Set active: ${p.modelId}`
                        }
                      >
                        <span>{p.modelId}</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    className="add-model-icon-btn"
                    onClick={() => onAddToProvider(primary)}
                    title={isZh ? "添加模型" : "Add Model"}
                  >
                    <svg
                      width="10"
                      height="10"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <line x1="12" y1="5" x2="12" y2="19" />
                      <line x1="5" y1="12" x2="19" y2="12" />
                    </svg>
                  </button>
                </div>
              </div>

              {/* Refresh Quota button */}
              <div className="card-reset-row">
                <button
                  type="button"
                  className="reset-zero-btn"
                  disabled={isLoading}
                  onClick={() => void fetchQuota(primary.id, true)}
                  title={isZh ? "重新探测账号配额" : "Refresh account quota"}
                >
                  <svg
                    width="11"
                    height="11"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <polyline points="23 4 23 10 17 10" />
                    <polyline points="1 20 1 14 7 14" />
                    <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                  </svg>
                  <span>{isZh ? "刷新额度" : "Refresh quota"}</span>
                </button>
              </div>

              {/* Login method only; account ids, login types and model ids
                  stay internal. */}
              <div className="oauth-login-info">
                <span className="mcp-chip">OAuth</span>
                <span>
                  {isZh
                    ? "此连接使用 ChatGPT OAuth，额度与模型由该账号提供。"
                    : "This connection uses ChatGPT OAuth; the account provides quotas and models."}
                </span>
              </div>

              {/* Error / Warning Notice Banner (deactivated workspace or a
                  token that expired / was invalidated) */}
              {oauthData?.statusCode === "deactivated_workspace" ? (
                <div className="card-alert-banner">
                  <div className="alert-content">
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <circle cx="12" cy="12" r="10" />
                      <line x1="12" y1="8" x2="12" y2="12" />
                      <line x1="12" y1="16" x2="12.01" y2="16" />
                    </svg>
                    <span>
                      {isZh
                        ? "此 ChatGPT 工作区已停用，请改用个人账号或联系管理员。"
                        : "This ChatGPT workspace is deactivated. Use a personal account or contact an admin."}
                    </span>
                  </div>
                </div>
              ) : (
                (oauthData?.status === 401 || !isAuthorized) && (
                  <div className="card-alert-banner">
                    <div className="alert-content">
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <circle cx="12" cy="12" r="10" />
                        <line x1="12" y1="8" x2="12" y2="12" />
                        <line x1="12" y1="16" x2="12.01" y2="16" />
                      </svg>
                      <span>
                        {isZh
                          ? "OAuth 授权已失效或过期，请重新登录"
                          : "OAuth token is invalidated or expired, please re-authenticate"}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="alert-action-btn"
                      onClick={async () => {
                        if (onLoginOAuth) {
                          await onLoginOAuth(credentialRef);
                        } else {
                          await window.tsunami.request("oauthLogin", {
                            credentialRef,
                            method: "browser",
                          });
                        }
                        await fetchQuota(primary.id, true);
                      }}
                    >
                      {isZh ? "重新登录" : "Re-login"}
                    </button>
                  </div>
                )
              )}

              {/* Weekly Quota Section */}
              <div className="card-weekly-section">
                <div className="weekly-head-row">
                  <strong className="weekly-title">
                    {isZh ? "本周额度" : "Weekly"}
                  </strong>
                  {/*
                    ChatGPT reports rate-limit windows only. Any figure it does
                    not send stays hidden rather than rendering as a zero that
                    reads like a real measurement.
                  */}
                  <div className="weekly-pill-metrics">
                    {oauthData?.weekly?.requests !== undefined && (
                      <span className="weekly-pill">
                        {oauthData.weekly.requests.toLocaleString("en-US")}{" "}
                        {isZh ? "次请求" : "req"}
                      </span>
                    )}
                    {oauthData?.weekly?.tokensFormatted !== undefined && (
                      <span className="weekly-pill">
                        {oauthData.weekly.tokensFormatted}
                      </span>
                    )}
                    {oauthData?.weekly?.estimatedAmountA !== undefined && (
                      <span className="weekly-pill">
                        A {oauthData.weekly.estimatedAmountA}
                      </span>
                    )}
                    {oauthData?.weekly?.estimatedAmountB !== undefined && (
                      <span className="weekly-pill">
                        {oauthData.weekly.estimatedAmountB}
                      </span>
                    )}
                    <span className="weekly-pill-pct">
                      {oauthData?.weekly?.percentage !== undefined
                        ? formatPercent(oauthData.weekly.percentage)
                        : isZh
                          ? "用量未知"
                          : "usage unknown"}
                    </span>
                  </div>
                </div>
                <div className="provider-quota-bar-track">
                  <div
                    className="provider-quota-bar-fill orange-bar"
                    style={{
                      width: `${Math.min(100, Math.max(0, oauthData?.weekly?.percentage ?? 0))}%`,
                      // An unknown percentage draws no bar at all.
                      opacity:
                        oauthData?.weekly?.percentage === undefined ? 0 : 1,
                    }}
                  />
                </div>
                <div className="weekly-reset-countdown">
                  {oauthData?.weekly?.resetCountdown ??
                    (isZh ? "计算重置周期中.." : "Calculating window...")}
                </div>
              </div>

              {/* Subscription Validity Box */}
              <div className="subscription-validity-box">
                <div className="validity-left">
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="calendar-icon"
                    aria-hidden="true"
                  >
                    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                    <line x1="16" y1="2" x2="16" y2="6" />
                    <line x1="8" y1="2" x2="8" y2="6" />
                    <line x1="3" y1="10" x2="21" y2="10" />
                  </svg>
                  <strong>
                    {isZh
                      ? `订阅有效期 ${oauthData?.subscription?.validDays ?? 0}天`
                      : `Subscription Valid: ${oauthData?.subscription?.validDays ?? 0}d`}
                  </strong>
                </div>
                <div className="validity-right">
                  <span>
                    {oauthData?.subscription?.expiryDate ??
                      (isZh ? "未获取到到期日" : "No expiry date")}
                  </span>
                </div>
              </div>

              {/* Card Footer */}
              <div className="card-footer-row">
                {primary.updatedAt ? (
                  <time
                    className="card-timestamp"
                    dateTime={primary.updatedAt}
                    title={formatDateTime(primary.updatedAt, language)}
                  >
                    {formatClock(primary.updatedAt)}
                  </time>
                ) : (
                  <span
                    className="card-timestamp"
                    title={isZh ? "未知" : "Unknown"}
                  >
                    —
                  </span>
                )}
                <div className="card-toolbar-btns">
                  {/* 1. Play (测试连接) */}
                  <button
                    type="button"
                    className={`tool-btn ${testingId === primary.id ? "spinning" : ""}`}
                    onClick={() => void testConnection(primary)}
                    title={isZh ? "测试连接" : "Run Test"}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <polygon points="5 3 19 12 5 21 5 3" />
                    </svg>
                  </button>
                  {/* 2. Refresh (刷新配额) */}
                  <button
                    type="button"
                    className={`tool-btn ${isLoading ? "spinning" : ""}`}
                    onClick={() => void fetchQuota(primary.id, true)}
                    title={isZh ? "刷新配额" : "Refresh"}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <polyline points="23 4 23 10 17 10" />
                      <polyline points="1 20 1 14 7 14" />
                      <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                    </svg>
                  </button>
                  {/* 3. Edit */}
                  <button
                    type="button"
                    className="tool-btn"
                    onClick={() => onEditProvider(primary)}
                    title={isZh ? "编辑供应商" : "Edit Provider"}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M12 20h9" />
                      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                    </svg>
                  </button>
                  {/* 4. Delete */}
                  <button
                    type="button"
                    className="tool-btn danger"
                    onClick={async () => {
                      const ok = await confirm({
                        title: isZh
                          ? `确定删除供应商「${primary.name}」吗？`
                          : `Delete provider "${primary.name}"?`,
                        description: isZh
                          ? `将移除该账号下的 ${group.length} 个模型配置。`
                          : `This removes ${group.length} model configuration(s) under this account.`,
                        danger: true,
                        confirmLabel: isZh ? "删除" : "Delete",
                        cancelLabel: isZh ? "取消" : "Cancel",
                      });
                      if (ok) {
                        for (const p of group) {
                          await onDeleteProvider(p.id);
                        }
                      }
                    }}
                    title={isZh ? "删除供应商" : "Delete"}
                    aria-label={isZh ? "删除供应商" : "Delete"}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <polyline points="3 6 5 6 21 6" />
                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                    </svg>
                  </button>
                </div>
              </div>
            </div>
          );
        })}
        {oauthGroups.length === 0 &&
          oauthStatuses[DEFAULT_CODEX_CREDENTIAL_REF]?.authorized && (
            <div className="provider-card-item oauth-card-item oauth-empty-card">
              <div className="card-head-row">
                <span className="card-title oauth-title">
                  {oauthStatuses[DEFAULT_CODEX_CREDENTIAL_REF]?.accountId ||
                    "ChatGPT OAuth"}
                </span>
                <span className="card-badge badge-current">
                  {isZh ? "已授权 · 未绑定供应商" : "ACTIVE · UNBOUND"}
                </span>
              </div>
              <div className="oauth-login-info">
                <span>
                  {isZh
                    ? "当前存在已授权的 ChatGPT 会话，点击下方按钮可快速将其保存为模型连接。"
                    : "An active ChatGPT session is authorized. Click below to add it as a model connection."}
                </span>
              </div>
              <div className="card-footer-row" style={{ marginTop: "12px" }}>
                <div />
                <div className="card-toolbar-btns">
                  <button
                    type="button"
                    className="settings-primary-action"
                    onClick={onProvider}
                  >
                    {isZh ? "添加为供应商" : "Add as Provider"}
                  </button>
                </div>
              </div>
            </div>
          )}
      </div>
    </div>
  );
}
