import crypto from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import type { ProviderConfig } from "../shared/contracts.js";
import type { RuntimeStore } from "./store.js";
export interface GoalBudgetLedger {
  activeMs: number;
  chargedTokens: number;
  reportedTokens?: number;
  overshootTokens?: number;
  reservedTokens: number;
  /** Scientific compute run & CPU duration counters for Goal guardrails. */
  computeRuns?: number;
  computeCpuMs?: number;
  calls: {
    callId: string;
    runId: string;
    agentId: string;
    attemptId: string;
    kind: string;
    reserved: number;
    status: "reserved" | "charged";
    reportedTokens?: number;
    timestamp: string;
  }[];
  updatedAt: number;
  accounting: "conservative_context_reservation";
  currencyCap: "unsupported";
}
export function sessionGoalId(
  store: RuntimeStore,
  sessionId: string,
): string | undefined {
  const seen = new Set<string>();
  while (sessionId && !seen.has(sessionId)) {
    seen.add(sessionId);
    const sessionGoal = store.getDocument<string>(
      "session-budget-goal",
      sessionId,
    );
    if (sessionGoal) return sessionGoal;
    const row = store.db
      .prepare(
        "SELECT id FROM runs WHERE session_id = ? ORDER BY rowid DESC LIMIT 1",
      )
      .get(sessionId) as { id: string } | undefined;
    const config = row ? store.getRunConfig(row.id) : undefined;
    if (config?.goalId) return config.goalId;
    sessionId = store.getSession(sessionId)?.parentSessionId ?? "";
  }
  return undefined;
}
export function readBudget(
  store: RuntimeStore,
  goalId: string,
): GoalBudgetLedger {
  return (
    store.getDocument<GoalBudgetLedger>("goal-budget", goalId) ?? {
      activeMs: 0,
      chargedTokens: 0,
      reservedTokens: 0,
      calls: [],
      updatedAt: Date.now(),
      accounting: "conservative_context_reservation",
      currencyCap: "unsupported",
    }
  );
}
export function assertGoalTokenAdmission(
  store: RuntimeStore,
  goalId: string,
  contextBound: number,
): number {
  const goal = store.listGoals().find((item) => item.id === goalId);
  if (!goal) throw new Error("Goal not found");
  const ledger = readBudget(store, goalId);
  const committed = ledger.chargedTokens + ledger.reservedTokens;
  const output = Math.min(
    16_384,
    goal.budget.tokens - committed - contextBound,
  );
  if (output < 1)
    throw new Error(
      "GOAL_BUDGET_EXCEEDED: " +
        JSON.stringify({
          reason: "declared context bound does not fit remaining tokens",
          configuredTokens: goal.budget.tokens,
          consumedAndReserved: committed,
          contextBound,
          requiredMinimumTotalTokens: committed + contextBound + 1,
          recommendedTotalTokens: committed + contextBound + 16_384,
          action:
            "Pause if active, then updateGoal with sufficient budget.tokens; explicit parent and absolute limits still apply",
        }),
    );
  return output;
}
export function reserveCall(
  store: RuntimeStore,
  goalId: string,
  runId: string,
  tokens: number,
  kind = "main",
  attemptId = "1",
): string {
  if (!Number.isSafeInteger(tokens) || tokens < 1)
    throw new Error("Invalid token reservation");
  return store.db
    .transaction(() => {
      const goal = store.listGoals().find((g) => g.id === goalId);
      const ledger = readBudget(store, goalId);
      if (
        !goal ||
        goal.status !== "active" ||
        ledger.activeMs >= goal.budget.timeMs ||
        ledger.chargedTokens + ledger.reservedTokens + tokens >
          goal.budget.tokens ||
        ledger.calls.filter((c) => c.status === "reserved").length >=
          goal.budget.concurrency
      )
        throw new Error("GOAL_BUDGET_EXCEEDED: no remaining reservation");
      const callId = crypto.randomUUID();
      ledger.reservedTokens += tokens;
      ledger.calls.push({
        callId,
        runId,
        agentId: store.getRun(runId)?.sessionId ?? runId,
        attemptId,
        kind,
        reserved: tokens,
        status: "reserved",
        timestamp: new Date().toISOString(),
      });
      store.saveDocument("goal-budget", goalId, ledger);
      store.emit({
        type: "goal.budget",
        projectId: goal.projectId,
        runId,
        payload: { goalId, ...ledger },
      });
      return callId;
    })
    .immediate();
}
export function chargeCall(
  store: RuntimeStore,
  goalId: string,
  callId: string,
  reportedTokens?: number,
): void {
  store.db
    .transaction(() => {
      const ledger = readBudget(store, goalId);
      const call = ledger.calls.find((c) => c.callId === callId);
      if (!call || call.status !== "reserved") return;
      call.status = "charged";
      ledger.reservedTokens -= call.reserved;
      // No usage or failed retries never earn a refund. This is deliberately conservative.
      const reported =
        Number.isSafeInteger(reportedTokens) && reportedTokens! >= 0
          ? reportedTokens!
          : undefined;
      call.reportedTokens = reported;
      ledger.reportedTokens = (ledger.reportedTokens ?? 0) + (reported ?? 0);
      ledger.overshootTokens =
        (ledger.overshootTokens ?? 0) +
        Math.max(0, (reported ?? 0) - call.reserved);
      ledger.chargedTokens += Math.max(call.reserved, reported ?? 0);
      store.saveDocument("goal-budget", goalId, ledger);
    })
    .immediate();
}
export function recoverBudget(store: RuntimeStore, goalId: string): void {
  for (const call of readBudget(store, goalId).calls)
    chargeCall(store, goalId, call.callId);
}

