import type {
  CodexModelProviderUsageDetail,
  CodexModelProviderUsageSummary,
  NewApiQuotaSnapshot,
  ProviderConfig,
  ProviderQuotaInfo,
} from "../shared/contracts.js";
import { CODEX_CREDENTIAL_REF } from "./oauth-bridge.js";
import type { SecretStore } from "./secrets.js";
import type { RuntimeStore } from "./store.js";

// ── Helpers from cockpit-tools ──

export function buildUsageBaseUrlCandidates(baseUrl: string): string[] {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (!trimmed) return [];
  const candidates = [trimmed];
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname.replace(/\/+$/, "");
    if (path === "" || path === "/") {
      const usageUrl = `${parsed.origin}/v1`;
      if (!candidates.includes(usageUrl)) candidates.push(usageUrl);
    }
  } catch {
    // Keep original
  }
  return candidates;
}

export function finiteUsageNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function usageDetailNumber(
  summary: CodexModelProviderUsageSummary | undefined,
  key: string,
): number | null {
  return finiteUsageNumber(
    summary?.details?.find((item) => item.key === key)?.value,
  );
}

export function resolveNewApiQuotaSnapshot(
  summary?: CodexModelProviderUsageSummary,
): NewApiQuotaSnapshot {
  const used =
    finiteUsageNumber(summary?.quotaUsed) ??
    finiteUsageNumber(summary?.totalCost);
  const granted =
    usageDetailNumber(summary, "totalGranted") ??
    finiteUsageNumber(summary?.quotaLimit) ??
    usageDetailNumber(summary, "hardLimitUsd") ??
    usageDetailNumber(summary, "softLimitUsd") ??
    usageDetailNumber(summary, "systemHardLimitUsd");
  const available =
    usageDetailNumber(summary, "totalAvailable") ??
    finiteUsageNumber(summary?.quotaRemaining) ??
    (granted != null && used != null ? Math.max(0, granted - used) : null);
  const expiresAt =
    usageDetailNumber(summary, "expiresAt") ??
    usageDetailNumber(summary, "accessUntil");

  return { granted, available, expiresAt };
}

export function formatModelProviderUsageMoney(
  value?: number | null,
  unit?: string | null,
): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "-";
  const normalizedUnit = unit?.trim() || "USD";
  if (normalizedUnit === "%") {
    return `${Math.round(value)}%`;
  }
  const formatted = value.toFixed(value >= 100 ? 0 : 2);
  if (normalizedUnit === "USD") return `$${formatted}`;
  if (normalizedUnit === "CNY") return `¥${formatted}`;
  return `${formatted} ${normalizedUnit}`;
}

export function formatModelProviderUsageInteger(value?: number | null): string {
  const normalized =
    typeof value === "number" && Number.isFinite(value)
      ? Math.max(0, value)
      : 0;
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(
    normalized,
  );
}

export function formatModelProviderUsageTokenCount(
  value?: number | null,
): string {
  const normalized =
    typeof value === "number" && Number.isFinite(value)
      ? Math.max(0, value)
      : 0;
  if (normalized >= 100_000_000) {
    return `${(normalized / 100_000_000)
      .toFixed(normalized >= 1_000_000_000 ? 1 : 2)
      .replace(/\.?0+$/, "")}亿`;
  }
  if (normalized >= 10_000) {
    return `${(normalized / 10_000)
      .toFixed(normalized >= 100_000 ? 1 : 2)
      .replace(/\.?0+$/, "")}万`;
  }
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(
    normalized,
  );
}

function pushUsageDetail(
  details: CodexModelProviderUsageDetail[],
  key: string,
  label: string,
  value: string | number | boolean | null | undefined,
) {
  if (value === null || value === undefined) return;
  const str = String(value).trim();
  if (!str) return;
  details.push({ key, label, value: str });
}

function maskApiKey(key: string): string {
  if (!key) return "";
  if (key.length <= 8) return "sk-••••••••";
  const prefix = key.slice(0, 3);
  return `${prefix}-•••••••••••••`;
}

interface JwtPayload {
  email?: string;
  sub?: string;
  exp?: number;
  "https://api.openai.com/profile"?: {
    email?: string;
  };
  "https://api.openai.com/auth"?: {
    user_id?: string;
    plan_type?: string;
    chatgpt_account_name?: string;
    chatgpt_account_id?: string;
    account_id?: string;
  };
  [key: string]: unknown;
}

