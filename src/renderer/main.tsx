import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type {
  AppSnapshot,
  HostMethod,
  IpcApi,
  ProviderConfig,
} from "../shared/contracts.js";
import App from "./App.js";
import "./styles.css";

// ── Development Browser Fallback (When running directly in browser without Electron) ──
if (typeof window !== "undefined" && !window.tsunami) {
  const mockProviders: ProviderConfig[] = [
    {
      id: "provider-ravenhash",
      name: "ravenhash",
      protocol: "openai-responses",
      baseUrl: "https://ravenhash.ai/v1",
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
      updatedAt: "2026-08-13T14:53:00.000Z",
    },
    {
      id: "provider-deepseek",
      name: "DeepSeek Official",
      protocol: "openai-responses",
      baseUrl: "https://api.deepseek.com/v1",
      modelId: "deepseek-chat",
      enabled: true,
      hasCredential: true,
      credentialRef: "provider:provider-deepseek",
      capabilities: {
        tools: true,
        images: false,
        reasoning: true,
        parallelTools: true,
      },
      updatedAt: "2026-09-24T18:20:00.000Z",
    },
    {
      id: "provider-chatgpt-1",
      name: "ChatGPT / Codex",
      protocol: "openai-codex",
      baseUrl: "https://chatgpt.com/backend-api",
      modelId: "gpt-5-codex",
      enabled: true,
      hasCredential: true,
      credentialRef: "oauth:openai-codex",
      capabilities: {
        tools: true,
        images: true,
        reasoning: true,
        parallelTools: true,
      },
      updatedAt: "2026-09-25T14:30:00.000Z",
    },
  ];

  const browserApi: IpcApi = {
    request: async (method: HostMethod, params?: Record<string, unknown>) => {
      if (method === "snapshot") {
        const snapshot: AppSnapshot = {
          host: {
            status: "ready",
            endpoint: "http://127.0.0.1:49200",
            version: "0.1.0",
          },
          projects: [
            {
              id: "proj-1",
              name: "TsunamiAI",
              rootPath: "D:/codexproject/TsunamiAI",
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              permissionMode: "ask",
            },
          ],
          sessions: [
            {
              id: "sess-1",
              projectId: "proj-1",
              title: "Codex Session",
              mode: "execute",
              contextMode: "native",
              status: "idle",
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
          messages: [],
          runs: [],
          goals: [],
          schedules: [],
          memories: [],
          skills: [],
          mcpServers: [],
          plugins: [],
          events: [],
          providers: mockProviders,
          settings: {
            language: "zh-CN",
            theme: "system",
            lastProjectId: "proj-1",
            lastProviderId: "provider-ravenhash",
            permissionMode: "ask",
          },
        };
        return snapshot;
      }
      if (method === "oauthStatus") {
        return {
          authorized: true,
          available: true,
          accountId: "mock-account@example.test",
          state: "authorized",
        };
      }
      if (method === "providerQuota") {
        const targetP = mockProviders.find((p) => p.id === params?.id);
        if (params?.isOAuth || targetP?.protocol === "openai-codex") {
          return {
            protocol: "openai-codex",
            isOAuth: true,
            oauth: {
              email: "mock-account@example.test",
              accountId: "mock-account-id",
              userId: "mock-account-id",
              planType: "BUSINESS",
              teamName: "Personal",
              status: 402,
              statusCode: "deactivated_workspace",
              statusMessage: "deactivated_workspace",
              // ChatGPT reports rate-limit windows only. This mock must not
              // invent request/token/dollar figures or a usage percentage:
              // plausible-looking numbers here are indistinguishable from
              // measured data in the UI.
              weekly: {
                resetCountdown: "5d 6h 36m (09/30 23:32)",
              },
              subscription: {
                validDays: 23,
                expiryDate: "2026-10-18 09:56",
                isExpired: false,
                daysText: "23天",
                tone: "active",
              },
              loginType: "Password",
              rateLimitResetCredits: { availableCount: 0 },
            },
            updatedAt: new Date().toISOString(),
          };
        }
        if (params?.id === "provider-deepseek") {
          return {
            providerId: "provider-deepseek",
            protocol: "openai-responses",
            isOAuth: false,
            apiKeyMasked: "sk-•••••••••••••",
            usageSummary: {
              mode: "deepseek",
              balance: 100.0,
              unit: "CNY",
              details: [
                {
                  key: "totalBalance",
                  label: "Total Balance",
                  value: "100.00",
                },
                {
                  key: "grantedBalance",
                  label: "Granted Balance",
                  value: "0.00",
                },
                {
                  key: "toppedUpBalance",
                  label: "Topped-up Balance",
                  value: "100.00",
                },
              ],
            },
            quota: {
              used: 0,
              total: 100,
              currency: "¥",
              percentage: 0,
              formattedUsed: "¥0.00",
              formattedTotal: "¥100.00",
              source: "upstream",
            },
            updatedAt: new Date().toISOString(),
          };
        }
        // No upstream probe in the browser mock, so report no balance at all
        // rather than an invented one; the UI renders "额度未知".
        return {
          providerId: String(params?.id || "provider-ravenhash"),
          protocol: "openai-responses",
          isOAuth: false,
          apiKeyMasked: "sk-•••••••••••••",
          updatedAt: new Date().toISOString(),
        };
      }
      if (method === "saveProvider") {
        if (params?._delete === true) {
          const id = String(params.id);
          const idx = mockProviders.findIndex((p) => p.id === id);
          if (idx !== -1) mockProviders.splice(idx, 1);
          return { id, deleted: true };
        }
        const id = String(params?.id || `provider-${Date.now()}`);
        const existingIdx = mockProviders.findIndex((p) => p.id === id);
        const protocol =
          (params?.protocol as ProviderConfig["protocol"]) ||
          "openai-responses";
        const newProvider: ProviderConfig = {
          id,
          name: String(params?.name || "Provider"),
          protocol,
          baseUrl: String(params?.baseUrl || ""),
          modelId: String(params?.modelId || "default"),
          enabled: params?.enabled !== false,
          hasCredential: true,
          credentialRef: String(
            params?.credentialRef ||
              (protocol === "openai-codex"
                ? `oauth:openai-codex:${id}`
                : `provider:${id}`),
          ),
          capabilities: {
            tools: true,
            images: true,
            reasoning: true,
            parallelTools: true,
          },
          updatedAt: new Date().toISOString(),
        };
        if (existingIdx !== -1) {
          mockProviders[existingIdx] = newProvider;
        } else {
          mockProviders.push(newProvider);
        }
        return newProvider;
      }
      if (method === "testProvider") {
        return { ok: true, latencyMs: 128 };
      }
      return { ok: true };
    },
    onEvent: () => () => {},
    pickProject: async () => undefined,
    pickFile: async () => undefined,
    openExternal: async () => {},
    closeWindow: async () => {},
    quitUi: async () => {},
    minimizeWindow: async () => {},
    maximizeWindow: async () => {},
    isWindowMaximized: async () => false,
    onWindowStateChange: () => () => {},
  };

  (window as unknown as { tsunami: IpcApi }).tsunami = browserApi;
}

const root = document.getElementById("root");
if (!root) throw new Error("Renderer root is missing");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
