import type { AppSnapshot, MessageContentChunk } from "../src/shared/contracts";
export const maturitySnapshot: AppSnapshot = {
  schemaVersion: 2,
  hostEpoch: "fixture-epoch",
  snapshotSequence: 10,
  pendingApprovals: [
    {
      id: "approval-other",
      revision: 1,
      projectId: "p2",
      sessionId: "s2",
      runId: "r2",
      agentId: "worker-2",
      parentSessionId: "parent-2",
      cwd: "C:/fixture/other-project",
      scope: "once",
      tool: "shell",
      args: { command: "npm run verify -- --long-argument=中文路径检查" },
      risk: "Writes files in source project",
      status: "pending",
      createdAt: "2026-01-01T00:00:00Z",
    },
  ],
  activeRuns: [
    {
      id: "r1",
      sessionId: "s1",
      status: "waiting",
      effectiveConfigStatus: "known",
      effectiveConfig: {
        revision: 1,
        projectRoot: "C:/fixture/current",
        permissionMode: "ask",
        executionMode: "trusted_local",
        providerId: "provider1",
        model: "pinned-fixture-model",
        source: "project",
        limits: { tokens: 500000 },
      },
      model: "fixture-128k",
      startedAt: "2026-01-01T00:00:00Z",
    },
    {
      id: "r2",
      sessionId: "s2",
      status: "waiting",
      startedAt: "2026-01-01T00:00:00Z",
    },
  ],
  host: { status: "ready", endpoint: "synthetic", version: "test" },
  projects: [
    {
      id: "p1",
      name: "当前任务项目",
      rootPath: "C:/fixture/current",
      permissionMode: "ask",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    },
    {
      id: "p2",
      name: "来源项目中文长名称用于检查审批归属",
      rootPath: "C:/fixture/other-project",
      permissionMode: "ask",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    },
  ],
  sessions: [
    {
      id: "s1",
      projectId: "p1",
      title: "当前任务",
      mode: "execute",
      contextMode: "native",
      status: "waiting",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    },
    {
      id: "s2",
      projectId: "p2",
      title: "来源任务",
      mode: "execute",
      contextMode: "native",
      status: "waiting",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    },
  ],
  providers: [
    {
      id: "provider1",
      name: "Fixture model",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:9",
      modelId: "fixture-128k",
      contextWindow: 128000,
      enabled: true,
      hasCredential: false,
      capabilities: {
        tools: true,
        images: false,
        reasoning: false,
        parallelTools: true,
      },
      updatedAt: "2026-01-01",
    },
  ],
  messages: [],
  runs: [],
  queuedMessages: [],
  goals: [
    {
      id: "g1",
      projectId: "p1",
      objective: "交付可审查的变更",
      acceptanceCriteria: ["测试必须通过"],
      status: "blocked",
      budget: { steps: 20, tokens: 100000, timeMs: 900000, concurrency: 2 },
      progress: "等待修复",
      evidence: [],
      blockers: ["测试尚未运行"],
      continuationCount: 1,
      updatedAt: "2026-01-01",
      allowedActions: ["resolve_blockers", "cancel", "configure_budget"],
      quality: {
        criteriaRevision: "criteria-v1",
        criteria: [{ id: "c1", text: "测试必须通过" }],
        verifications: [],
        reviews: [],
      },
    },
  ],
  schedules: [
    {
      id: "schedule1",
      projectId: "p1",
      name: "每日检查",
      intervalMs: 60000,
      template: "Review changes",
      enabled: false,
      configurationStatus: "needs_configuration",
      missedPolicy: "skip",
    },
  ],
  memories: [],
  skills: [],
  mcpServers: [],
  plugins: [],
  events: [],
  settings: {
    language: "zh-CN",
    theme: "light",
    permissionMode: "ask",
    lastProjectId: "p1",
    lastSessionId: "s1",
    lastProviderId: "provider1",
  },
};

