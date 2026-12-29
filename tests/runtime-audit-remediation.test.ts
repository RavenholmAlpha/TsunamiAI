import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import {
  AgentEngine,
  extractEngineUsage,
  toRunEndedUsage,
} from "../src/runtime/agent-engine.js";
import { buildPermissionExtension } from "../src/runtime/engine-adapter.js";
import { resolveExecutionConfig } from "../src/runtime/execution-config.js";
import { GitService } from "../src/runtime/git.js";
import { sessionGoalId } from "../src/runtime/goal-budget.js";
import { evaluateGoalSwarmCrossover } from "../src/runtime/goal-controller.js";
import { isHostMethod, RuntimeHost } from "../src/runtime/host.js";
import { MultiAgentCoordinator } from "../src/runtime/multi-agent.js";
import { ProviderRegistry } from "../src/runtime/providers.js";
import { SCI_MUTATION_RISKS } from "../src/runtime/sci/sci-policy.js";
import {
  compileSolveReportToHtml,
  exportSolveReportHtml,
} from "../src/runtime/sci/sci-report-compiler.js";
import {
  createGroundedSolveReport,
  loadHydratedRun,
} from "../src/runtime/sci/sci-report-store.js";
import { SciRuntimeManager } from "../src/runtime/sci/sci-runtime.js";
import { readSourceFile } from "../src/runtime/sci/sci-source-file.js";
import { createSciToolProvider } from "../src/runtime/sci/sci-tools.js";
import { SecretStore } from "../src/runtime/secrets.js";
import { SkillsManager } from "../src/runtime/skills.js";
import { RuntimeStore } from "../src/runtime/store.js";
import { SubagentService } from "../src/runtime/subagent-service.js";
import { createSubagentToolProvider } from "../src/runtime/subagent-tools.js";
import { VaultAdapter } from "../src/runtime/vault-adapter.js";
import type { AitlBlackboardSnapshot } from "../src/shared/aitl-contracts.js";
import { approvalRisk } from "../src/shared/approval-risk.js";
import type {
  ProviderConfig,
  RunEvent,
  SendMessageResult,
} from "../src/shared/contracts.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), prefix)),
  );
  cleanups.push(() =>
    fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }),
  );
  return dir;
}