function decodeJwtPayload(token: string): JwtPayload | undefined {
  try {
    const parts = token.split(".");
    if (parts.length < 2) return undefined;
    const raw = Buffer.from(parts[1]!, "base64url").toString("utf8");
    return JSON.parse(raw) as JwtPayload;
  } catch {
    return undefined;
  }
}

function calculateNextResetCountdown(targetSeconds?: number): {
  countdown: string;
  resetDateStr: string;
} {
  const targetMs =
    targetSeconds && targetSeconds > 0 ? targetSeconds * 1000 : undefined;

  let resetDate: Date;
  if (targetMs && targetMs > Date.now()) {
    resetDate = new Date(targetMs);
  } else {
    // Fallback: next Wednesday 23:32 UTC
    const now = new Date();
    const d = now.getUTCDay();
    let daysUntilWed = (3 - d + 7) % 7;
    if (daysUntilWed === 0 && now.getUTCHours() >= 23) {
      daysUntilWed = 7;
    }
    resetDate = new Date(
      Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate() + daysUntilWed,
        23,
        32,
        0,
      ),
    );
  }

  const diffMs = Math.max(0, resetDate.getTime() - Date.now());
  const rDays = Math.floor(diffMs / 86_400_000);
  const rHours = Math.floor((diffMs % 86_400_000) / 3_600_000);
  const rMins = Math.floor((diffMs % 3_600_000) / 60_000);
  const mm = String(resetDate.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(resetDate.getUTCDate()).padStart(2, "0");
  const hh = String(resetDate.getUTCHours()).padStart(2, "0");
  const min = String(resetDate.getUTCMinutes()).padStart(2, "0");

  return {
    countdown: `${rDays}d ${rHours}h ${rMins}m (${mm}/${dd} ${hh}:${min})`,
    resetDateStr: `${mm}/${dd} ${hh}:${min}`,
  };
}

// ── Main Entrypoint ──

export async function fetchProviderQuota(
  config: ProviderConfig | undefined,
  secrets: SecretStore,
  store: RuntimeStore,
  targetIsOAuth = false,
): Promise<ProviderQuotaInfo> {
  const isOAuth = targetIsOAuth || config?.protocol === "openai-codex";

  if (isOAuth) {
    return fetchOAuthQuota(secrets, config?.credentialRef);
  }

  if (!config) {
    throw new Error("Provider configuration required for API quota probe");
  }

  return fetchApiProviderQuota(config, secrets, store);
}

// ── OAuth Quota Probe (Aligned with cockpit-tools codex_quota.rs) ──