/**
 * Enforce optional scientific compute budgets (`budget.computeRuns` and
 * `budget.computeCpuMs`) before launching a scientific compute/script call.
 */
export function assertComputeBudget(store: RuntimeStore, goalId: string): void {
  const goal = store.listGoals().find((item) => item.id === goalId);
  if (!goal) return;
  const ledger = readBudget(store, goalId);
  const usedRuns = ledger.computeRuns ?? 0;
  const usedCpuMs = ledger.computeCpuMs ?? 0;
  const sciCap =
    store.getDocument<{ computeRuns?: number; computeCpuMs?: number }>(
      "goal-sci-budget",
      goalId,
    ) ?? goal.sciBudget;
  if (
    typeof sciCap?.computeRuns === "number" &&
    sciCap.computeRuns > 0 &&
    usedRuns >= sciCap.computeRuns
  ) {
    throw new Error(
      `GOAL_COMPUTE_BUDGET_EXCEEDED: computeRuns (${usedRuns}/${sciCap.computeRuns}) reached`,
    );
  }
  if (
    typeof sciCap?.computeCpuMs === "number" &&
    sciCap.computeCpuMs > 0 &&
    usedCpuMs >= sciCap.computeCpuMs
  ) {
    throw new Error(
      `GOAL_COMPUTE_BUDGET_EXCEEDED: computeCpuMs (${usedCpuMs}/${sciCap.computeCpuMs}) reached`,
    );
  }
}

