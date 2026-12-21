import crypto from "node:crypto";
import type { InteractionRequest, PlanVersion } from "../shared/contracts.js";
import type { RuntimeStore } from "./store.js";

type Publisher = (event: {
  type: string;
  projectId?: string;
  sessionId?: string;
  runId?: string;
  payload: Record<string, unknown>;
}) => void;
const services = new WeakMap<RuntimeStore, InteractionService>();
export function getInteractions(
  store: RuntimeStore,
  publish?: Publisher,
): InteractionService {
  let service = services.get(store);
  if (!service) {
    service = new InteractionService(
      store,
      publish ??
        ((event) => {
          store.emit(event);
        }),
    );
    services.set(store, service);
  }
  return service;
}
export class InteractionService {
  private readonly pending = new Map<
    string,
    (value: Record<string, unknown>) => void
  >();
  constructor(
    private readonly store: RuntimeStore,
    private readonly publish: (event: {
      type: string;
      projectId?: string;
      sessionId?: string;
      runId?: string;
      payload: Record<string, unknown>;
    }) => void,
  ) {}
  recover(): void {
    for (const request of this.list())
      if (request.status === "pending") {
        request.status = "interrupted";
        request.revision++;
        this.store.saveDocument("interaction", request.id, request);
      }
  }
  list(): InteractionRequest[] {
    return this.store.listDocuments<InteractionRequest>("interaction");
  }
  async request(
    sessionId: string,
    runId: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const session = this.store.getSession(sessionId);
    if (!session || signal.aborted) return { cancelled: true };
    const method = input.method;
    if (method !== "input" && method !== "select" && method !== "multiselect")
      return { cancelled: true, error: { code: "UNSUPPORTED_UI_METHOD" } };
    const request: InteractionRequest = {
      id: "interaction_" + crypto.randomUUID(),
      revision: 1,
      projectId: session.projectId,
      sessionId,
      runId,
      method,
      title: String(input.title ?? input.message ?? ""),
      options: Array.isArray(input.options)
        ? input.options.filter((s): s is string => typeof s === "string")
        : [],
      required: input.required !== false,
      status: "pending",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    };
    this.store.saveDocument("interaction", request.id, request);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel: (() => void) | undefined;
    try {
      return await new Promise<Record<string, unknown>>((resolve) => {
        this.pending.set(request.id, resolve);
        cancel = () => this.finish(request.id, "cancelled");
        signal.addEventListener("abort", cancel, { once: true });
        timer = setTimeout(
          () => this.finish(request.id, "expired"),
          30 * 60_000,
        );
        timer.unref();
        this.publish({
          type: "interaction.created",
          projectId: session.projectId,
          sessionId,
          runId,
          payload: { request },
        });
      });
    } finally {
      if (timer) clearTimeout(timer);
      if (cancel) signal.removeEventListener("abort", cancel);
      this.pending.delete(request.id);
    }
  }
  answer(
    id: string,
    expectedRevision: number,
    answer: unknown,
    cancelled = false,
  ): InteractionRequest {
    const request = this.store.getDocument<InteractionRequest>(
      "interaction",
      id,
    );
    if (!request) throw new Error("Interaction not found");
    if (request.status !== "pending" || request.revision !== expectedRevision)
      throw new Error("INTERACTION_CONFLICT");
    const run = this.store.getRun(request.runId);
    if (
      !this.pending.has(id) ||
      !run ||
      !["running", "waiting", "queued"].includes(run.status)
    ) {
      this.finish(id, "interrupted");
      throw new Error("Interaction execution is no longer active");
    }
    if (Date.now() >= Date.parse(request.expiresAt)) {
      this.finish(id, "expired");
      throw new Error("Interaction expired");
    }
    if (!cancelled) {
      const valid =
        request.method === "input"
          ? typeof answer === "string" &&
            answer.length <= 100_000 &&
            (!request.required || answer.trim().length > 0)
          : request.method === "select"
            ? typeof answer === "string" && request.options.includes(answer)
            : Array.isArray(answer) &&
              (!request.required || answer.length > 0) &&
              answer.every(
                (s) => typeof s === "string" && request.options.includes(s),
              ) &&
              new Set(answer).size === answer.length;
      if (!valid) throw new Error("Invalid interaction answer");
      request.answer = answer as string | string[];
    }
    this.finish(id, cancelled ? "cancelled" : "answered", request.answer);
    return this.store.getDocument<InteractionRequest>("interaction", id)!;
  }
  private finish(
    id: string,
    status: InteractionRequest["status"],
    answer?: string | string[],
  ): void {
    const request = this.store.getDocument<InteractionRequest>(
      "interaction",
      id,
    );
    if (!request || request.status !== "pending") return;
    request.status = status;
    request.revision++;
    request.answer = answer;
    this.store.saveDocument("interaction", id, request);
    this.pending.get(id)?.(
      status === "answered"
        ? { value: answer, selected: answer, answer }
        : { cancelled: true, reason: status },
    );
    this.pending.delete(id);
    this.publish({
      type: "interaction.resolved",
      projectId: request.projectId,
      sessionId: request.sessionId,
      runId: request.runId,
      payload: { request },
    });
  }
  getPlan(id: string): PlanVersion | undefined {
    return this.store.getDocument<PlanVersion>("plan", id);
  }
  latestPlan(sessionId: string): PlanVersion | undefined {
    const id = this.store.getDocument<string>("session-plan", sessionId);
    return id ? this.getPlan(id) : undefined;
  }
  proposePlan(
    sessionId: string,
    text: string,
    id = "plan_" + sessionId,
  ): PlanVersion {
    const session = this.store.getSession(sessionId);
    if (!session || !text.trim() || text.length > 500_000)
      throw new Error("Plan requires a session and bounded nonempty text");
    const previous = this.getPlan(id);
    if (previous && previous.sessionId !== sessionId)
      throw new Error("Plan belongs to another session");
    const plan: PlanVersion = {
      id,
      projectId: session.projectId,
      sessionId,
      version: (previous?.version ?? 0) + 1,
      text,
      digest: crypto.createHash("sha256").update(text).digest("hex"),
      status: "proposed",
    };
    this.store.saveDocument("plan", id, plan);
    this.store.saveDocument("session-plan", sessionId, id);
    this.publish({
      type: "plan.proposed",
      projectId: plan.projectId,
      sessionId,
      payload: { plan },
    });
    return plan;
  }
  decidePlan(
    id: string,
    version: number,
    digest: string,
    approved: boolean,
    actor: string,
  ): PlanVersion {
    const plan = this.getPlan(id);
    // An approval can be withdrawn until the plan is carried out.
    const open =
      plan?.status === "proposed" || (plan?.status === "approved" && !approved);
    if (
      !plan ||
      plan.version !== version ||
      plan.digest !== digest ||
      !open ||
      !actor.trim()
    )
      throw new Error(
        "PLAN_CONFLICT: decision requires current proposed version and actor",
      );
    plan.status = approved ? "approved" : "rejected";
    plan.actor = actor;
    plan.decidedAt = new Date().toISOString();
    this.store.saveDocument("plan", id, plan);
    this.publish({
      type: "plan.decided",
      projectId: plan.projectId,
      sessionId: plan.sessionId,
      payload: { plan },
    });
    return plan;
  }
  consumePlan(
    id: string,
    sessionId: string,
    version: number,
    digest: string,
  ): PlanVersion {
    const plan = this.approvedPlan(id, sessionId, version, digest);
    plan.status = "consumed";
    this.store.saveDocument("plan", id, plan);
    return plan;
  }

  /** The plan that the user has approved in this version; anything else is refused. */
  approvedPlan(
    id: string,
    sessionId: string,
    version: number,
    digest: string,
  ): PlanVersion {
    const plan = this.getPlan(id);
    if (
      !plan ||
      plan.sessionId !== sessionId ||
      plan.version !== version ||
      plan.digest !== digest ||
      plan.status !== "approved"
    )
      throw new Error("PLAN_NOT_APPROVED: current version must be approved");
    return plan;
  }
}
