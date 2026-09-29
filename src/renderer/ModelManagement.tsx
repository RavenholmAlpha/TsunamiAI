import { useEffect, useMemo, useState } from "react";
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

function renderApiQuotaPanel(qInfo?: ProviderQuotaInfo, isZh = true) {
  const summary = qInfo?.usageSummary;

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
      summary.remaining != null ? `${Math.round(summary.remaining)}%` : "-";
    const planVal = summary.planName || "Token Plan";
    const resetTs = summary.details?.find(
      (d) => d.key === "expiresAt" || d.key === "nextResetTime",
    )?.value;
    const resetVal =
      resetTs && !Number.isNaN(Number(resetTs))
        ? new Date(Number(resetTs) * 1000).toLocaleDateString()
        : "-";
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
          : "-";
    const reqVal =
      summary.todayRequests != null ? String(summary.todayRequests) : "-";
    const tokVal =
      summary.todayTotalTokens != null
        ? summary.todayTotalTokens >= 1_000_000
          ? `${(summary.todayTotalTokens / 1_000_000).toFixed(1)}M`
          : summary.todayTotalTokens >= 1_000
            ? `${(summary.todayTotalTokens / 1_000).toFixed(1)}k`
            : String(summary.todayTotalTokens)
        : "-";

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
      <div className="provider-quota-bar-track">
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
  const [selectedCards, setSelectedCards] = useState<Record<string, boolean>>(
    {},
  );
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testNotice, setTestNotice] = useState<{
    id: string;
    ok: boolean;
    msg: string;
  } | null>(null);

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

  // Fetch all quotas on mount and on groups change
  useEffect(() => {
    for (const group of providerGroups) {
      const primary = group[0];
      if (primary) {
        void fetchQuota(primary.id, primary.protocol === "openai-codex");
      }
    }
  }, [providerGroups]);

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
          ? `${language === "zh-CN" ? "测试成功" : "Success"} (${res.latencyMs ?? 0}ms)`
          : res.message || (language === "zh-CN" ? "测试失败" : "Failed"),
      });
      setTimeout(() => setTestNotice(null), 4000);
    } catch (err) {
      setTestNotice({
        id: provider.id,
        ok: false,
        msg: err instanceof Error ? err.message : String(err),
      });
      setTimeout(() => setTestNotice(null), 4000);
    } finally {
      setTestingId(null);
    }
  };

  const toggleSelectCard = (id: string) => {
    setSelectedCards((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleRevealKey = (id: string) => {
    setRevealedKeys((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const isZh = language === "zh-CN";

  return (
    <div className="model-management-view">
      {/* ── Header ── */}
      <div className="model-mgmt-header">
        <div>
          <h2>{isZh ? "模型管理" : "Model Management"}</h2>
          <p>
            {isZh
              ? `已配置 ${snapshot?.providers.length || 0} 个模型连接 · 支持 API 上游额度智能探测与 OAuth 实时配额监控`
              : `${snapshot?.providers.length || 0} connections configured · Intelligent quota probing for API & OAuth`}
          </p>
        </div>
        <div className="model-mgmt-header-actions">
          <button
            type="button"
            className="secondary-button refresh-all-btn"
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
            className="primary-button add-provider-btn"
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

      {/* ── Cards Grid ── */}
      <div className="provider-cards-grid">
        {/* 1. API Provider Cards */}
        {apiGroups.map((group) => {
          const primary = group[0]!;
          const qInfo = quotas[primary.id];
          const isLoading = loadingQuotas[primary.id];
          const isSelected = Boolean(selectedCards[primary.id]);
          const isCurrent = group.some((p) => p.id === activeProviderId);
          const isRevealed = Boolean(revealedKeys[primary.id]);
          const notice = testNotice?.id === primary.id ? testNotice : null;

          const dateStr = primary.updatedAt
            ? primary.updatedAt.slice(0, 16).replace("T", " ")
            : "2026/08/13 14:53";

          return (
            <div
              key={primary.id}
              className={`provider-card-item ${isCurrent ? "current-card" : ""} ${isSelected ? "selected-card" : ""}`}
            >
              {/* Top Row: Checkbox, Name, Badges */}
              <div className="card-head-row">
                <label className="card-checkbox-label">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => toggleSelectCard(primary.id)}
                  />
                  <span className="card-title">{primary.name}</span>
                </label>
                <div className="card-badges">
                  {isCurrent && (
                    <span className="card-badge badge-current">
                      {isZh ? "当前" : "Active"}
                    </span>
                  )}
                  <span className="card-badge badge-api">API</span>
                </div>
              </div>

              {/* Sub-row: Add to API service link */}
              <div className="card-links-row">
                <button
                  type="button"
                  className="card-link-btn"
                  onClick={() => onAddToProvider(primary)}
                >
                  <svg
                    width="12"
                    height="12"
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
                  <span>{isZh ? "添加至 API 服务" : "Add to API Service"}</span>
                </button>
              </div>

              {/* Key Information Table */}
              <div className="card-info-table">
                <div className="card-info-row">
                  <span className="info-label">API Key:</span>
                  <span className="info-value key-val">
                    {isRevealed
                      ? qInfo?.apiKey || "sk-•••••••••••••"
                      : qInfo?.apiKeyMasked || "sk-•••••••••••••"}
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
                    {isZh ? "OAuth 绑定:" : "OAuth Bind:"}
                  </span>
                  <span className="info-value">
                    {isZh ? "未绑定" : "Unbound"}
                  </span>
                  <button
                    type="button"
                    className="card-pill-action-btn"
                    onClick={() => onEditProvider(primary)}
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
                    <span>{isZh ? "绑定" : "Bind"}</span>
                  </button>
                </div>

                <div className="card-info-row">
                  <span className="info-label">
                    {isZh ? "供应商:" : "Provider:"}
                  </span>
                  <span className="info-value">
                    <strong>{primary.name}</strong>
                  </span>
                  <button
                    type="button"
                    className="card-pill-action-btn"
                    onClick={() => onEditProvider(primary)}
                  >
                    <span>{isZh ? "切换" : "Switch"}</span>
                  </button>
                </div>

                <div className="card-info-row">
                  <span className="info-label">
                    {isZh ? "基础地址:" : "Base URL:"}
                  </span>
                  <span className="info-value url-val" title={primary.baseUrl}>
                    {primary.baseUrl}
                  </span>
                </div>
              </div>

              {/* Quota Progress / Grid Section Aligned with cockpit-tools */}
              {renderApiQuotaPanel(qInfo, isZh)}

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
                            ? `切换到 ${m.modelId}`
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
                <time className="card-timestamp">{dateStr}</time>
                <div className="card-toolbar-btns">
                  {/* 1. Terminal / prompt test */}
                  <button
                    type="button"
                    className="tool-btn"
                    onClick={() => onSetActiveProvider(primary.id)}
                    title={isZh ? "设为当前活动模型" : "Set Active"}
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
                      <polyline points="4 17 10 11 4 5" />
                      <line x1="12" y1="19" x2="20" y2="19" />
                    </svg>
                  </button>

                  {/* 2. Tag */}
                  <button
                    type="button"
                    className="tool-btn"
                    onClick={() => onEditProvider(primary)}
                    title={isZh ? "标签 / 分类" : "Tags"}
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
                      <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
                      <line x1="7" y1="7" x2="7.01" y2="7" />
                    </svg>
                  </button>

                  {/* 3. Edit Pencil */}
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

                  {/* 4. Play / Test */}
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

                  {/* 5. Refresh Quota */}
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

                  {/* 6. Upload / Export */}
                  <button
                    type="button"
                    className="tool-btn"
                    onClick={() => onAddToProvider(primary)}
                    title={isZh ? "导出 / 复制" : "Share"}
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
                      <polyline points="16 16 12 12 8 16" />
                      <line x1="12" y1="12" x2="12" y2="21" />
                      <path d="M20.39 18.39A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.3" />
                      <polyline points="16 16 12 12 8 16" />
                    </svg>
                  </button>

                  {/* 7. Delete Trash */}
                  <button
                    type="button"
                    className="tool-btn danger"
                    onClick={() => {
                      if (
                        confirm(
                          isZh
                            ? `确定删除供应商 ${primary.name} 吗？`
                            : `Delete ${primary.name}?`,
                        )
                      ) {
                        for (const p of group) {
                          void onDeleteProvider(p.id);
                        }
                      }
                    }}
                    title={isZh ? "删除供应商" : "Delete Provider"}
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
        {oauthGroups.map((group) => {
          const primary = group[0]!;
          const qInfo = quotas[primary.id];
          const isLoading = loadingQuotas[primary.id];
          const isSelected = Boolean(selectedCards[primary.id]);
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

              {/* Top Row: Checkbox, Email, Badges */}
              <div className="card-head-row">
                <label className="card-checkbox-label">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => toggleSelectCard(primary.id)}
                  />
                  <span className="card-title oauth-title">
                    {oauthData?.email ||
                      primary.name ||
                      oauthStatuses[
                        primary.credentialRef ?? DEFAULT_CODEX_CREDENTIAL_REF
                      ]?.accountId ||
                      "ChatGPT OAuth"}
                  </span>
                </label>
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

              {/* Sub-row: Team Name, Remove API service, Add note */}
              <div className="card-links-row oauth-sub-row">
                <span className="team-name-text">
                  Team Name: {oauthData?.teamName || primary.name || "Personal"}
                </span>
                <button
                  type="button"
                  className="card-link-btn"
                  onClick={async () => {
                    if (
                      confirm(
                        isZh
                          ? `确定解绑/移除该 OAuth 服务 (${primary.name}) 吗？`
                          : `Remove OAuth service ${primary.name}?`,
                      )
                    ) {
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
                  <span>{isZh ? "移除 API 服务" : "Remove API Service"}</span>
                </button>
                <button
                  type="button"
                  className="card-link-btn"
                  onClick={() => onEditProvider(primary)}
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
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="16" y1="13" x2="8" y2="13" />
                    <line x1="16" y1="17" x2="8" y2="17" />
                    <polyline points="10 9 9 9 8 9" />
                  </svg>
                  <span>{isZh ? "加备注" : "Add Note"}</span>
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

              {/* Reset 0 button */}
              <div className="card-reset-row">
                <button
                  type="button"
                  className="reset-zero-btn"
                  onClick={() => void fetchQuota(primary.id, true)}
                  title={isZh ? "重新探测并重置统计" : "Reset statistics"}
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
                  <span>{isZh ? "重置 0" : "Reset 0"}</span>
                </button>
              </div>

              {/* Login type & User ID */}
              <div className="oauth-login-info">
                <span>
                  {isZh
                    ? `使用 ${oauthData?.loginType || "OAuth"} 登录 | 供应商: ${primary.name} | 连接: ${primary.modelId}`
                    : `Logged in via ${oauthData?.loginType || "OAuth"} | Provider: ${primary.name} | Model: ${primary.modelId}`}
                </span>
              </div>

              {/* Error / Warning Notice Banner (e.g. deactivated_workspace or token expired/invalidated) */}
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
                    <span>deactivated_workspace</span>
                  </div>
                  <button type="button" className="alert-action-btn">
                    {isZh ? "查看详情" : "Details"}
                  </button>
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
                  <strong className="weekly-title">Weekly</strong>
                  {/*
                    ChatGPT reports rate-limit windows only. Any figure it does
                    not send stays hidden rather than rendering as a zero that
                    reads like a real measurement.
                  */}
                  <div className="weekly-pill-metrics">
                    {oauthData?.weekly?.requests !== undefined && (
                      <span className="weekly-pill">
                        {oauthData.weekly.requests} req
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
                        ? `${oauthData.weekly.percentage}%`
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
                    (isZh ? "计算重置周期中..." : "Calculating window...")}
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
                <time className="card-timestamp">
                  {primary.updatedAt
                    ? primary.updatedAt.slice(0, 16).replace("T", " ")
                    : "2026/09/25 19:40"}
                </time>
                <div className="card-toolbar-btns">
                  {/* 1. Terminal */}
                  <button
                    type="button"
                    className="tool-btn"
                    title={isZh ? "控制台" : "Console"}
                    aria-label={isZh ? "控制台" : "Console"}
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
                      <polyline points="4 17 10 11 4 5" />
                      <line x1="12" y1="19" x2="20" y2="19" />
                    </svg>
                  </button>
                  {/* 2. Tag */}
                  <button type="button" className="tool-btn" title="Tag">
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
                      <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
                      <line x1="7" y1="7" x2="7.01" y2="7" />
                    </svg>
                  </button>
                  {/* 3. Doc note */}
                  <button
                    type="button"
                    className="tool-btn"
                    onClick={() => onEditProvider(primary)}
                    title={isZh ? "编辑备注" : "Note"}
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
                      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                      <polyline points="14 2 14 8 20 8" />
                      <line x1="16" y1="13" x2="8" y2="13" />
                      <line x1="16" y1="17" x2="8" y2="17" />
                    </svg>
                  </button>
                  {/* 4. Play (测试连接) */}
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
                  {/* 5. Refresh (刷新配额) */}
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
                  {/* 6. Edit */}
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
                  {/* 7. Delete */}
                  <button
                    type="button"
                    className="tool-btn danger"
                    onClick={async () => {
                      if (
                        confirm(
                          isZh
                            ? `确定删除供应商 ${primary.name} 吗？`
                            : `Delete ${primary.name}?`,
                        )
                      ) {
                        for (const p of group) {
                          await onDeleteProvider(p.id);
                        }
                      }
                    }}
                    title={isZh ? "删除供应商" : "Delete"}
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
                    className="primary-button"
                    style={{ fontSize: "12px", padding: "4px 12px" }}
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