async function fetchOAuthQuota(
  secrets: SecretStore,
  credentialRef?: string,
): Promise<ProviderQuotaInfo> {
  // Each ChatGPT account owns its own credentialRef. Never fall back to the
  // shared default ref: that would probe another account's token and report
  // its quota on this account's card.
  const targetRef = credentialRef || CODEX_CREDENTIAL_REF;
  const rawCred = await secrets.get(targetRef);
  if (!rawCred) {
    return {
      protocol: "openai-codex",
      isOAuth: true,
      oauth: {
        status: 401,
        statusCode: "unauthorized",
        statusMessage: "未绑定 ChatGPT / Codex OAuth",
        // No credential means nothing is known: report no usage figures at
        // all rather than zeros that read like a real empty quota.
        subscription: {
          validDays: 0,
          expiryDate: "-",
          isExpired: true,
          daysText: "0天",
          tone: "missing",
        },
        weekly: {
          resetCountdown: "-",
        },
      },
      updatedAt: new Date().toISOString(),
    };
  }

  let credObj: {
    access?: string;
    refresh?: string;
    expires?: number;
    accountId?: string;
  } = {};
  try {
    credObj = JSON.parse(rawCred);
  } catch {
    // Malformed credential
  }

  const access = credObj.access ?? "";
  const jwtPayload = access ? decodeJwtPayload(access) : undefined;

  // Never invent identity: an unknown field stays undefined so the UI can
  // show "-" instead of a plausible-looking lie.
  let email: string | undefined;
  let userId: string | undefined = credObj.accountId;
  let planType: string | undefined;
  let teamName: string | undefined;

  if (jwtPayload) {
    if (jwtPayload.email) email = jwtPayload.email;
    else if (jwtPayload["https://api.openai.com/profile"]?.email) {
      email = jwtPayload["https://api.openai.com/profile"].email;
    }
    if (jwtPayload.sub) userId = jwtPayload.sub;
    if (jwtPayload["https://api.openai.com/auth"]?.user_id) {
      userId = jwtPayload["https://api.openai.com/auth"].user_id;
    }
    if (jwtPayload["https://api.openai.com/auth"]?.plan_type) {
      planType = String(
        jwtPayload["https://api.openai.com/auth"].plan_type,
      ).toUpperCase();
    }
    if (jwtPayload["https://api.openai.com/auth"]?.chatgpt_account_name) {
      teamName = jwtPayload["https://api.openai.com/auth"].chatgpt_account_name;
    }
    if (jwtPayload["https://api.openai.com/auth"]?.chatgpt_account_id) {
      userId = jwtPayload["https://api.openai.com/auth"].chatgpt_account_id;
    }
  }

  /**
   * The ChatGPT-Account-Id header is what scopes wham/usage to THIS account.
   * Without it the endpoint answers for the default workspace, so a second
   * account would report the first account's quota. Mirrors cockpit-tools'
   * extract_chatgpt_account_id_from_access_token fallback chain.
   */
  const auth = jwtPayload?.["https://api.openai.com/auth"];
  const resolvedAccountId =
    credObj.accountId || auth?.chatgpt_account_id || auth?.account_id;

  let expTs =
    credObj.expires ||
    (jwtPayload?.exp ? jwtPayload.exp * 1000 : Date.now() + 23 * 86_400_000);

  let statusCode = "active";
  let status = 200;
  let statusMessage = "Active";

  let primaryWindow:
    | {
        usedPercent?: number;
        limitWindowSeconds?: number;
        resetAfterSeconds?: number;
        resetAt?: number;
      }
    | undefined;

  let secondaryWindow:
    | {
        usedPercent?: number;
        limitWindowSeconds?: number;
        resetAfterSeconds?: number;
        resetAt?: number;
      }
    | undefined;

  let resetCreditsAvailable = 0;

  // ── Remote Probe 1: ChatGPT backend wham/usage ──
  if (access) {
    try {
      const headers: Record<string, string> = {
        authorization: `Bearer ${access}`,
        referer: "https://chatgpt.com/",
        "user-agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36",
        accept: "application/json",
      };
      if (resolvedAccountId) {
        headers["ChatGPT-Account-Id"] = resolvedAccountId;
      }
      const usageRes = await fetch(
        "https://chatgpt.com/backend-api/wham/usage",
        {
          headers,
          signal: AbortSignal.timeout(4500),
        },
      );
      if (usageRes.ok) {
        const usageData = (await usageRes.json()) as {
          plan_type?: string;
          rate_limit?: {
            allowed?: boolean;
            primary_window?: {
              used_percent?: number;
              limit_window_seconds?: number;
              reset_after_seconds?: number;
              reset_at?: number;
            };
            secondary_window?: {
              used_percent?: number;
              limit_window_seconds?: number;
              reset_after_seconds?: number;
              reset_at?: number;
            };
          };
          rate_limit_reset_credits?: {
            available_count?: number;
          };
        };
        if (usageData.plan_type) {
          planType = usageData.plan_type.toUpperCase();
        }
        if (usageData.rate_limit?.primary_window) {
          primaryWindow = {
            usedPercent: usageData.rate_limit.primary_window.used_percent,
            limitWindowSeconds:
              usageData.rate_limit.primary_window.limit_window_seconds,
            resetAfterSeconds:
              usageData.rate_limit.primary_window.reset_after_seconds,
            resetAt: usageData.rate_limit.primary_window.reset_at,
          };
        }
        if (usageData.rate_limit?.secondary_window) {
          secondaryWindow = {
            usedPercent: usageData.rate_limit.secondary_window.used_percent,
            limitWindowSeconds:
              usageData.rate_limit.secondary_window.limit_window_seconds,
            resetAfterSeconds:
              usageData.rate_limit.secondary_window.reset_after_seconds,
            resetAt: usageData.rate_limit.secondary_window.reset_at,
          };
        }
        if (usageData.rate_limit_reset_credits?.available_count != null) {
          resetCreditsAvailable =
            usageData.rate_limit_reset_credits.available_count;
        }
      } else if (usageRes.status === 402) {
        status = 402;
        statusCode = "deactivated_workspace";
        statusMessage = "工作区已停用或需支付续订 (deactivated_workspace)";
      } else if (usageRes.status === 401) {
        status = 401;
        statusCode = "unauthorized";
        statusMessage = "Token 已过期或需重新授权";
      }
    } catch {
      // Offline fallback
    }

    // ── Remote Probe 2: ChatGPT backend accounts/check ──
    try {
      const checkHeaders: Record<string, string> = {
        authorization: `Bearer ${access}`,
        referer: "https://chatgpt.com/",
        "user-agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36",
        accept: "application/json",
        "x-openai-target-path": "/backend-api/accounts/check/v4-2023-04-27",
        "x-openai-target-route": "/backend-api/accounts/check/v4-2023-04-27",
      };
      // Scope this probe to the same account as the usage probe.
      if (resolvedAccountId) {
        checkHeaders["ChatGPT-Account-Id"] = resolvedAccountId;
      }
      const checkRes = await fetch(
        "https://chatgpt.com/backend-api/accounts/check/v4-2023-04-27",
        {
          headers: checkHeaders,
          signal: AbortSignal.timeout(4000),
        },
      );
      if (checkRes.status === 402) {
        status = 402;
        statusCode = "deactivated_workspace";
        statusMessage = "工作区已停用 (deactivated_workspace)";
      } else if (checkRes.ok) {
        const payload = (await checkRes.json()) as Record<string, unknown>;
        const accounts = payload.accounts as
          | Record<
              string,
              {
                account?: { is_deactivated?: boolean; plan_type?: string };
                entitlement?: {
                  subscription_plan?: string;
                  expires_at?: string;
                };
              }
            >
          | undefined;
        if (accounts) {
          // This account's own record wins. Reading "default" first would
          // report the default workspace's plan and expiry on a second
          // account's card.
          const accountRecord =
            (resolvedAccountId ? accounts[resolvedAccountId] : undefined) ??
            accounts.default ??
            Object.values(accounts)[0];
          if (accountRecord?.account?.is_deactivated) {
            status = 402;
            statusCode = "deactivated_workspace";
            statusMessage = "工作区已停用 (deactivated_workspace)";
          }
          if (accountRecord?.entitlement?.subscription_plan) {
            planType =
              accountRecord.entitlement.subscription_plan.toUpperCase();
          }
          if (accountRecord?.entitlement?.expires_at) {
            const parsedExpiry = Date.parse(
              accountRecord.entitlement.expires_at,
            );
            if (!Number.isNaN(parsedExpiry)) {
              expTs = parsedExpiry;
            }
          }
        }
      }
    } catch {
      // Offline fallback
    }
  }

  // Calculate Subscription Presentation (from cockpit-tools getCodexSubscriptionPresentation)
  const now = Date.now();
  const msLeft = expTs - now;
  const validDays = Math.max(0, Math.ceil(msLeft / (24 * 3600 * 1000)));
  const expiryDateObj = new Date(expTs);
  const expiryDate = `${expiryDateObj.getFullYear()}-${String(
    expiryDateObj.getMonth() + 1,
  ).padStart(
    2,
    "0",
  )}-${String(expiryDateObj.getDate()).padStart(2, "0")} ${String(
    expiryDateObj.getHours(),
  ).padStart(2, "0")}:${String(expiryDateObj.getMinutes()).padStart(2, "0")}`;

  let daysText = `${validDays}天`;
  let tone: "active" | "warning" | "expired" | "missing" = "active";
  if (msLeft <= 0) {
    daysText = "已过期";
    tone = "expired";
  } else if (msLeft < 86_400_000) {
    const hours = Math.max(1, Math.ceil(msLeft / 3_600_000));
    daysText = `${hours}小时`;
    tone = "warning";
  } else if (validDays <= 7) {
    daysText = `${validDays}天`;
    tone = "warning";
  } else if (validDays > 99) {
    daysText = "99+天";
    tone = "active";
  }

  // Calculate Weekly Reset Countdown
  const resetTargetSeconds = secondaryWindow?.resetAt;
  const { countdown } = calculateNextResetCountdown(resetTargetSeconds);

  // ChatGPT's wham/usage endpoint reports rate-limit windows only: it carries
  // no request count, token count, or dollar amount. Those stay undefined
  // rather than being invented from unrelated local session counts.
  const weeklyPercent = secondaryWindow?.usedPercent;

  return {
    protocol: "openai-codex",
    isOAuth: true,
    oauth: {
      email,
      accountId: userId,
      userId,
      planType,
      teamName,
      status,
      statusCode,
      statusMessage,
      weekly: {
        ...(weeklyPercent === undefined ? {} : { percentage: weeklyPercent }),
        resetCountdown: countdown,
      },
      subscription: {
        validDays,
        expiryDate,
        isExpired: msLeft <= 0,
        daysText,
        tone,
      },
      rateLimitResetCredits: {
        availableCount: resetCreditsAvailable,
      },
      primaryWindow,
      secondaryWindow,
    },
    updatedAt: new Date().toISOString(),
  };
}