export function installMaturityFixture(snapshot: AppSnapshot) {
  const listeners = new Set<(event: unknown) => void>();
  const approval = snapshot.pendingApprovals![0]!;
  const stored = localStorage.getItem("maturity.approval");
  if (stored) Object.assign(approval, JSON.parse(stored));
  const questions = [
    {
      id: "q1",
      revision: 1,
      projectId: "p1",
      sessionId: "s1",
      runId: "r1",
      method: "select",
      title: "请选择变更范围",
      options: ["仅当前项目", "取消变更"],
      required: true,
      status: "pending",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 1800000).toISOString(),
    },
  ];
  let plan = {
    id: "plan_s1",
    projectId: "p1",
    sessionId: "s1",
    version: 1,
    digest: "digest-v1",
    text: "1. 检查变更\n2. 运行验证\n3. 独立审查",
    status: "proposed",
  };
  const probe = {
    requests: [] as { method: string; params: Record<string, unknown> }[],
    hold: false,
    loseAck: false,
    historyError: false,
    longHistorySession: undefined as string | undefined,
    longHistoryMessageId: "round3-long-message",
    longHistoryText: "",
    longHistorySha256: "",
    longHistoryPageDelivered: false,
    offline: false,
    release: undefined as (() => void) | undefined,
    emit: (event: unknown) => {
      listeners.forEach((listener) => listener(event));
    },
    snapshot,
    plan,
  };
  Object.assign(window, { maturityProbe: probe });
  const api = {
    request: async (method: string, params: Record<string, unknown> = {}) => {
      probe.requests.push({ method, params });
      if (method === "snapshot") {
        if (probe.offline) throw new Error("Runtime disconnected");
        return structuredClone({
          ...snapshot,
          pendingApprovals: approval.status === "pending" ? [approval] : [],
        });
      }
      if (method === "getApproval") return structuredClone(approval);
      if (method === "getOperation")
        return {
          outcome: approval.status === "pending" ? "not_started" : "succeeded",
        };
      if (method === "resolveApproval") {
        if (probe.hold)
          await new Promise<void>((resolve) => {
            probe.release = resolve;
          });
        Object.assign(approval, { status: params.decision, revision: 2 });
        localStorage.setItem("maturity.approval", JSON.stringify(approval));
        if (probe.loseAck)
          throw new Error(
            '[TSUNAMI_REQUEST:{"code":"REQUEST_TIMEOUT","outcome":"unknown","operationId":"approval-op"}]',
          );
        return { outcome: "succeeded", approval: structuredClone(approval) };
      }
      if (method === "abortRun") {
        snapshot.activeRuns = snapshot.activeRuns?.filter(
          (run) => run.id !== params.runId,
        );
        return { ok: true };
      }
      if (method === "readMessageContent") {
        const text = probe.longHistoryText;
        const bytes = new TextEncoder().encode(text);
        const byteOffset = Number(params.byteOffset ?? 0);
        const byteLimit = Number(params.byteLimit ?? 65536);
        const expectedSha256 = String(params.expectedSha256 ?? "");
        if (
          params.messageId !== probe.longHistoryMessageId ||
          params.sessionId !== probe.longHistorySession
        )
          throw new Error("MESSAGE_SCOPE_MISMATCH");
        if (expectedSha256 !== probe.longHistorySha256)
          throw new Error("MESSAGE_CONTENT_CHANGED");
        if (
          !Number.isSafeInteger(byteOffset) ||
          byteOffset < 0 ||
          byteOffset > bytes.length
        )
          throw new Error("MESSAGE_RANGE_INVALID");
        let nextByteOffset = Math.min(bytes.length, byteOffset + byteLimit);
        while (
          nextByteOffset < bytes.length &&
          (bytes[nextByteOffset]! & 0xc0) === 0x80
        )
          nextByteOffset--;
        const segment = new TextDecoder("utf-8", { fatal: true }).decode(
          bytes.subarray(byteOffset, nextByteOffset),
        );
        return {
          messageId: String(params.messageId),
          sessionId: String(params.sessionId),
          text: segment,
          byteOffset,
          nextByteOffset,
          utf8Bytes: bytes.length,
          sha256: probe.longHistorySha256,
          complete: nextByteOffset === bytes.length,
        } satisfies MessageContentChunk;
      }
      if (method === "listSessionMessages") {
        if (probe.historyError)
          throw new Error("RESPONSE_FRAME_TOO_LARGE: 4 MiB transport frame");
        if (
          params.beforeCursor &&
          params.sessionId === probe.longHistorySession &&
          probe.longHistoryText
        ) {
          probe.longHistoryPageDelivered = true;
          return {
            items: [
              {
                id: probe.longHistoryMessageId,
                sessionId: String(params.sessionId),
                role: "assistant",
                text: "[完整消息正文超出历史页预算，请按需分段读取。]",
                createdAt: "2026-10-01T00:00:00Z",
                content: {
                  state: "partial",
                  utf8Bytes: new TextEncoder().encode(probe.longHistoryText)
                    .byteLength,
                  sha256: probe.longHistorySha256,
                  readMethod: "readMessageContent",
                  chunkByteLimit: 65536,
                },
              },
            ],
            hasMore: false,
          };
        }
        const items = Array.from({ length: 70 }, (_, index) => ({
          id: "m" + index,
          sessionId: params.sessionId,
          role: index % 2 ? "assistant" : "user",
          text: "会话记录 " + index,
          createdAt: "2026-01-01T00:00:00Z",
        }));
        return params.beforeCursor
          ? { items: items.slice(0, 20), hasMore: false }
          : { items: items.slice(20), hasMore: true, nextCursor: "older" };
      }
      if (method === "listInteractions") return structuredClone(questions);
      if (method === "answerInteraction") {
        const question = questions.find(
          (item) => item.id === params.interactionId,
        )!;
        Object.assign(question, {
          status: params.cancelled ? "cancelled" : "answered",
          revision: 2,
          answer: params.answer,
        });
        return question;
      }
      if (method === "getPlan")
        return params.planId === plan.id ? structuredClone(plan) : null;
      if (method === "proposePlan") {
        plan = {
          ...plan,
          text: String(params.text),
          version: plan.version + 1,
          digest: "digest-v" + (plan.version + 1),
          status: "proposed",
        };
        probe.plan = plan;
        return structuredClone(plan);
      }
      if (method === "decidePlan") {
        if (params.version !== plan.version || params.digest !== plan.digest)
          throw new Error("PLAN_CONFLICT");
        plan.status = params.approved ? "approved" : "rejected";
        return structuredClone(plan);
      }
      if (method === "sendMessage") {
        if (
          params.planVersion !== plan.version ||
          params.planDigest !== plan.digest
        )
          throw new Error("PLAN_NOT_APPROVED");
        plan.status = "consumed";
        return { runId: "plan-run" };
      }
      if (method === "executionCapabilities")
        return {
          backend: "none",
          isolated: { available: false, reason: "No verified OS backend" },
          probedAt: "2026-01-01",
          policyHash: "fixture-policy",
        };
      if (method === "getGoalBudget")
        return {
          activeMs: 1000,
          chargedTokens: 5000,
          reservedTokens: 10000,
          reportedTokens: 300,
          overshootTokens: 0,
          calls: [],
        };
      if (method === "listGoalRuns") return [];
      if (method === "resolveGoalBlockers") {
        Object.assign(snapshot.goals[0]!, {
          blockers: [],
          status: "paused",
          allowedActions: ["resume", "cancel"],
        });
        return snapshot.goals[0];
      }
      if (method === "acceptGoalUnverified") {
        Object.assign(snapshot.goals[0]!, {
          status: "completed",
          allowedActions: [],
          quality: {
            ...snapshot.goals[0]!.quality,
            completionKind: "accepted_unverified",
            acceptanceDecision: {
              actor: params.actor,
              reason: params.reason,
              timestamp: new Date().toISOString(),
              missingCriteria: ["c1"],
            },
          },
        });
        return snapshot.goals[0];
      }
      if (method === "updateGoal") {
        Object.assign(snapshot.goals[0]!, { budget: params.budget });
        return snapshot.goals[0];
      }
      if (method === "setSetting") {
        Object.assign(snapshot.settings, {
          [String(params.key)]: params.value,
        });
        return {};
      }
      if (method === "oauthStatus")
        return { available: true, authorized: false };
      if (method === "sessionContext") return undefined;
      if (method === "listProjectFiles" || method === "listPullRequests")
        return [];
      if (method === "gitStatus") return "";
      if (method === "gitLog") return "";
      return [];
    },
    onEvent: (listener: (event: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    pickProject: async () => undefined,
    pickFile: async () => undefined,
    openExternal: async () => undefined,
    openSessionWindow: async () => undefined,
    closeWindow: async () => undefined,
    quitUi: async () => undefined,
  };
  Object.assign(window, { tsunami: api });
}