/** Record scientific compute execution count and elapsed wall/CPU ms on the Goal ledger. */
export function recordComputeUsage(
  store: RuntimeStore,
  goalId: string,
  runId: string,
  elapsedMs: number,
): GoalBudgetLedger {
  return store.db
    .transaction(() => {
      const goal = store.listGoals().find((item) => item.id === goalId);
      const ledger = readBudget(store, goalId);
      ledger.computeRuns = (ledger.computeRuns ?? 0) + 1;
      ledger.computeCpuMs =
        (ledger.computeCpuMs ?? 0) + Math.max(0, Math.round(elapsedMs));
      ledger.updatedAt = Date.now();
      store.saveDocument("goal-budget", goalId, ledger);
      if (goal) {
        store.emit({
          type: "goal.budget",
          projectId: goal.projectId,
          runId,
          payload: { goalId, ...ledger },
        });
      }
      return ledger;
    })
    .immediate();
}
export async function startBudgetProxy(
  store: RuntimeStore,
  goalId: string,
  runId: string,
  provider: ProviderConfig,
  signal: AbortSignal,
) {
  if (
    provider.protocol === "openai-codex" ||
    !provider.contextWindow ||
    provider.contextWindow < 1
  )
    throw new Error(
      "BUDGET_CAPABILITY_UNAVAILABLE: Goal execution requires a provider with a declared context token bound and proxyable protocol",
    );
  const contextBound = provider.contextWindow;
  const secret = crypto.randomBytes(24).toString("hex");
  const prefix = "/" + secret;
  let attempt = 1;
  const pending = new Set<Promise<void>>();
  const errors: unknown[] = [];
  const local = new AbortController();
  const requestSignal = AbortSignal.any([signal, local.signal]);
  const waitWritable = (response: http.ServerResponse) =>
    new Promise<void>((resolve, reject) => {
      if (response.destroyed) {
        reject(new Error("Budget response closed"));
        return;
      }
      const cleanup = () => {
        response.off("drain", ready);
        response.off("close", closed);
      };
      const ready = () => {
        cleanup();
        resolve();
      };
      const closed = () => {
        cleanup();
        reject(new Error("Budget response closed"));
      };
      response.once("drain", ready);
      response.once("close", closed);
    });
  const handle = async (
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ) => {
    let callId: string | undefined;
    let reportedTokens: number | undefined;
    let inputTokens = 0;
    let outputTokens = 0;
    let usageBuffer = "";
    const consumeUsage = (line: string) => {
      try {
        const parsed = JSON.parse(
          line.startsWith("data:") ? line.slice(5).trim() : line,
        );
        const usage = parsed.usage ?? parsed.message?.usage;
        if (!usage) return;
        if (Number.isSafeInteger(usage.total_tokens))
          reportedTokens = Math.max(reportedTokens ?? 0, usage.total_tokens);
        inputTokens = Math.max(
          inputTokens,
          Number(usage.input_tokens ?? usage.prompt_tokens ?? 0) +
            Number(usage.cache_read_input_tokens ?? 0) +
            Number(usage.cache_creation_input_tokens ?? 0),
        );
        outputTokens = Math.max(
          outputTokens,
          Number(usage.output_tokens ?? usage.completion_tokens ?? 0),
        );
        if (inputTokens || outputTokens)
          reportedTokens = Math.max(
            reportedTokens ?? 0,
            inputTokens + outputTokens,
          );
      } catch {
        /* SSE comments, partial frames and DONE carry no usage. */
      }
    };
    try {
      if (
        request.method !== "POST" ||
        !request.url?.startsWith(prefix + "/") ||
        signal.aborted
      ) {
        response.writeHead(403).end();
        return;
      }
      let body = "";
      for await (const chunk of request) {
        body += chunk.toString();
        if (Buffer.byteLength(body) > 16 * 1024 * 1024)
          throw new Error("Budget request exceeds frame limit");
      }
      const data = JSON.parse(body) as Record<string, unknown>;
      const output = assertGoalTokenAdmission(store, goalId, contextBound);
      if (provider.protocol === "openai-responses")
        data.max_output_tokens = output;
      else if (provider.protocol === "anthropic") data.max_tokens = output;
      else {
        data.max_completion_tokens = output;
        if ("max_tokens" in data) data.max_tokens = output;
      }
      callId = reserveCall(
        store,
        goalId,
        runId,
        contextBound + output,
        attempt > 1
          ? "retry"
          : store.getSession(store.getRun(runId)?.sessionId ?? "")
                ?.parentSessionId
            ? "subagent"
            : "main",
        String(attempt),
      );
      const suffix = request.url.slice(prefix.length);
      if (
        !/^\/(chat\/completions|responses|v1\/messages|messages)(\?.*)?$/.test(
          suffix,
        )
      )
        throw new Error("Unsupported budget proxy route");
      const base = provider.baseUrl.replace(/\/$/, "");
      const target =
        base +
        (base.endsWith("/v1") && suffix.startsWith("/v1/")
          ? suffix.slice(3)
          : suffix);
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      for (const key of [
        "authorization",
        "x-api-key",
        "anthropic-version",
        "anthropic-beta",
      ])
        if (typeof request.headers[key] === "string")
          headers[key] = request.headers[key] as string;
      const upstream = await fetch(target, {
        method: "POST",
        headers,
        body: JSON.stringify(data),
        signal: requestSignal,
        redirect: "error",
      });
      response.writeHead(upstream.status, {
        "content-type":
          upstream.headers.get("content-type") ?? "application/json",
      });
      if (upstream.body) {
        const reader = upstream.body.getReader();
        const decoder = new TextDecoder();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            usageBuffer += decoder.decode(value, { stream: true });
            let newline: number;
            while ((newline = usageBuffer.indexOf("\n")) >= 0) {
              consumeUsage(usageBuffer.slice(0, newline));
              usageBuffer = usageBuffer.slice(newline + 1);
            }
            if (usageBuffer.length > 1024 * 1024) usageBuffer = "";
            if (!response.write(value)) await waitWritable(response);
          }
          usageBuffer += decoder.decode();
          consumeUsage(usageBuffer);
        } finally {
          reader.releaseLock();
        }
      }
      response.end();
    } catch (error) {
      if (!response.destroyed && !response.writableEnded) {
        if (!response.headersSent)
          response.writeHead(429, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            error: {
              message: error instanceof Error ? error.message : String(error),
            },
          }),
        );
      }
    } finally {
      if (callId) chargeCall(store, goalId, callId, reportedTokens);
    }
  };
  const server = http.createServer((request, response) => {
    const task = handle(request, response);
    pending.add(task);
    void task.then(
      () => {
        pending.delete(task);
      },
      (error) => {
        pending.delete(task);
        errors.push(error);
      },
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Budget proxy did not bind loopback");
  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= new Promise<void>((resolve) => {
      local.abort();
      server.closeAllConnections();
      server.close(() => resolve());
    });
    return closing;
  };
  const onAbort = () => {
    void close();
  };
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) void close();
  return {
    baseUrl: "http://127.0.0.1:" + address.port + prefix,
    setAttempt: (value: number) => {
      attempt = value;
    },
    dispose: async () => {
      signal.removeEventListener("abort", onAbort);
      await close();
      while (pending.size) await Promise.allSettled([...pending]);
      if (errors.length)
        throw new AggregateError(errors, "Budget broker finalization failed");
    },
  };
}