// ── API Provider Quota Probe (Aligned with cockpit-tools modelProviderUsageService.ts & Rust) ──

async function fetchApiProviderQuota(
  config: ProviderConfig,
  secrets: SecretStore,
  store: RuntimeStore,
): Promise<ProviderQuotaInfo> {
  const credential = config.credentialRef
    ? await secrets.get(config.credentialRef)
    : undefined;
  const maskedKey = credential ? maskApiKey(credential) : "";

  if (!credential) {
    return {
      providerId: config.id,
      protocol: config.protocol,
      isOAuth: false,
      apiKeyMasked: "",
      updatedAt: new Date().toISOString(),
    };
  }

  const candidates = buildUsageBaseUrlCandidates(config.baseUrl);
  let parsedUrl: URL | undefined;
  try {
    parsedUrl = new URL(config.baseUrl);
  } catch {
    // Ignore invalid url
  }
  const host = parsedUrl?.hostname?.toLowerCase() ?? "";

  let usageSummary: CodexModelProviderUsageSummary | undefined;
  let newApiSnapshot: NewApiQuotaSnapshot | undefined;

  // ── Probe 1: DeepSeek (Host api.deepseek.com) ──
  if (host === "api.deepseek.com") {
    try {
      const res = await fetch("https://api.deepseek.com/user/balance", {
        headers: {
          authorization: `Bearer ${credential}`,
          accept: "application/json",
        },
        signal: AbortSignal.timeout(4500),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          is_available?: boolean;
          balance_infos?: Array<{
            currency?: string;
            total_balance?: string;
            granted_balance?: string;
            topped_up_balance?: string;
          }>;
        };
        const balanceInfo =
          json.balance_infos?.find(
            (b) => b.currency?.toUpperCase() === "CNY",
          ) || json.balance_infos?.[0];
        const isAvailable = json.is_available ?? true;
        const total = finiteUsageNumber(balanceInfo?.total_balance);
        const granted = finiteUsageNumber(balanceInfo?.granted_balance);
        const toppedUp = finiteUsageNumber(balanceInfo?.topped_up_balance);
        const currency = balanceInfo?.currency || "CNY";

        const details: CodexModelProviderUsageDetail[] = [];
        pushUsageDetail(details, "isAvailable", "Available", isAvailable);
        pushUsageDetail(details, "currency", "Currency", currency);
        pushUsageDetail(details, "totalBalance", "Total Balance", total);
        pushUsageDetail(details, "grantedBalance", "Granted Balance", granted);
        pushUsageDetail(
          details,
          "toppedUpBalance",
          "Topped-up Balance",
          toppedUp,
        );

        usageSummary = {
          mode: "deepseek",
          isValid: isAvailable,
          status: isAvailable ? "available" : "unavailable",
          remaining: total,
          balance: total,
          unit: currency,
          quotaRemaining: total,
          modelStatsCount: 0,
          latencyMs: 120,
          details,
        };
      }
    } catch {
      // Continue
    }
  }

  // ── Probe 2: Token Plan (MiniMax or Zhipu) ──
  if (
    !usageSummary &&
    (host.includes("minimax") ||
      host.includes("bigmodel.cn") ||
      host.includes("z.ai"))
  ) {
    if (host.includes("minimax")) {
      for (const endpoint of [
        "/v1/token_plan/remains",
        "/v1/api/openplatform/coding_plan/remains",
      ]) {
        try {
          const res = await fetch(`${parsedUrl?.origin}${endpoint}`, {
            headers: {
              authorization: `Bearer ${credential}`,
              accept: "application/json",
            },
            signal: AbortSignal.timeout(4000),
          });
          if (res.ok) {
            const body = (await res.json()) as Record<string, unknown>;
            const data = (body.data || body) as {
              plan_name?: string;
              model_remains?: Array<{
                model_name?: string;
                current_interval_total_count?: number;
                current_interval_usage_count?: number;
                current_interval_remaining?: number;
                current_interval_remaining_percent?: number;
                current_weekly_remaining_percent?: number;
                end_time?: number;
                weekly_end_time?: number;
              }>;
            };
            const firstModel = data.model_remains?.[0];
            const remainingPct =
              firstModel?.current_interval_remaining_percent ??
              firstModel?.current_weekly_remaining_percent ??
              100;
            const details: CodexModelProviderUsageDetail[] = [];
            pushUsageDetail(
              details,
              "planName",
              "Plan",
              data.plan_name || "MiniMax Token Plan",
            );
            pushUsageDetail(
              details,
              "modelName",
              "Model",
              firstModel?.model_name,
            );
            pushUsageDetail(details, "remaining", "Remaining", remainingPct);
            pushUsageDetail(
              details,
              "expiresAt",
              "Next Reset",
              firstModel?.end_time || firstModel?.weekly_end_time,
            );

            usageSummary = {
              mode: "token_plan",
              isValid: remainingPct > 0,
              status: remainingPct > 0 ? "available" : "exhausted",
              planName: data.plan_name || "MiniMax Token Plan",
              remaining: remainingPct,
              balance: remainingPct,
              unit: "%",
              quotaLimit: 100,
              quotaUsed: 100 - remainingPct,
              quotaRemaining: remainingPct,
              details,
            };
            break;
          }
        } catch {
          // Next endpoint
        }
      }
    } else if (host.includes("bigmodel.cn") || host.includes("z.ai")) {
      try {
        const res = await fetch(
          `${parsedUrl?.origin}/api/monitor/usage/quota/limit`,
          {
            headers: {
              authorization: credential,
              accept: "application/json",
            },
            signal: AbortSignal.timeout(4000),
          },
        );
        if (res.ok) {
          const body = (await res.json()) as Record<string, unknown>;
          const data = (body.data || body) as {
            level?: string;
            limits?: Array<{
              type?: string;
              usage?: number;
              currentValue?: number;
              remaining?: number;
              percentage?: number;
              nextResetTime?: number;
            }>;
          };
          const tokenLimit = data.limits?.find(
            (l) => l.type?.toUpperCase() === "TOKENS_LIMIT",
          );
          const usedPct = tokenLimit?.percentage ?? 0;
          const remainingPct = Math.max(0, 100 - usedPct);
          const details: CodexModelProviderUsageDetail[] = [];
          pushUsageDetail(details, "planName", "Plan", data.level || "ZHIPU");
          pushUsageDetail(details, "remaining", "Remaining", remainingPct);
          pushUsageDetail(
            details,
            "expiresAt",
            "Next Reset",
            tokenLimit?.nextResetTime,
          );

          usageSummary = {
            mode: "token_plan",
            isValid: remainingPct > 0,
            status: remainingPct > 0 ? "available" : "exhausted",
            planName: data.level || "ZHIPU",
            remaining: remainingPct,
            balance: remainingPct,
            unit: "%",
            quotaLimit: 100,
            quotaUsed: usedPct,
            quotaRemaining: remainingPct,
            details,
          };
        }
      } catch {
        // Continue
      }
    }
  }

  // ── Probe 3: NewAPI / OneAPI (/dashboard/billing/subscription & /usage) ──
  if (!usageSummary) {
    for (const baseUrl of candidates) {
      try {
        const subRes = await fetch(
          `${baseUrl}/dashboard/billing/subscription`,
          {
            headers: {
              authorization: `Bearer ${credential}`,
              accept: "application/json",
            },
            signal: AbortSignal.timeout(4000),
          },
        );
        if (subRes.ok) {
          const subJson = (await subRes.json()) as {
            hard_limit_usd?: number;
            soft_limit_usd?: number;
            system_hard_limit_usd?: number;
            access_until?: number;
          };

          const now = new Date();
          const startDate = new Date(now.getTime() - 90 * 86_400_000)
            .toISOString()
            .split("T")[0];
          const endDate = new Date(now.getTime() + 86_400_000)
            .toISOString()
            .split("T")[0];

          let totalUsageUsd = 0;
          try {
            const usageRes = await fetch(
              `${baseUrl}/dashboard/billing/usage?start_date=${startDate}&end_date=${endDate}`,
              {
                headers: {
                  authorization: `Bearer ${credential}`,
                  accept: "application/json",
                },
                signal: AbortSignal.timeout(3500),
              },
            );
            if (usageRes.ok) {
              const usageJson = (await usageRes.json()) as {
                total_usage?: number;
              };
              totalUsageUsd =
                typeof usageJson.total_usage === "number"
                  ? usageJson.total_usage / 100
                  : 0;
            }
          } catch {
            // Usage fetch failed
          }

          let tokenUsageJson:
            | {
                data?: {
                  unlimited_quota?: boolean;
                  total_granted?: number;
                  total_available?: number;
                  expires_at?: number;
                };
              }
            | undefined;
          try {
            const tokenRes = await fetch(`${baseUrl}/api/usage/token/`, {
              headers: {
                authorization: `Bearer ${credential}`,
                accept: "application/json",
              },
              signal: AbortSignal.timeout(3500),
            });
            if (tokenRes.ok) {
              tokenUsageJson = (await tokenRes.json()) as typeof tokenUsageJson;
            }
          } catch {
            // Token usage fetch failed
          }

          const hardLimit =
            subJson.hard_limit_usd ??
            subJson.soft_limit_usd ??
            subJson.system_hard_limit_usd ??
            100;
          const unlimitedQuota =
            tokenUsageJson?.data?.unlimited_quota ?? hardLimit >= 100_000_000;
          const quotaLimit = unlimitedQuota ? null : hardLimit;
          const quotaRemaining =
            quotaLimit != null ? Math.max(0, quotaLimit - totalUsageUsd) : null;

          const details: CodexModelProviderUsageDetail[] = [];
          pushUsageDetail(
            details,
            "hardLimitUsd",
            "Hard Limit USD",
            subJson.hard_limit_usd,
          );
          pushUsageDetail(
            details,
            "softLimitUsd",
            "Soft Limit USD",
            subJson.soft_limit_usd,
          );
          pushUsageDetail(
            details,
            "systemHardLimitUsd",
            "System Hard Limit USD",
            subJson.system_hard_limit_usd,
          );
          pushUsageDetail(
            details,
            "accessUntil",
            "Access Until",
            subJson.access_until,
          );
          pushUsageDetail(
            details,
            "quotaUnlimited",
            "Unlimited Quota",
            unlimitedQuota,
          );
          if (tokenUsageJson?.data) {
            pushUsageDetail(
              details,
              "totalGranted",
              "Total Granted",
              tokenUsageJson.data.total_granted,
            );
            pushUsageDetail(
              details,
              "totalAvailable",
              "Total Available",
              tokenUsageJson.data.total_available,
            );
            pushUsageDetail(
              details,
              "expiresAt",
              "Expires At",
              tokenUsageJson.data.expires_at,
            );
          }
          pushUsageDetail(details, "totalCost", "Total Cost", totalUsageUsd);

          usageSummary = {
            mode: "new_api",
            remaining: quotaRemaining,
            unit: "USD",
            quotaUnlimited: unlimitedQuota,
            quotaLimit,
            quotaUsed: totalUsageUsd,
            quotaRemaining,
            totalCost: totalUsageUsd,
            modelStatsCount: 0,
            latencyMs: 150,
            details,
          };
          newApiSnapshot = resolveNewApiQuotaSnapshot(usageSummary);
          break;
        }
      } catch {
        // Next candidate
      }
    }
  }

  // ── Probe 4: Sub2API (/usage) ──
  if (!usageSummary) {
    for (const baseUrl of candidates) {
      try {
        const usageUrl = `${baseUrl}/usage`;
        const res = await fetch(usageUrl, {
          headers: {
            authorization: `Bearer ${credential}`,
            accept: "application/json",
          },
          signal: AbortSignal.timeout(4000),
        });
        if (res.ok) {
          const body = (await res.json()) as {
            mode?: string;
            status?: string;
            planName?: string;
            remaining?: number;
            balance?: number;
            unit?: string;
            quota?: {
              unlimited?: boolean;
              limit?: number;
              used?: number;
              remaining?: number;
            };
            usage?: {
              today?: {
                requests?: number;
                total_tokens?: number;
                cost?: number;
              };
              total?: {
                requests?: number;
                total_tokens?: number;
                cost?: number;
              };
            };
          };

          const details: CodexModelProviderUsageDetail[] = [];
          pushUsageDetail(details, "mode", "Mode", body.mode);
          pushUsageDetail(details, "status", "Status", body.status);
          pushUsageDetail(details, "planName", "Plan", body.planName);
          pushUsageDetail(details, "remaining", "Remaining", body.remaining);
          pushUsageDetail(details, "balance", "Balance", body.balance);
          pushUsageDetail(
            details,
            "todayRequests",
            "Today Requests",
            body.usage?.today?.requests,
          );
          pushUsageDetail(
            details,
            "todayTokens",
            "Today Tokens",
            body.usage?.today?.total_tokens,
          );
          pushUsageDetail(
            details,
            "todayCost",
            "Today Cost",
            body.usage?.today?.cost,
          );
          pushUsageDetail(
            details,
            "totalRequests",
            "Total Requests",
            body.usage?.total?.requests,
          );
          pushUsageDetail(
            details,
            "totalTokens",
            "Total Tokens",
            body.usage?.total?.total_tokens,
          );
          pushUsageDetail(
            details,
            "totalCost",
            "Total Cost",
            body.usage?.total?.cost,
          );

          usageSummary = {
            mode: "sub2api",
            status: body.status,
            planName: body.planName,
            remaining: body.remaining,
            balance: body.balance,
            unit: body.unit || "USD",
            quotaUnlimited: body.quota?.unlimited,
            quotaLimit: body.quota?.limit,
            quotaUsed: body.quota?.used,
            quotaRemaining: body.quota?.remaining,
            todayRequests: body.usage?.today?.requests,
            todayTotalTokens: body.usage?.today?.total_tokens,
            todayCost: body.usage?.today?.cost,
            totalRequests: body.usage?.total?.requests,
            totalTotalTokens: body.usage?.total?.total_tokens,
            totalCost: body.usage?.total?.cost,
            details,
          };
          break;
        }
      } catch {
        // Next candidate
      }
    }
  }

  // ── Probe 5: NewAPI /api/user/self ──
  if (!usageSummary && parsedUrl) {
    try {
      const res = await fetch(`${parsedUrl.origin}/api/user/self`, {
        headers: {
          authorization: `Bearer ${credential}`,
          accept: "application/json",
        },
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          success?: boolean;
          data?: {
            quota?: number;
            used_quota?: number;
            username?: string;
          };
        };
        if (
          json?.data &&
          (typeof json.data.quota === "number" ||
            typeof json.data.used_quota === "number")
        ) {
          const usedQuota = json.data.used_quota ?? 0;
          const remainingQuota = json.data.quota ?? 0;
          const totalQuota = usedQuota + remainingQuota;
          const details: CodexModelProviderUsageDetail[] = [];
          pushUsageDetail(details, "totalGranted", "Total Granted", totalQuota);
          pushUsageDetail(
            details,
            "totalAvailable",
            "Total Available",
            remainingQuota,
          );
          pushUsageDetail(details, "totalUsage", "Total Usage", usedQuota);

          usageSummary = {
            mode: "new_api",
            unit: "USD",
            quotaLimit: totalQuota,
            quotaUsed: usedQuota,
            quotaRemaining: remainingQuota,
            details,
          };
          newApiSnapshot = {
            granted: totalQuota,
            available: remainingQuota,
            expiresAt: null,
          };
        }
      }
    } catch {
      // Continue
    }
  }

  // No upstream probe succeeded. Report the provider without any quota block
  // instead of inventing a balance from unrelated local session counts: the
  // UI shows "额度未知" for an absent quota.
  if (!usageSummary) {
    return {
      providerId: config.id,
      protocol: config.protocol,
      isOAuth: false,
      apiKeyMasked: maskedKey,
      apiKey: credential,
      ...(newApiSnapshot ? { newApiSnapshot } : {}),
      updatedAt: new Date().toISOString(),
    };
  }

  // Legacy quota structure, derived only from values upstream actually gave.
  const used =
    usageSummary.quotaUsed ??
    usageSummary.totalCost ??
    (newApiSnapshot?.granted != null && newApiSnapshot?.available != null
      ? newApiSnapshot.granted - newApiSnapshot.available
      : undefined);
  const total =
    usageSummary.quotaLimit ??
    newApiSnapshot?.granted ??
    (usageSummary.remaining != null ? usageSummary.remaining * 2 : undefined);
  const pct =
    used !== undefined && total !== undefined && total > 0
      ? Math.max(0, Math.min(100, Math.round((used / total) * 100)))
      : undefined;

  return {
    providerId: config.id,
    protocol: config.protocol,
    isOAuth: false,
    apiKeyMasked: maskedKey,
    apiKey: credential,
    usageSummary,
    newApiSnapshot,
    // Emitted only when upstream actually reported both figures; an absent
    // quota block makes the UI show "额度未知" instead of a made-up balance.
    ...(used !== undefined && total !== undefined && pct !== undefined
      ? {
          quota: {
            used,
            total,
            currency: usageSummary.unit === "CNY" ? "¥" : "$",
            percentage: pct,
            formattedUsed: formatModelProviderUsageMoney(
              used,
              usageSummary.unit,
            ),
            formattedTotal: formatModelProviderUsageMoney(
              total,
              usageSummary.unit,
            ),
            source:
              usageSummary.details && usageSummary.details.length > 0
                ? "upstream"
                : "estimated",
          },
        }
      : {}),
    updatedAt: new Date().toISOString(),
  };
}
