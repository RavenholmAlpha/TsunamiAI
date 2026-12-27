import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type {
  AppSnapshot,
  HostMethod,
  IpcApi,
  ProviderConfig,
} from "../shared/contracts.js";
import { copyFormulasAsTex } from "../shared/copy-formulas.js";
import App from "./App.js";
import { installCompositionGuard } from "./composition.js";
import { ErrorBoundary } from "./ErrorBoundary";
import { installRendererHostRequests } from "./host-request.js";
import "katex/dist/katex.min.css";
import "./styles.css";
import "./ui-polish.css";
import "./sci/sci.css";
import "./sci/sci-ui-polish.css";

if (typeof document !== "undefined" && window.tsunami?.platform) {
  document.body.classList.add(`platform-${window.tsunami.platform}`);
}

installRendererHostRequests();
installCompositionGuard();
document.addEventListener("copy", copyFormulasAsTex);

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

  // Browser-preview only: sidebar metadata kept in memory so pin / archive /
  // unread / group round-trip through the mock snapshot.
  const mockMeta: Record<string, Record<string, unknown>> = {};
  const mockSettings: AppSnapshot["settings"] = {
    language: "zh-CN",
    theme: "system",
    lastProjectId: "proj-1",
    lastProviderId: "provider-ravenhash",
    permissionMode: "ask",
    thinkingLevel: "auto",
  };

  const browserApi: IpcApi = {
    request: async (method: HostMethod, params?: Record<string, unknown>) => {
      if (method === "setSetting") {
        const key = String(params?.key ?? "");
        const value = String(params?.value ?? "");
        if (key) {
          (mockSettings as Record<string, unknown>)[key] = value;
        }
        return { ...mockSettings };
      }
      if (method === "updateSessionMeta") {
        const id = String(params?.sessionId ?? "");
        const meta = { ...(mockMeta[id] ?? {}) };
        for (const key of ["pinned", "archived", "unread"])
          if (typeof params?.[key] === "boolean") meta[key] = params[key];
        if (params?.group !== undefined) meta.group = params.group || undefined;
        mockMeta[id] = meta;
        return { id, ...meta };
      }
      if (method === "listProjectFiles")
        return [
          "src/renderer/App.tsx",
          "src/renderer/main.tsx",
          "src/runtime/host.ts",
          "package.json",
        ];
      if (method === "listProjectTree")
        return [
          { path: "src", kind: "directory" },
          { path: "src/renderer", kind: "directory" },
          { path: "src/runtime", kind: "directory" },
          {
            path: "src/renderer/App.tsx",
            kind: "file",
            size: 200000,
            gitStatus: "modified",
          },
          { path: "src/renderer/main.tsx", kind: "file", size: 3000 },
          { path: "src/runtime/host.ts", kind: "file", size: 100000 },
          { path: "package.json", kind: "file", size: 9000 },
        ];
      if (method === "readProjectFile")
        return {
          path: String(params?.path ?? ""),
          text: 'export const hello = "world";\n',
          truncated: false,
          size: 30,
          mtimeMs: 0,
        };
      if (method === "writeProjectFile")
        return {
          path: String(params?.path ?? ""),
          size: String(params?.text ?? "").length,
          mtimeMs: 0,
        };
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
              ...mockMeta["sess-1"],
            },
            {
              id: "sess-2",
              projectId: "proj-1",
              title: "Refactor notes",
              mode: "execute",
              contextMode: "native",
              status: "idle",
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              ...mockMeta["sess-2"],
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
          settings: { ...mockSettings },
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
      if (method === "gitStatus") {
        return [
          "## main...origin/main [ahead 2, behind 1]",
          "M  src/renderer/ui-polish.css",
          "A  src/renderer/ui/Slider.tsx",
          " M src/renderer/SourceControlView.tsx",
          " M src/renderer/App.tsx",
          " D src/renderer/legacy-git.ts",
          "?? src/renderer/ui/Switch.tsx",
        ].join("\n");
      }
      if (method === "gitLog") {
        return [
          "a4c9f12|Tsunami Dev|feat(ui): soften workspace spatial hierarchy and inset canvas| (HEAD -> main)|12 minutes ago|a4c9f128c7e4b2a9d1e0f3a4b5c6d7e8f9a0b1c2",
          "7e82d04|Tsunami Dev|feat(ui): add Slider, Switch, and SegmentedControl primitives| (origin/main)|2 hours ago|7e82d041b9d2c3e4f5a6b7c8d9e0f1a2b3c4d5e6",
          "3b19c88|Alex Chen|fix(model-picker): portal popover above workspace chrome||yesterday|3b19c889e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5",
          "9f04a21|Tsunami Dev|refactor(dock): align dual rails and smooth panel transitions||3 days ago|9f04a213c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9",
        ].join("\n");
      }
      if (method === "gitBranches") {
        return {
          branches: [
            { name: "main", current: true, isRemote: false },
            { name: "feat/source-control-v2", current: false, isRemote: false },
            { name: "fix/diff-hunk-staging", current: false, isRemote: false },
            { name: "origin/main", current: false, isRemote: true },
            { name: "origin/release-0.2", current: false, isRemote: true },
          ],
        };
      }
      if (method === "gitStashList") {
        return {
          stashes: [
            {
              ref: "stash@{0}",
              message: "WIP: experimental command palette animations",
              date: "3 hours ago",
            },
            {
              ref: "stash@{1}",
              message: "On main: draft dark theme elevation tokens",
              date: "2 days ago",
            },
          ],
        };
      }
      if (method === "gitShowCommit") {
        const filePath =
          typeof params?.filePath === "string" ? params.filePath : undefined;
        if (filePath) {
          return {
            hash: String(params?.hash || "a4c9f12"),
            shortHash: String(params?.hash || "a4c9f12").slice(0, 7),
            author: "Tsunami Dev",
            email: "dev@tsunami.local",
            date: "2026-11-23 13:20",
            subject: "feat(ui): soften workspace spatial hierarchy",
            body: "",
            files: [],
            diff: [
              `diff --git a/${filePath} b/${filePath}`,
              `--- a/${filePath}`,
              `+++ b/${filePath}`,
              "@@ -18,7 +18,9 @@ :root {",
              "   --radius-sm: 6px;",
              "-  --radius-md: 8px;",
              "-  --radius-lg: 12px;",
              "+  --radius-md: 10px;",
              "+  --radius-lg: 14px;",
              "+  --hairline: color-mix(in srgb, var(--text) 7%, transparent);",
              "   --shadow: var(--shadow-md);",
              " }",
            ].join("\n"),
          };
        }
        return {
          hash: String(params?.hash || "a4c9f128c7e4b2a9d1e0"),
          shortHash: String(params?.hash || "a4c9f12").slice(0, 7),
          author: "Tsunami Dev",
          email: "dev@tsunami.local",
          date: "2026-11-23 13:20:00 +0800",
          subject:
            "feat(ui): soften workspace spatial hierarchy and inset canvas",
          body: "Replaces harsh 1px structural borders with translucent hairlines and floating inset workspace cards.",
          files: [
            {
              path: "src/renderer/ui-polish.css",
              status: "M",
              added: 84,
              removed: 21,
            },
            {
              path: "src/renderer/ModelPicker.tsx",
              status: "M",
              added: 12,
              removed: 6,
            },
            {
              path: "src/renderer/ui/Slider.tsx",
              status: "A",
              added: 128,
              removed: 0,
            },
          ],
        };
      }
      if (method === "gitDiff" || method === "gitStashShow") {
        const fp =
          typeof params?.filePath === "string"
            ? params.filePath
            : "src/renderer/SourceControlView.tsx";
        return [
          `diff --git a/${fp} b/${fp}`,
          `--- a/${fp}`,
          `+++ b/${fp}`,
          "@@ -42,9 +42,14 @@ export function SourceControlView(props) {",
          '   const [commitMessage, setCommitMessage] = useState("");',
          "-  const [showCommitMenu, setShowCommitMenu] = useState(false);",
          '+  const [viewMode, setViewMode] = useState<"tree" | "list">("tree");',
          "+  const [stashes, setStashes] = useState<GitStashItem[]>([]);",
          "+  const [expandedCommit, setExpandedCommit] = useState<string | null>(null);",
          "   const parsedStatus = useMemo(",
          "     () => parseGitStatus(gitStatusRaw),",
          "     [gitStatusRaw],",
          "   );",
          "@@ -112,6 +117,11 @@ export function SourceControlView(props) {",
          "   const handleSync = async () => {",
          "     if (!project?.id || syncing) return;",
          "+    setSyncing(true);",
          '+    await window.tsunami.request("gitPull", { projectId: project.id });',
          '+    await window.tsunami.request("gitPush", { projectId: project.id });',
          "+    refreshAll();",
          "   };",
        ].join("\n");
      }
      return { ok: true };
    },
    onEvent: () => () => {},
    pickProject: async () => undefined,
    pickFile: async () => undefined,
    revealProjectFile: async () => {},
    openExternal: async () => {},
    openProjectIn: async () => {},
    openSessionWindow: async () => {},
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
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