describe("Runtime audit remediation", () => {
  it("P0-1: enforces sci-embedding: namespace in sciProfileAdd and resolveEmbeddingApiKey", async () => {
    const root = await makeTempDir("tsunami-p0-1-");
    const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
    const client = new HostClient(host.dataDir);
    await host.start();
    cleanups.push(async () => {
      client.close();
      await host.stop();
    });
    const project = host.store.createProject({ rootPath: root });

    await expect(
      client.request("sciProfileAdd", {
        projectId: project.id,
        profile: {
          profile_id: "stolen",
          provider: "openai_compatible",
          credential_ref: "provider:openai",
        },
      }),
    ).rejects.toThrow(/sci-embedding:/);

    await expect(
      client.request("sciProfileAdd", {
        projectId: project.id,
        profile: {
          profile_id: "stolen-oauth",
          provider: "openai_compatible",
          credential_ref: "oauth:codex",
        },
      }),
    ).rejects.toThrow(/sci-embedding:/);

    const internal = host as unknown as {
      secrets: SecretStore;
      sci: { call: ReturnType<typeof vi.fn> };
      resolveEmbeddingApiKey(
        projectRoot: string,
        profileId?: string,
      ): Promise<string | undefined>;
    };
    await internal.secrets.set("provider:openai", "sk-secret-llm-key");
    await internal.secrets.set("sci-embedding:ok-profile", "emb-secret-key");
    vi.spyOn(internal.sci, "call").mockResolvedValue({
      profiles: [
        { profile_id: "evil", credential_ref: "provider:openai" },
        { profile_id: "good", credential_ref: "sci-embedding:ok-profile" },
      ],
    });

    expect(await internal.resolveEmbeddingApiKey(root, "evil")).toBeUndefined();
    expect(await internal.resolveEmbeddingApiKey(root, "good")).toBe(
      "emb-secret-key",
    );
  });

  it("P0-2: rejects targetPath in sciReportExportHtml RPC and enforces containment in exportSolveReportHtml", async () => {
    const root = await makeTempDir("tsunami-p0-2-");
    const projectRoot = path.join(root, "project");
    await fs.mkdir(projectRoot);
    const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
    const client = new HostClient(host.dataDir);
    await host.start();
    cleanups.push(async () => {
      client.close();
      await host.stop();
    });
    const project = host.store.createProject({ rootPath: projectRoot });
    const report = createGroundedSolveReport({
      projectRoot,
      projectId: project.id,
      sessionId: "sess_1",
      runId: "run_1",
      prompt: "Solve $x^2 = 1$",
    });

    await expect(
      client.request("sciReportExportHtml", {
        projectId: project.id,
        reportId: report.reportId,
        targetPath: path.join(root, "escape.html"),
      }),
    ).rejects.toThrow(/targetPath/);

    expect(() =>
      exportSolveReportHtml(projectRoot, report, {
        targetPath: path.join(root, "escape.html"),
      }),
    ).toThrow(/report directory/i);

    expect(() =>
      exportSolveReportHtml(projectRoot, report, {
        targetPath: "evil.txt",
      }),
    ).toThrow(/\.html/i);
  });

  it("P0-3: blocks sci_run_script, mutating sci_*, external mcp_*, and vault mutations in checkAitlGuardSync", async () => {
    const root = await makeTempDir("tsunami-p0-3-");
    const file = path.join(root, "perm.mjs");
    await fs.writeFile(
      file,
      buildPermissionExtension({
        projectRoot: root,
        permissionMode: "yolo",
        includeCompatibilityTools: false,
        mutatingVaultTools: ["vault_commit"],
        aitlGuard: {
          runId: "r1",
          teamId: "t1",
          taskId: "k1",
          attempt: 1,
          tier: 2,
          role: "worker",
          isolation: "leased",
          allowPaths: ["src/**"],
          sharedManifests: ["src/index.ts"],
          caseInsensitive: true,
        },
      }),
      "utf8",
    );
    const mod = (await import(pathToFileURL(file).href)) as {
      decision: (event: { toolName: string; input: unknown }) => unknown;
      checkAitlGuardSync: (current: unknown) => {
        block?: boolean;
        reason?: string;
      };
    };

    for (const toolName of [
      "sci_run_script",
      "sci_ingest",
      "sci_radar_scan",
      "sci_card_extract",
      "sci_card_add",
      "mcp_shell_exec",
      "vault_commit",
    ]) {
      const verdict = mod.checkAitlGuardSync(
        mod.decision({ toolName, input: {} }),
      );
      expect(verdict?.block, toolName).toBe(true);
      expect(verdict?.reason, toolName).toContain("AITL_L0_LEASE_DENIED");
    }

    // Read-only sci_* and sci_compute remain permitted for workers
    expect(
      mod.checkAitlGuardSync(
        mod.decision({ toolName: "sci_compute", input: {} }),
      ),
    ).toBeUndefined();
    expect(
      mod.checkAitlGuardSync(
        mod.decision({ toolName: "sci_search", input: {} }),
      ),
    ).toBeUndefined();
  });

  it("P0-9 & YOLO Breakpoint 1: fresh parentSession without parentRun inherits project permissionMode instead of ask", async () => {
    const root = await makeTempDir("tsunami-p0-9-");
    const store = new RuntimeStore(path.join(root, "data"));
    cleanups.push(async () => store.close());
    const project = store.createProject({
      rootPath: root,
      permissionMode: "yolo",
    });
    const freshParent = store.createSession(project.id, "fresh-swarm-root");

    const resolved = resolveExecutionConfig(store, project.id, {
      parentSessionId: freshParent.id,
      permissionMode: "yolo",
    });
    expect(resolved.permissionMode).toBe("yolo");

    // Once parent has an actual "ask" run, child is still strictly bounded to "ask".
    const parentRun = store.createRun(freshParent.id);
    store.setRunConfig(parentRun.id, {
      mode: "execute",
      permissionMode: "ask",
      effectiveConfig: resolveExecutionConfig(store, project.id, {
        permissionMode: "ask",
      }),
    });
    const bounded = resolveExecutionConfig(store, project.id, {
      parentSessionId: freshParent.id,
      permissionMode: "yolo",
    });
    expect(bounded.permissionMode).toBe("ask");
  });

  it("YOLO Breakpoints 3 & 5: dynamic mid-run YOLO auto-approves pending/subsequent approvals and bypasses PLAN_APPROVAL_REQUIRED", async () => {
    const root = await makeTempDir("tsunami-yolo-dyn-");
    const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
    const client = new HostClient(host.dataDir);
    await host.start();
    cleanups.push(async () => {
      client.close();
      await host.stop();
    });
    const events: RunEvent[] = [];
    client.onEvent((ev) => events.push(ev));
    await client.connect();

    const project = host.store.createProject({
      rootPath: root,
      permissionMode: "ask",
    });
    const session = host.store.createSession(project.id, "dynamic-yolo");
    const run = host.store.createRun(session.id);
    host.store.setRunConfig(run.id, {
      mode: "execute",
      permissionMode: "ask",
      effectiveConfig: resolveExecutionConfig(host.store, project.id, {
        permissionMode: "ask",
      }),
    });

    const internal = host as unknown as {
      requestApproval(input: {
        runId: string;
        sessionId: string;
        tool: string;
        args: Record<string, unknown>;
        risk: string;
      }): Promise<boolean>;
    };

    const pendingDecision = internal.requestApproval({
      runId: run.id,
      sessionId: session.id,
      tool: "write",
      args: { path: "a.txt" },
      risk: "This writes a file in the project.",
    });
    expect(host.store.listPendingApprovals()).toHaveLength(1);

    // Switching project to YOLO mid-run immediately resolves the pending approval!
    await client.request("setProjectPermission", {
      projectId: project.id,
      permissionMode: "yolo",
    });
    expect(await pendingDecision).toBe(true);
    expect(host.store.listPendingApprovals()).toHaveLength(0);

    // Subsequent approval requests in the same run also auto-approve with approval.auto.
    const nextDecision = await internal.requestApproval({
      runId: run.id,
      sessionId: session.id,
      tool: "bash",
      args: { command: "rm -rf tmp" },
      risk: "The command may have destructive or external side effects.",
    });
    expect(nextDecision).toBe(true);
    await expect
      .poll(
        () =>
          events.filter(
            (ev) =>
              ev.type === "approval.auto" &&
              ev.payload.rule === "permissionMode:yolo",
          ).length,
      )
      .toBeGreaterThanOrEqual(2);

    // Plan bypass check in YOLO vs ask mode:
    host.store.updateRun(run.id, "succeeded");
    await client.request("proposePlan", {
      sessionId: session.id,
      text: "Step 1: do the thing",
    });
    await expect(
      client.request("sendMessage", {
        sessionId: session.id,
        prompt: "Go ahead",
        mode: "execute",
        permissionMode: "ask",
      }),
    ).rejects.toThrow(/PLAN_APPROVAL_REQUIRED/);

    // In YOLO mode, pending plan is auto-approved and consumed rather than throwing PLAN_APPROVAL_REQUIRED.
    await client.request("saveProvider", {
      id: "dummy",
      name: "Dummy",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:1/v1",
      modelId: "dummy",
      apiKey: "dummy",
    });
    const started = (await client.request("sendMessage", {
      sessionId: session.id,
      prompt: "Go ahead now",
      mode: "execute",
      permissionMode: "yolo",
      providerId: "dummy",
    })) as { runId: string };
    expect(started.runId).toBeTruthy();
    const plan = (await client.request("getPlan", {
      planId: `plan_${session.id}`,
    })) as { status: string; actor?: string };
    expect(plan.status).toBe("consumed");
    expect(plan.actor).toBe("yolo");
    await client.request("abortRun", { runId: started.runId });
  });

  it("YOLO Breakpoint 4 & P2-5: subagent-tools bypasses approval in yolo and hides/blocks aitl-* roles", async () => {
    const approvals: string[] = [];
    const cancelled: unknown[] = [];
    const service = {
      roles: () => [
        { name: "explore", description: "Read-only" },
        { name: "aitl-worker", description: "Internal worker" },
        { name: "aitl-chief", description: "Internal chief" },
      ],
      get: () => ({
        id: "a1",
        parentSessionId: "s1",
        runId: "r1",
        worktreePath: "/wt",
        branch: "b1",
      }),
      merge: async (
        _parent: string,
        _id: string,
        approve: () => Promise<boolean>,
      ) => ({ merged: await approve() }),
      cancel: async (...args: unknown[]) => {
        cancelled.push(args);
        return { id: "a1", discarded: true };
      },
    } as unknown as SubagentService;

    const yoloTools = createSubagentToolProvider(
      service,
      { sessionId: "s1", permissionMode: "yolo" },
      "/repo",
      async (req) => {
        approvals.push(req.tool);
        return false;
      },
    );

    const agentDecl = (await yoloTools.listTools()).find(
      (t) => t.name === "agent",
    );
    expect(agentDecl?.description).toContain("explore");
    expect(agentDecl?.description).not.toContain("aitl-worker");
    expect(agentDecl?.description).not.toContain("aitl-chief");

    await expect(
      yoloTools.callTool("agent", {
        description: "try aitl",
        prompt: "hi",
        subagent_type: "aitl-worker",
      }),
    ).rejects.toThrow(/reserved for AITL/i);

    expect(await yoloTools.callTool("merge_agent", { id: "a1" })).toMatchObject(
      { structuredContent: { merged: true } },
    );
    expect(
      await yoloTools.callTool("cancel_agent", { id: "a1", discard: true }),
    ).toMatchObject({ structuredContent: { discarded: true } });
    expect(approvals).toEqual([]);
    expect(cancelled).toEqual([["s1", "a1", true]]);
  });

  it("P0-3 & P2-11: SubagentService preserves overrides in continueRun, blocks unguarded aitl-*, and recovers dependencyContext", async () => {
    const root = await makeTempDir("tsunami-subagent-p03-");
    const dataDir = path.join(root, "data");
    const store = new RuntimeStore(dataDir);
    const vault = new VaultAdapter(dataDir);
    cleanups.push(async () => {
      store.close();
      vault.close();
    });
    const project = store.createProject({
      rootPath: root,
      permissionMode: "yolo",
    });
    const parentSession = store.createSession(project.id, "parent");
    const coordinator = new MultiAgentCoordinator(
      store,
      new SecretStore(dataDir),
      vault,
      new SkillsManager(store, dataDir),
      dataDir,
      () => undefined,
    );

    const startCalls: Array<{ overrides: Record<string, unknown> }> = [];
    const runs = {
      start: (
        sessionId: string,
        _prompt: string,
        _perm: unknown,
        overrides: Record<string, unknown>,
      ) => {
        startCalls.push({ overrides });
        const run = store.createRun(sessionId);
        store.addMessage(sessionId, "assistant", "dep-answer");
        store.updateRun(run.id, "succeeded");
        return { runId: run.id };
      },
      abort: async () => undefined,
    };

    const service1 = new SubagentService({
      store,
      dataDir,
      coordinator,
      runs: runs as never,
      emit: () => undefined,
      limits: { pollIntervalMs: 5 },
    });

    // Unguarded aitl-* spawn is rejected
    await expect(
      service1.spawn(
        { sessionId: parentSession.id, permissionMode: "yolo" },
        { description: "bad", prompt: "p", subagent_type: "aitl-worker" },
      ),
    ).rejects.toThrow(/aitlGuard/i);

    // Guarded spawn + continueRun preserves aitlGuard and cwdOverride
    const guard = {
      runId: "r_aitl",
      teamId: "t1",
      taskId: "task1",
      attempt: 1,
      tier: 2 as const,
      role: "worker" as const,
      isolation: "leased" as const,
      allowPaths: ["src/**"],
      sharedManifests: [],
      caseInsensitive: true,
    };
    const spawned = await service1.spawn(
      { sessionId: parentSession.id, permissionMode: "yolo" },
      {
        description: "worker",
        prompt: "first",
        subagent_type: "aitl-worker",
        overrides: { aitlGuard: guard, cwdOverride: root },
      },
    );
    await service1.sendMessage(parentSession.id, spawned.id, "follow-up");
    expect(startCalls).toHaveLength(2);
    expect(startCalls[1]?.overrides.aitlGuard).toEqual(guard);
    expect(startCalls[1]?.overrides.cwdOverride).toBe(root);

    // After Host restart (new SubagentService with empty completions map), dependencyContext falls back to readResult()
    const service2 = new SubagentService({
      store,
      dataDir,
      coordinator,
      runs: runs as never,
      emit: () => undefined,
      limits: { pollIntervalMs: 5 },
    });
    service2.recover(() => undefined);
    const dependent = await service2.spawn(
      { sessionId: parentSession.id, permissionMode: "yolo" },
      {
        description: "after-restart",
        prompt: "use dep",
        subagent_type: "explore",
        depends_on: [spawned.id],
      },
    );
    expect(dependent.status).toBe("succeeded");
  });

  it("P1-12: SciRuntimeManager rejects cleanly without crashing when Python executable is invalid", async () => {
    const root = await makeTempDir("tsunami-p1-12-");
    // A directory exists on disk (passes existsSync in resolveSciPython) but cannot be spawned,
    // exercising the child.pid === undefined early-return path without unhandled stdin errors.
    const invalidExec = path.join(root, "not-an-executable-dir");
    await fs.mkdir(invalidExec);
    const manager = new SciRuntimeManager();
    manager.setCustomPythonPath(invalidExec);
    await expect(
      manager.call("kb_stats", {}, { timeoutMs: 5_000 }),
    ).rejects.toThrow(/Failed to launch|ENOENT|EACCES|EPERM|EISDIR/i);
    await manager.stop();
  });

  it("P1-16 & P2-10: sci_ingest forwards allowed_external_roots and embedding api_key, with accurate risk text", async () => {
    const root = await makeTempDir("tsunami-p1-16-");
    const extRoot = await makeTempDir("tsunami-ext-lit-");
    const calls: Array<{ method: string; params: Record<string, unknown> }> =
      [];
    const fakeSci = {
      call: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        return { ok: true, document_id: "doc_1" };
      },
    } as unknown as SciRuntimeManager;

    const provider = createSciToolProvider(fakeSci, {
      projectId: "p1",
      projectRoot: root,
      globalKbRoot: path.join(root, "global-kb"),
      sessionId: "s1",
      runId: "r1",
      tier: "full",
      externalLiteratureRoots: [extRoot],
      defaultEmbeddingProfile: "prof_1",
      resolveEmbeddingApiKey: async (id) =>
        id === "prof_1" ? "secret-emb-key" : undefined,
    });

    await provider.callTool("sci_ingest", { source: "paper.pdf" });
    await provider.callTool("sci_route", { query: "hamiltonian" });
    await provider.callTool("sci_search", { query: "lagrangian" });

    expect(calls[0]?.method).toBe("ingest");
    expect(calls[0]?.params.allowed_external_roots).toEqual([root, extRoot]);
    expect(calls[0]?.params.api_key).toBe("secret-emb-key");
    expect(calls[1]?.params.api_key).toBe("secret-emb-key");
    expect(calls[2]?.params.api_key).toBe("secret-emb-key");

    expect(SCI_MUTATION_RISKS.sci_ingest).toContain("authorized external");
    expect(approvalRisk(SCI_MUTATION_RISKS.sci_ingest, "zh-CN")).toContain(
      "已授权",
    );
  });

  it("P0-10 & P1-17: AgentEngine invokes onRunEnded on failure and cleans up controllers/toolStarts", async () => {
    const root = await makeTempDir("tsunami-p0-10-");
    const dataDir = path.join(root, "data");
    const store = new RuntimeStore(dataDir);
    const vault = new VaultAdapter(dataDir);
    cleanups.push(async () => {
      store.close();
      vault.close();
    });
    const project = store.createProject({
      rootPath: root,
      permissionMode: "yolo",
    });
    const session = store.createSession(project.id, "fail-test");
    const engine = new AgentEngine(
      store,
      new SecretStore(dataDir),
      vault,
      new SkillsManager(store, dataDir),
      async () => false,
      () => undefined,
      dataDir,
    );

    const ended: Array<{ status: string; error?: string }> = [];
    const run = engine.start(
      session.id,
      "hello",
      "execute",
      "yolo",
      undefined,
      undefined,
      {
        onRunEnded: (ev) => ended.push({ status: ev.status, error: ev.error }),
      },
    );
    await engine.settled();

    expect(ended).toHaveLength(1);
    expect(ended[0]?.status).toBe("failed");
    expect(ended[0]?.error).toMatch(/No model configured/i);
    const internals = engine as unknown as {
      controllers: Map<string, unknown>;
      adapters: Map<string, unknown>;
      runOverrides: Map<string, unknown>;
    };
    expect(internals.controllers.has(run.id)).toBe(false);
    expect(internals.adapters.has(run.id)).toBe(false);
    expect(internals.runOverrides.has(run.id)).toBe(false);
  });

  it("P1-19: ProviderRegistry merges openai-responses item_id/call_id, preserves anthropic inputTokens, and unifies auth headers", async () => {
    const seenHeaders: Array<{
      url: string;
      headers: http.IncomingHttpHeaders;
    }> = [];
    const server = http.createServer((req, res) => {
      seenHeaders.push({ url: req.url ?? "", headers: req.headers });
      req.resume();
      req.on("end", () => {
        if (req.url === "/v1/models") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              data: [{ id: "claude-test", display_name: "Claude Test" }],
              has_more: false,
            }),
          );
          return;
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        if (req.url === "/v1/responses") {
          res.write(
            `data: ${JSON.stringify({ type: "response.output_item.added", item: { type: "function_call", id: "fc_item_99", call_id: "call_real_42", name: "sci_compute", arguments: "" } })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({ type: "response.function_call_arguments.delta", item_id: "fc_item_99", delta: '{"expr":' })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({ type: "response.function_call_arguments.delta", item_id: "fc_item_99", delta: '"x+1"}' })}\n\n`,
          );
        } else if (req.url === "/v1/messages") {
          res.write(
            `data: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 120, cache_read_input_tokens: 30 } } })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "ok" } })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({ type: "message_delta", usage: { output_tokens: 45 } })}\n\n`,
          );
        }
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    cleanups.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}/v1`;
    const root = await makeTempDir("tsunami-p1-19-");
    const secrets = new SecretStore(root);
    const registry = new ProviderRegistry(secrets);

    // 1. openai-responses merges call_id and item_id into a single ToolCall
    const respResult = await registry.complete(
      {
        id: "r",
        name: "R",
        protocol: "openai-responses",
        baseUrl,
        modelId: "gpt-test",
        hasCredential: false,
        capabilities: {
          tools: true,
          images: false,
          reasoning: false,
          parallelTools: true,
        },
        enabled: true,
        updatedAt: new Date().toISOString(),
      } as ProviderConfig,
      [{ role: "user", content: "hi" }],
      [],
      new AbortController().signal,
      () => undefined,
    );
    expect(respResult.toolCalls).toEqual([
      { id: "call_real_42", name: "sci_compute", arguments: '{"expr":"x+1"}' },
    ]);

    // 2. anthropic preserves inputTokens & cachedTokens across message_delta
    await secrets.set("provider:ant-oauth", "sk-ant-oat01-token");
    const antResult = await registry.complete(
      {
        id: "a",
        name: "A",
        protocol: "anthropic",
        baseUrl,
        modelId: "claude-test",
        credentialRef: "provider:ant-oauth",
        hasCredential: true,
        capabilities: {
          tools: true,
          images: false,
          reasoning: false,
          parallelTools: true,
        },
        enabled: true,
        updatedAt: new Date().toISOString(),
      } as ProviderConfig,
      [{ role: "user", content: "hi" }],
      [],
      new AbortController().signal,
      () => undefined,
    );
    expect(antResult.usage).toEqual({
      inputTokens: 120,
      outputTokens: 45,
      totalTokens: 165,
      cachedTokens: 30,
    });

    // 3. listModels uses the same Anthropic OAuth Bearer header as complete()
    await registry.listModels("anthropic", baseUrl, "sk-ant-oat01-token");
    const modelsReq = seenHeaders.find((h) => h.url === "/v1/models");
    const msgReq = seenHeaders.find((h) => h.url === "/v1/messages");
    expect(modelsReq?.headers.authorization).toBe("Bearer sk-ant-oat01-token");
    expect(msgReq?.headers.authorization).toBe("Bearer sk-ant-oat01-token");
  });

  it("P1-15, P1-27, P2-14, P3-6: localizes HTML export to en-US, sets chartsReady, escapes heatmap labels, and blocks non-image/outside files", async () => {
    const root = await makeTempDir("tsunami-p1-27-");
    const projectRoot = path.join(root, "project");
    await fs.mkdir(path.join(projectRoot, "runs"), { recursive: true });
    await fs.writeFile(path.join(root, "secret.txt"), "TOP_SECRET", "utf8");
    await fs.writeFile(
      path.join(projectRoot, "runs", "not-image.txt"),
      "SECRET_IN_PROJECT",
      "utf8",
    );
    await fs.writeFile(
      path.join(projectRoot, "runs", "escape_run.json"),
      JSON.stringify({
        task: { code: "exec(open('../secret.txt').read())" },
        result: { status: "success" },
      }),
      "utf8",
    );
    const hydrated = loadHydratedRun(projectRoot, "escape_run");
    expect(hydrated?.code).not.toContain("TOP_SECRET");

    const report = createGroundedSolveReport({
      projectRoot,
      projectId: "p1",
      sessionId: "s1",
      runId: "r1",
      prompt: "Compute limit",
    });
    report.steps.push({
      stepId: "step-1",
      title: "Plot check",
      methodChoiceReason: "Verify plot export handling.",
      derivationMarkdown: "Checking static image path validation.",
      derivationStatus: "supported_under_assumptions",
      originKind: "ai_draft",
      equations: [],
      figures: [
        {
          figureId: "f1",
          title: "Bad image ext",
          staticImagePath: "runs/not-image.txt",
        },
      ],
    });
    const html = compileSolveReportToHtml(projectRoot, report, {
      language: "en-US",
      defaultTheme: "dark",
    });
    expect(html).toContain('<html lang="en" data-theme="dark">');
    expect(html).toContain("Toggle Theme");
    expect(html).toContain("Print PDF");
    expect(html).toContain("dataset.chartsReady = '1'");
    expect(html).toContain("URL.revokeObjectURL");
    expect(html).toContain("asText(xs[p.value[0]])");
    expect(html).not.toContain("SECRET_IN_PROJECT");
    expect(html).not.toContain(
      Buffer.from("SECRET_IN_PROJECT").toString("base64"),
    );
    expect(html).not.toContain("问题目标、已知条件与符号约定");
  });

  it("P2-9: readSourceFile chunks large UTF-8 text files losslessly on codepoint boundaries", async () => {
    const root = await makeTempDir("tsunami-p2-9-");
    const unit = "物理推导 Formula αβγ — ";
    const fullText = unit.repeat(95_000); // > 2.2 MiB in UTF-8
    await fs.writeFile(path.join(root, "big.tex"), fullText, "utf8");

    let offset = 0;
    let combined = "";
    let chunks = 0;
    while (true) {
      const part = await readSourceFile(
        [{ scope: "project", root }],
        "big.tex",
        offset,
      );
      expect(part.mime_type).toBe("text/plain");
      combined += part.text ?? "";
      chunks += 1;
      if (part.next_offset === undefined) break;
      offset = part.next_offset;
    }
    expect(chunks).toBeGreaterThanOrEqual(2);
    expect(combined).toBe(fullText);
  });

  it("P1-25 & P3-7: allows sciDeleteDocument/sciDeleteMethodCard and validates params", async () => {
    expect(isHostMethod("sciDeleteDocument")).toBe(true);
    expect(isHostMethod("sciDeleteMethodCard")).toBe(true);

    const root = await makeTempDir("tsunami-p1-25-");
    const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
    const client = new HostClient(host.dataDir);
    await host.start();
    cleanups.push(async () => {
      client.close();
      await host.stop();
    });

    await expect(
      client.request("sciDeleteDocument", { documentId: "../bad" }),
    ).rejects.toThrow(/Invalid parameter/);
    await expect(
      client.request("sciDeleteMethodCard", { cardId: "../bad" }),
    ).rejects.toThrow(/Invalid parameter/);
    await expect(
      client.request("gitDiff", { filePath: "bad\u0000name" }),
    ).rejects.toThrow(/Invalid parameter/);
  });

  it("AITL Parity Gap 2: mergeAitlTeamWorktree commits & merges cleanly and preserves worktree on conflict", async () => {
    const root = await makeTempDir("tsunami-aitl-wt-merge-");
    const repoDir = path.join(root, "repo");
    await fs.mkdir(repoDir, { recursive: true });
    const git = new GitService();
    const env = {
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
    expect((await git.run(repoDir, ["init", "-b", "main"])).ok).toBe(true);
    await fs.writeFile(path.join(repoDir, "shared.txt"), "base-line\n", "utf8");
    expect((await git.run(repoDir, ["add", "."])).ok).toBe(true);
    expect(
      (await git.run(repoDir, ["commit", "-qm", "initial"], 60_000, env)).ok,
    ).toBe(true);

    const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
    await host.start();
    cleanups.push(() => host.stop());

    // 1. Clean team worktree merge with dirty untracked file
    const wtAlpha = path.join(root, "wt-alpha");
    await git.createWorktree(repoDir, wtAlpha, "aitl/team-alpha");
    await fs.writeFile(
      path.join(wtAlpha, "alpha.ts"),
      "export const alpha = 1;\n",
      "utf8",
    );
    const merged = await host.mergeAitlTeamWorktree({
      projectRoot: repoDir,
      worktreePath: wtAlpha,
      branch: "aitl/team-alpha",
      teamId: "alpha",
      runId: "aitl_merge_ok",
    });
    expect(merged.merged).toBe(true);
    expect(merged.commitSha).toMatch(/^[a-f0-9]{40}$/);
    expect(await fs.readFile(path.join(repoDir, "alpha.ts"), "utf8")).toContain(
      "alpha = 1",
    );

    // 2. Conflicting merge aborts cleanly and preserves team worktree
    const wtBeta = path.join(root, "wt-beta");
    await git.createWorktree(repoDir, wtBeta, "aitl/team-beta");
    await fs.writeFile(path.join(wtBeta, "shared.txt"), "team-beta-edit\n");
    await fs.writeFile(path.join(repoDir, "shared.txt"), "main-branch-edit\n");
    expect((await git.run(repoDir, ["add", "shared.txt"])).ok).toBe(true);
    expect(
      (await git.run(repoDir, ["commit", "-qm", "main edit"], 60_000, env)).ok,
    ).toBe(true);

    const conflicted = await host.mergeAitlTeamWorktree({
      projectRoot: repoDir,
      worktreePath: wtBeta,
      branch: "aitl/team-beta",
      teamId: "beta",
      runId: "aitl_merge_conflict",
    });
    expect(conflicted.merged).toBe(false);
    expect(conflicted.conflict).toBe(true);
    expect(conflicted.reason).toMatch(/conflict/i);
    // Main repo is clean (merge aborted) and team worktree is preserved
    expect(await git.isClean(repoDir)).toBe(true);
    expect(await fs.readFile(path.join(wtBeta, "shared.txt"), "utf8")).toBe(
      "team-beta-edit\n",
    );
  });

  it("AITL Parity Layered Routing: explicit per-tier providerId overrides parent providerId while preserving fallback", async () => {
    const root = await makeTempDir("tsunami-aitl-routing-");
    const store = new RuntimeStore(path.join(root, "data"));
    cleanups.push(async () => store.close());
    const project = store.createProject({
      rootPath: root,
      permissionMode: "yolo",
    });
    store.saveProvider({
      id: "prov-chief",
      name: "Chief",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:9999/v1",
      modelId: "chief-opus",
      capabilities: {
        tools: true,
        images: false,
        reasoning: true,
        parallelTools: true,
      },
      enabled: true,
    });
    store.saveProvider({
      id: "prov-worker",
      name: "Worker",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:9999/v1",
      modelId: "worker-fast",
      capabilities: {
        tools: true,
        images: false,
        reasoning: false,
        parallelTools: true,
      },
      enabled: true,
    });
    const parentSession = store.createSession(project.id, "Chief root");
    const parentRun = store.createRun(parentSession.id);
    store.setRunConfig(parentRun.id, {
      mode: "execute",
      permissionMode: "yolo",
      effectiveConfig: resolveExecutionConfig(store, project.id, {
        providerId: "prov-chief",
      }),
    });

    // Without explicit providerId, child inherits parent provider
    expect(
      resolveExecutionConfig(store, project.id, {
        parentSessionId: parentSession.id,
      }).providerId,
    ).toBe("prov-chief");

    // With explicit per-tier providerId, layered routing overrides parent provider
    expect(
      resolveExecutionConfig(store, project.id, {
        parentSessionId: parentSession.id,
        providerId: "prov-worker",
      }).providerId,
    ).toBe("prov-worker");

    // Unknown explicit providerId still fails closed
    expect(() =>
      resolveExecutionConfig(store, project.id, {
        parentSessionId: parentSession.id,
        providerId: "prov-missing",
      }),
    ).toThrow(/unavailable/i);
  });

  it("AITL Parity Gap 4 & Budget Binding: M* crossover routes multi-workstream Goals to AITL and binds session-budget-goal", async () => {
    // Pure M* crossover checks
    expect(
      evaluateGoalSwarmCrossover(
        {
          objective: "Single fix",
          acceptanceCriteria: ["a", "b", "c", "d"],
        },
        { mode: "goal" },
      ).useSwarm,
    ).toBe(false);
    expect(
      evaluateGoalSwarmCrossover(
        {
          objective: "Five criteria",
          acceptanceCriteria: ["c1", "c2", "c3", "c4", "c5"],
        },
        { mode: "execute" },
      ).useSwarm,
    ).toBe(false);
    expect(
      evaluateGoalSwarmCrossover(
        {
          objective: "Five coupled criteria",
          acceptanceCriteria: ["c1", "c2", "c3", "c4", "c5"],
        },
        { mode: "goal" },
      ).useSwarm,
    ).toBe(true);
    expect(
      evaluateGoalSwarmCrossover(
        {
          objective: "Two workstreams",
          acceptanceCriteria: [
            "[Frontend] build panel",
            "[Backend] expose RPC",
          ],
        },
        { mode: "goal" },
      ),
    ).toMatchObject({ useSwarm: true, teamCount: 2 });

    // Host RPC checks: aitlStartSwarm validation + session-budget-goal binding + Goal M* routing
    const root = await makeTempDir("tsunami-aitl-crossover-");
    const projectRoot = path.join(root, "workspace");
    await fs.mkdir(projectRoot, { recursive: true });
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-1",
          object: "chat.completion.chunk",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "Plan ready." },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: 100,
            completion_tokens: 10,
            total_tokens: 110,
          },
        })}\n\ndata: [DONE]\n\n`,
      );
      res.end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    cleanups.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    const port = (server.address() as AddressInfo).port;

    const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
    const client = new HostClient(host.dataDir);
    await host.start();
    cleanups.push(async () => {
      client.close();
      await host.stop();
    });

    const project = (await client.request("createProject", {
      rootPath: projectRoot,
      permissionMode: "yolo",
    })) as { id: string };
    await client.request("saveProvider", {
      id: "local-goal",
      name: "Local Goal",
      protocol: "openai-chat",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      modelId: "fixture",
      apiKey: "synthetic",
      contextWindow: 8192,
      tools: true,
    });
    const goal = host.store.createGoal(
      project.id,
      "Coordinate multi-team feature",
      ["c1", "c2", "c3", "c4", "c5"],
      {
        budget: { steps: 20, tokens: 200_000, timeMs: 600_000, concurrency: 4 },
      },
    );

    // Invalid modelRoutes / concurrency rejected by validateParams
    await expect(
      client.request("aitlStartSwarm", {
        projectId: project.id,
        objective: "bad routes",
        modelRoutes: { invalidTier: "local-goal" },
      }),
    ).rejects.toThrow(/Invalid parameter/);
    await expect(
      client.request("aitlStartSwarm", {
        projectId: project.id,
        objective: "bad concurrency",
        concurrency: { maxWorkersPerTeam: 0 },
      }),
    ).rejects.toThrow(/Invalid parameter/);

    // aitlStartSwarm with goalId (without rootSessionId) creates root session & binds session-budget-goal
    const directGoal = host.store.createGoal(project.id, "Direct swarm goal", [
      "done",
    ]);
    const directSnap = (await client.request("aitlStartSwarm", {
      projectId: project.id,
      goalId: directGoal.id,
      objective: "Direct swarm objective",
      modelRoutes: { chief: "local-goal", worker: "local-goal" },
      concurrency: {
        maxConcurrentTeams: 2,
        maxWorkersPerTeam: 1,
        maxTotalWorkers: 3,
      },
      autoExecute: false,
    })) as AitlBlackboardSnapshot;
    expect(directSnap.run.rootSessionId).toBeTruthy();
    expect(sessionGoalId(host.store, directSnap.run.rootSessionId!)).toBe(
      directGoal.id,
    );
    await client.request("aitlCancelRun", { runId: directSnap.run.runId });

    // sendMessage in mode="goal" with >= 5 criteria routes automatically to AITL swarm
    const session = (await client.request("createSession", {
      projectId: project.id,
    })) as { id: string };
    const result = (await client.request("sendMessage", {
      sessionId: session.id,
      projectId: project.id,
      prompt: "Execute all 5 coupled deliverables",
      mode: "goal",
      goalId: goal.id,
      providerId: "local-goal",
      permissionMode: "yolo",
    })) as SendMessageResult;
    expect(result.routedToAitl).toBe(true);
    expect(result.aitlRunId).toBeTruthy();
    expect(result.swarm?.goalId).toBe(goal.id);
    expect(sessionGoalId(host.store, session.id)).toBe(goal.id);
    await client.request("aitlCancelRun", { runId: result.aitlRunId! });
  }, 45_000);

  it("AITL Parity Telemetry: extractEngineUsage & toRunEndedUsage measure total prompt tokens & KV-cache hits without double counting", () => {
    const end = (usage: Record<string, unknown>) => ({
      type: "message_update" as const,
      assistantMessageEvent: { type: "message_end" },
      usage,
      raw: {
        type: "message_update",
        assistantMessageEvent: { type: "message_end" },
        usage,
      },
    });
    // Pi/Anthropic-style split usage
    const anthropicUsage = extractEngineUsage([
      end({
        input: 1000,
        output: 200,
        cacheRead: 3000,
        cacheWrite: 500,
        totalTokens: 4700,
      }),
    ]);
    expect(toRunEndedUsage(anthropicUsage, 4700)).toEqual({
      inputTokens: 4500,
      outputTokens: 200,
      cachedTokens: 3000,
      totalTokens: 4700,
    });

    // OpenAI-style prompt_tokens (already includes cached_tokens)
    const openaiUsage = extractEngineUsage([
      end({
        prompt_tokens: 2000,
        completion_tokens: 150,
        prompt_tokens_details: { cached_tokens: 1500 },
        total_tokens: 2150,
      }),
    ]);
    expect(openaiUsage).toEqual({
      input: 500,
      output: 150,
      cacheRead: 1500,
      cacheWrite: 0,
      total: 2150,
    });
    expect(toRunEndedUsage(openaiUsage, 2150)).toEqual({
      inputTokens: 2000,
      outputTokens: 150,
      cachedTokens: 1500,
      totalTokens: 2150,
    });
  });
});
