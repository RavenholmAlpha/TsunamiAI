import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchProviderQuota } from "../src/runtime/quota.js";
import { SecretStore } from "../src/runtime/secrets.js";
import type { RuntimeStore } from "../src/runtime/store.js";
import type { ProviderConfig } from "../src/shared/contracts.js";

beforeEach(() => {
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline fixture"));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fetchProviderQuota", () => {
  it("returns unauthorized info when OAuth credential is not stored", async () => {
    const mockSecrets = {
      get: async () => undefined,
    } as unknown as SecretStore;
    const mockStore = {
      listSessions: () => [],
    } as unknown as RuntimeStore;

    const result = await fetchProviderQuota(
      undefined,
      mockSecrets,
      mockStore,
      true,
    );

    expect(result.isOAuth).toBe(true);
    expect(result.protocol).toBe("openai-codex");
    expect(result.oauth?.status).toBe(401);
    expect(result.oauth?.statusCode).toBe("unauthorized");
  });

  it("extracts OAuth info from stored credential with JWT", async () => {
    // Construct a mock JWT with email, sub, and plan_type
    const payload = {
      email: "testuser@gmail.com",
      sub: "auth0|12345678",
      "https://api.openai.com/auth": {
        user_id: "user-abcd-1234",
        plan_type: "business",
        chatgpt_account_name: "Personal",
      },
      exp: Math.floor(Date.now() / 1000) + 23 * 86400,
    };
    const b64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const mockJwt = `header.${b64}.signature`;

    const mockSecrets = {
      get: async () =>
        JSON.stringify({
          access: mockJwt,
          refresh: "refresh_token",
          expires: Date.now() + 23 * 86400 * 1000,
          accountId: "user-abcd-1234",
        }),
    } as unknown as SecretStore;
    const mockStore = {
      listSessions: () => [],
    } as unknown as RuntimeStore;

    const result = await fetchProviderQuota(
      undefined,
      mockSecrets,
      mockStore,
      true,
    );

    expect(result.isOAuth).toBe(true);
    expect(result.oauth?.email).toBe("testuser@gmail.com");
    expect(result.oauth?.planType).toBe("BUSINESS");
    expect(result.oauth?.teamName).toBe("Personal");
    expect(result.oauth?.subscription?.validDays).toBeGreaterThanOrEqual(22);
    // ChatGPT's wham/usage endpoint reports rate-limit windows only, so token
    // and request figures must stay absent rather than be invented from local
    // session counts.
    expect(result.oauth?.weekly?.tokensFormatted).toBeUndefined();
    expect(result.oauth?.weekly?.requests).toBeUndefined();
    expect(result.oauth?.weekly?.estimatedAmountA).toBeUndefined();
    expect(result.oauth?.weekly?.resetCountdown).toContain("d ");
  });

  it("reports no quota block when the API provider probe cannot reach upstream", async () => {
    const mockSecrets = {
      get: async () => "sk-1234567890abcdef",
    } as unknown as SecretStore;
    const mockStore = {
      listSessions: () => [],
    } as unknown as RuntimeStore;

    const provider: ProviderConfig = {
      id: "provider-ravenhash",
      name: "ravenhash",
      protocol: "openai-responses",
      baseUrl: "https://invalid-non-existent-domain.test/v1",
      modelId: "gpt-6-sol",
      enabled: true,
      hasCredential: true,
      credentialRef: "provider:provider-ravenhash",
      capabilities: {
        tools: true,
        images: true,
        reasoning: true,
        parallelTools: true,
      },
      updatedAt: new Date().toISOString(),
    };

    const result = await fetchProviderQuota(
      provider,
      mockSecrets,
      mockStore,
      false,
    );

    expect(result.isOAuth).toBe(false);
    expect(result.apiKeyMasked).toBe("sk--•••••••••••••");
    // The host reached no upstream endpoint, so it must report no balance at
    // all. Emitting a quota block here previously surfaced the invented
    // $9155696 / $50009584 / 18% figures as if they were measured.
    expect(result.quota).toBeUndefined();
    expect(result.usageSummary).toBeUndefined();
  });

  it("supports multiple OAuth providers with distinct credentialRefs", async () => {
    const makeJwt = (email: string, plan: string) => {
      const payload = {
        email,
        sub: `auth0|${email}`,
        "https://api.openai.com/auth": {
          user_id: `user-${email}`,
          plan_type: plan,
          chatgpt_account_name: email,
        },
        exp: Math.floor(Date.now() / 1000) + 10 * 86400,
      };
      return `header.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
    };

    const secretsMap = new Map<string, string>([
      [
        "oauth:openai-codex:account1",
        JSON.stringify({ access: makeJwt("user1@work.com", "business") }),
      ],
      [
        "oauth:openai-codex:account2",
        JSON.stringify({ access: makeJwt("user2@personal.com", "plus") }),
      ],
    ]);

    const mockSecrets = {
      get: async (key: string) => secretsMap.get(key),
    } as unknown as SecretStore;
    const mockStore = {
      listSessions: () => [],
    } as unknown as RuntimeStore;

    const provider1: ProviderConfig = {
      id: "p1",
      name: "ChatGPT Work",
      protocol: "openai-codex",
      baseUrl: "https://chatgpt.com/backend-api",
      modelId: "gpt-5-codex",
      enabled: true,
      hasCredential: true,
      credentialRef: "oauth:openai-codex:account1",
      capabilities: {
        tools: true,
        images: true,
        reasoning: true,
        parallelTools: true,
      },
      updatedAt: new Date().toISOString(),
    };

    const provider2: ProviderConfig = {
      id: "p2",
      name: "ChatGPT Personal",
      protocol: "openai-codex",
      baseUrl: "https://chatgpt.com/backend-api",
      modelId: "gpt-4o",
      enabled: true,
      hasCredential: true,
      credentialRef: "oauth:openai-codex:account2",
      capabilities: {
        tools: true,
        images: true,
        reasoning: true,
        parallelTools: true,
      },
      updatedAt: new Date().toISOString(),
    };

    // Identity comes from the JWT; keep the usage probe offline so the test
    // never waits on chatgpt.com (its 4s+ timeouts exceeded the test budget
    // under full-suite load).
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    const res1 = await fetchProviderQuota(
      provider1,
      mockSecrets,
      mockStore,
      true,
    );
    const res2 = await fetchProviderQuota(
      provider2,
      mockSecrets,
      mockStore,
      true,
    );

    expect(res1.oauth?.email).toBe("user1@work.com");
    expect(res1.oauth?.planType).toBe("BUSINESS");
    expect(res2.oauth?.email).toBe("user2@personal.com");
    expect(res2.oauth?.planType).toBe("PLUS");
  });

  it("never falls back to the default credential for another account", async () => {
    // Only the shared default ref holds a credential. A second account whose
    // own ref is unset must report unauthorized instead of silently probing
    // (and displaying) the first account's quota.
    const payload = {
      email: "first@work.com",
      sub: "auth0|first",
      "https://api.openai.com/auth": {
        user_id: "user-first",
        plan_type: "business",
      },
      exp: Math.floor(Date.now() / 1000) + 10 * 86400,
    };
    const secretsMap = new Map<string, string>([
      [
        "oauth:openai-codex",
        JSON.stringify({
          access: `header.${Buffer.from(JSON.stringify(payload)).toString(
            "base64url",
          )}.sig`,
        }),
      ],
    ]);
    const mockSecrets = {
      get: async (key: string) => secretsMap.get(key),
    } as unknown as SecretStore;
    const mockStore = {
      listSessions: () => [],
    } as unknown as RuntimeStore;

    const second: ProviderConfig = {
      id: "p2",
      name: "ChatGPT Second",
      protocol: "openai-codex",
      baseUrl: "https://chatgpt.com/backend-api",
      modelId: "gpt-5-codex",
      enabled: true,
      hasCredential: false,
      credentialRef: "oauth:openai-codex:p2",
      capabilities: {
        tools: true,
        images: true,
        reasoning: true,
        parallelTools: true,
      },
      updatedAt: new Date().toISOString(),
    };

    const result = await fetchProviderQuota(
      second,
      mockSecrets,
      mockStore,
      true,
    );
    expect(result.oauth?.status).toBe(401);
    expect(result.oauth?.statusCode).toBe("unauthorized");
    expect(result.oauth?.email).toBeUndefined();
    // Unknown usage stays undefined: a literal 0% would read like a verified
    // empty quota on a full-quota account.
    expect(result.oauth?.weekly?.percentage).toBeUndefined();
  });

  it("scopes the usage probe to this account via ChatGPT-Account-Id", async () => {
    // cockpit-tools marks this header "关键!": without it wham/usage answers
    // for the default workspace, so a second account would report the first
    // account's quota. The id must also be recoverable from the JWT when the
    // stored credential carries no explicit accountId.
    const payload = {
      email: "second@personal.com",
      "https://api.openai.com/auth": {
        chatgpt_account_id: "acct-second-9f2",
        plan_type: "plus",
      },
      exp: Math.floor(Date.now() / 1000) + 10 * 86400,
    };
    const access = `header.${Buffer.from(JSON.stringify(payload)).toString(
      "base64url",
    )}.sig`;
    const secretsMap = new Map<string, string>([
      // No accountId field: the header must come from the JWT.
      ["oauth:openai-codex:p2", JSON.stringify({ access })],
    ]);
    const mockSecrets = {
      get: async (key: string) => secretsMap.get(key),
    } as unknown as SecretStore;
    const mockStore = {
      listSessions: () => [],
    } as unknown as RuntimeStore;

    const seen: { url: string; accountId?: string }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        seen.push({
          url: String(input),
          accountId: headers.get("ChatGPT-Account-Id") ?? undefined,
        });
        return new Response(
          JSON.stringify({
            plan_type: "plus",
            rate_limit: { secondary_window: { used_percent: 0 } },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    );

    const provider: ProviderConfig = {
      id: "p2",
      name: "ChatGPT Second",
      protocol: "openai-codex",
      baseUrl: "https://chatgpt.com/backend-api",
      modelId: "gpt-5-codex",
      enabled: true,
      hasCredential: true,
      credentialRef: "oauth:openai-codex:p2",
      capabilities: {
        tools: true,
        images: true,
        reasoning: true,
        parallelTools: true,
      },
      updatedAt: new Date().toISOString(),
    };

    const result = await fetchProviderQuota(
      provider,
      mockSecrets,
      mockStore,
      true,
    );

    const usageCall = seen.find((call) => call.url.includes("wham/usage"));
    expect(usageCall).toBeDefined();
    expect(usageCall?.accountId).toBe("acct-second-9f2");
    // Every probe must carry the same account scope.
    for (const call of seen) expect(call.accountId).toBe("acct-second-9f2");
    // A real reported 0% is preserved and not confused with "unknown".
    expect(result.oauth?.weekly?.percentage).toBe(0);
  });
});
