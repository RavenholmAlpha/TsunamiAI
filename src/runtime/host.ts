import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import net, { type Socket } from "node:net";
import path from "node:path";
import type {
  AgentMode,
  HostMethod,
  PermissionMode,
  ProviderConfig,
  RunEvent,
} from "../shared/contracts.js";
import { AgentEngine, type ApprovalRequest } from "./agent-engine.js";
import { AttachmentService } from "./attachments.js";
import { type BrowserActionInput, BrowserManager } from "./browser.js";
import { GitService } from "./git.js";
import { GoalController } from "./goal-controller.js";
import {
  McpManager,
  type McpConfigCommand,
  type McpServerConfig,
} from "./mcp.js";
import { McpToolBridge } from "./mcp-tool-bridge.js";
import { type AgentTaskSpec, MultiAgentCoordinator } from "./multi-agent.js";
import { CodexOAuthBridge } from "./oauth-bridge.js";
import { PluginManager } from "./plugins.js";
import { ProviderRegistry } from "./providers.js";
import { SecretStore } from "./secrets.js";
import { SkillsManager } from "./skills.js";
import { RuntimeStore } from "./store.js";
import { executeTool } from "./tools.js";
import { UpdateManager } from "./update-manager.js";
import { VaultAdapter } from "./vault-adapter.js";

interface HostRequest {
  id: string;
  token: string;
  method: HostMethod;
  params?: Record<string, unknown>;
}
interface HostResponse {
  id?: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  event?: RunEvent;
}
interface HostInfo {
  endpoint: string;
  token: string;
  pid: number;
  version: string;
}

const HOST_METHODS = [
  "snapshot",
  "createProject",
  "createSession",
  "sendMessage",
  "abortRun",
  "approve",
  "saveProvider",
  "testProvider",
  "createGoal",
  "updateGoal",
  "gitStatus",
  "gitDiff",
  "gitCheckpoint",
  "gitRevertCheckpoint",
  "createWorktree",
  "removeWorktree",
  "listWorktrees",
  "pickProject",
  "listFiles",
  "installSkill",
  "updateSkill",
  "uninstallSkill",
  "loadSkill",
  "readSkillReference",
  "runSkillScript",
  "skillDiagnostics",
  "toggleSkill",
  "configureMcp",
  "mcpTools",
  "mcpCallTool",
  "runSchedule",
  "createSchedule",
  "listSchedules",
  "setSetting",
  "oauthStatus",
  "oauthLogin",
  "oauthRefresh",
  "oauthLogout",
  "attachFile",
  "listAttachments",
  "browserOpen",
  "browserAction",
  "browserClose",
  "installPlugin",
  "listPlugins",
  "togglePlugin",
  "invokePlugin",
  "uninstallPlugin",
  "rememberMemory",
  "recallMemory",
  "searchMemory",
  "updateMemory",
  "forgetMemory",
  "memorySnapshot",
  "startGoal",
  "pauseGoal",
  "resumeGoal",
  "cancelGoal",
  "goalEvidence",
  "completeGoal",
  "runMultiAgent",
  "hostStatus",
  "runtimeStats",
  "updateStatus",
  "checkUpdate",
  "downloadUpdate",
  "backupData",
  "prepareUpdate",
  "clearUpdate",
] as const;

export function isHostMethod(value: unknown): value is HostMethod {
  return (
    typeof value === "string" &&
    (HOST_METHODS as readonly string[]).includes(value)
  );
}

export class RuntimeHost {
  readonly store: RuntimeStore;
  readonly secrets: SecretStore;
  readonly vault: VaultAdapter;
  readonly skills: SkillsManager;
  readonly mcp: McpManager;
  private readonly mcpTools: McpToolBridge;
  private readonly providers: ProviderRegistry;
  private readonly gitService = new GitService();
  private readonly oauth: CodexOAuthBridge;
  private readonly attachments: AttachmentService;
  private readonly browser = new BrowserManager();
  private readonly plugins: PluginManager;
  private readonly goals: GoalController;
  private readonly coordinator: MultiAgentCoordinator;
  private readonly updates: UpdateManager;
  private readonly sockets = new Set<Socket>();
  private readonly pendingApprovals = new Map<
    string,
    { resolve: (allowed: boolean) => void }
  >();
  private readonly activeAgents = new Map<string, AgentEngine>();
  private server?: net.Server;
  private scheduler?: NodeJS.Timeout;
  private heartbeat?: NodeJS.Timeout;
  private info?: HostInfo;
  private started = false;

  constructor(
    readonly dataDir: string,
    private readonly schedulerIntervalMs = 15_000,
  ) {
    this.store = new RuntimeStore(dataDir);
    this.secrets = new SecretStore(dataDir);
    this.vault = new VaultAdapter(dataDir);
    this.skills = new SkillsManager(this.store, dataDir);
    this.mcp = new McpManager(this.store, {
      resolveCredential: (ref) => this.secrets.get(ref),
      onEvent: (event) =>
        this.emit({
          type: `mcp.${event.type}`,
          payload: event as unknown as Record<string, unknown>,
        }),
    });
    this.mcpTools = new McpToolBridge(this.mcp);
    this.providers = new ProviderRegistry(this.secrets);
    this.attachments = new AttachmentService(this.store, dataDir);
    this.plugins = new PluginManager(this.store, dataDir);
    this.goals = new GoalController(this.store);
    this.coordinator = new MultiAgentCoordinator(
      this.store,
      this.secrets,
      this.vault,
      this.skills,
      dataDir,
      (event) => this.emit(event),
    );
    this.updates = new UpdateManager(dataDir);
    this.oauth = new CodexOAuthBridge({
      secretStore: this.secrets,
      onEvent: (event) =>
        this.emit({ type: `oauth.${event.type}`, payload: event }),
    });
  }

  async start(): Promise<HostInfo> {
    if (this.started && this.info) return this.info;
    const endpoint = endpointFor(this.dataDir);
    const token = crypto.randomBytes(32).toString("hex");
    await fs.mkdir(this.dataDir, { recursive: true });
    const existing = await readHostInfo(this.dataDir);
    if (existing && (await probeHost(existing)))
      throw new Error("Runtime Host already running");
    // A malformed or stale host.json must not allow us to unlink a pipe/socket
    // that is actually owned by another live Host. Probe the endpoint itself
    // before removing stale metadata.
    if (await endpointReachable(endpoint))
      throw new Error("Runtime Host already running");
    // A host.json left by a crashed process is only metadata. Remove it after
    // probing the advertised endpoint failed; never replace a live host.
    if (existing) {
      try {
        await fs.unlink(path.join(this.dataDir, "host.json"));
      } catch {
        /* stale metadata may already have been removed */
      }
    }
    try {
      await fs.unlink(endpoint);
    } catch {
      /* no previous socket */
    }
    this.server = net.createServer((socket) => this.accept(socket));
    try {
      await new Promise<void>((resolve, reject) => {
        this.server?.once("error", (error: NodeJS.ErrnoException) => {
          if (error.code === "EADDRINUSE")
            reject(new Error("Runtime Host already running"));
          else reject(error);
        });
        this.server?.listen(endpoint, () => resolve());
      });
    } catch (error) {
      const failedServer = this.server;
      this.server = undefined;
      failedServer?.close();
      throw error;
    }
    this.info = { endpoint, token, pid: process.pid, version: "0.1.0" };
    await fs.writeFile(
      path.join(this.dataDir, "host.json"),
      JSON.stringify(this.info),
      "utf8",
    );
    const vault = this.vault.initialize();
    const recoveredRuns = this.store.recoverStaleRunsDetailed();
    for (const recovered of recoveredRuns)
      this.emit({
        type:
          recovered.status === "unknown" ? "run.unknown" : "run.interrupted",
        runId: recovered.runId,
        payload: {
          reason:
            recovered.status === "unknown"
              ? "Host recovered a run after an active tool execution; external side effects are uncertain and the run will not be replayed automatically"
              : "Host recovered a run that was active before shutdown",
          recoveryStatus: recovered.status,
        },
      });
    await this.skills.discover();
    await this.mcp.reconnectPersisted();
    this.scheduler = setInterval(() => {
      void this.runSchedules();
    }, this.schedulerIntervalMs);
    this.heartbeat = setInterval(() => {
      for (const session of this.store.listSessions())
        this.vault.heartbeat(session.id);
    }, 30_000);
    this.emit({
      type: "host.ready",
      payload: { pid: process.pid, vault: vault.message },
    });
    this.started = true;
    return this.info;
  }

  async stop(): Promise<void> {
    if (this.scheduler) clearInterval(this.scheduler);
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.scheduler = undefined;
    this.heartbeat = undefined;
    await Promise.all(
      [...this.activeAgents].map(([runId, engine]) => engine.abort(runId)),
    );
    this.activeAgents.clear();
    await this.browser.close();
    await this.mcp.disconnectAll();
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await new Promise<void>(
      (resolve) => this.server?.close(() => resolve()) ?? resolve(),
    );
    this.server = undefined;
    this.vault.close();
    this.store.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (
      this.info &&
      (await readHostInfo(this.dataDir))?.token === this.info.token
    ) {
      try {
        await fs.unlink(path.join(this.dataDir, "host.json"));
      } catch {}
    }
    this.info = undefined;
    this.started = false;
  }

  private accept(socket: Socket): void {
    this.sockets.add(socket);
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        void this.handleLine(socket, line);
        index = buffer.indexOf("\n");
      }
    });
    const cleanup = () => this.sockets.delete(socket);
    socket.on("close", cleanup);
    socket.on("error", cleanup);
  }

  private async handleLine(socket: Socket, line: string): Promise<void> {
    let value: unknown;
    try {
      value = JSON.parse(line) as unknown;
    } catch {
      this.write(socket, { ok: false, error: "Invalid JSON" });
      return;
    }
    if (!isRecord(value)) {
      this.write(socket, { ok: false, error: "Invalid request" });
      return;
    }
    const request = value as Partial<HostRequest>;
    if (typeof request.id !== "string" || !request.id) {
      this.write(socket, { ok: false, error: "Missing request id" });
      return;
    }
    if (typeof request.token !== "string" || !request.token) {
      this.write(socket, { id: request.id, ok: false, error: "Unauthorized" });
      return;
    }
    if (!this.info || request.token !== this.info.token) {
      this.write(socket, { id: request.id, ok: false, error: "Unauthorized" });
      return;
    }
    if (!isHostMethod(request.method)) {
      this.write(socket, {
        id: request.id,
        ok: false,
        error: "Unsupported host method",
      });
      return;
    }
    if (request.params !== undefined && !isRecord(request.params)) {
      this.write(socket, {
        id: request.id,
        ok: false,
        error: "Invalid params",
      });
      return;
    }
    const params = (request.params ?? {}) as Record<string, unknown>;
    try {
      validateParams(request.method, params);
      const result = await this.dispatch(request.method, params);
      this.write(socket, { id: request.id, ok: true, result });
    } catch (error) {
      this.write(socket, {
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async dispatch(
    method: HostMethod,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    if (method === "snapshot") {
      const snapshot = this.store.snapshot(
        {
          status: "ready",
          pid: process.pid,
          endpoint: this.info?.endpoint ?? "",
          version: "0.1.0",
        },
        optionalInteger(params, "afterSequence"),
        optionalInteger(params, "eventLimit"),
      );
      snapshot.memories = this.vault.snapshot().entries.map((entry) => ({
        id: entry.id,
        ...(entry.projectId ? { projectId: entry.projectId } : {}),
        ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
        key: entry.key,
        content: entry.content,
        confidence: entry.confidence,
        confidenceStatus: entry.confidenceStatus,
        status: entry.status,
        source: entry.source,
        updatedAt: entry.updatedAt,
      }));
      return snapshot;
    }
    if (method === "hostStatus")
      return {
        status: "ready",
        pid: process.pid,
        endpoint: this.info?.endpoint,
        vault: this.vault.initialize(),
        pendingApprovals: this.store.listPendingApprovals(),
      };
    if (method === "runtimeStats")
      return this.store.runtimeStats(optionalString(params, "projectId"));
    if (method === "updateStatus") return this.updates.state();
    if (method === "checkUpdate")
      return this.updates.check(stringParam(params, "manifestUrl"));
    if (method === "downloadUpdate") return this.updates.download();
    if (method === "backupData") return this.updates.backup();
    if (method === "prepareUpdate") return this.updates.prepareInstall();
    if (method === "clearUpdate") {
      await this.updates.clearPending();
      return this.updates.state();
    }
    if (method === "createProject")
      return this.store.createProject({
        rootPath: stringParam(params, "rootPath"),
        name: optionalString(params, "name"),
        permissionMode: optionalString(params, "permissionMode") as
          | PermissionMode
          | undefined,
      });
    if (method === "createSession")
      return this.store.createSession(
        stringParam(params, "projectId"),
        optionalString(params, "title") ?? "New session",
        (optionalString(params, "mode") as AgentMode | undefined) ?? "execute",
      );
    if (method === "sendMessage") return this.sendMessage(params);
    if (method === "abortRun") {
      await this.abort(stringParam(params, "runId"));
      return { ok: true };
    }
    if (method === "approve") {
      const resolved = this.resolveApproval(
        stringParam(params, "approvalId"),
        params.allowed as boolean,
      );
      return { ok: true, resolved };
    }
    if (method === "saveProvider") return this.saveProvider(params);
    if (method === "testProvider") return this.testProvider(params);
    if (method === "createGoal")
      return this.store.createGoal(
        stringParam(params, "projectId"),
        stringParam(params, "objective"),
        Array.isArray(params.acceptanceCriteria)
          ? params.acceptanceCriteria.filter(
              (x): x is string => typeof x === "string",
            )
          : [],
      );
    if (method === "updateGoal")
      return this.store.updateGoal(stringParam(params, "goalId"), {
        ...(typeof params.status === "string"
          ? { status: params.status as never }
          : {}),
        ...(typeof params.progress === "string"
          ? { progress: params.progress }
          : {}),
      });
    if (method === "gitStatus" || method === "gitDiff")
      return this.git(
        method === "gitDiff",
        optionalString(params, "projectId"),
        Boolean(params.staged),
      );
    if (method === "gitCheckpoint") return this.gitCheckpoint(params);
    if (method === "gitRevertCheckpoint")
      return this.gitRevertCheckpoint(params);
    if (method === "createWorktree") return this.createWorktree(params);
    if (method === "removeWorktree") return this.removeWorktree(params);
    if (method === "listWorktrees")
      return this.store.listWorktrees(optionalString(params, "projectId"));
    if (method === "listFiles")
      return this.listFiles(optionalString(params, "projectId"));
    if (method === "installSkill") return this.installSkill(params);
    if (method === "updateSkill") return this.updateSkill(params);
    if (method === "uninstallSkill")
      return this.skills.uninstall(stringParam(params, "id"));
    if (method === "loadSkill")
      return this.skills.load(
        stringParam(params, "name"),
        optionalString(params, "projectRoot"),
      );
    if (method === "readSkillReference")
      return (
        await this.skills.readReference(
          stringParam(params, "name"),
          stringParam(params, "referencePath"),
          optionalString(params, "projectRoot"),
        )
      ).toString("utf8");
    if (method === "runSkillScript") return this.runSkillScript(params);
    if (method === "skillDiagnostics") return this.skills.getDiagnostics();
    if (method === "toggleSkill") {
      await this.skills.toggle(
        stringParam(params, "id"),
        Boolean(params.enabled),
      );
      return this.store.listSkills();
    }
    if (method === "configureMcp") return this.configureMcp(params);
    if (method === "mcpTools") return this.mcpTools.listTools();
    if (method === "mcpCallTool")
      return this.mcpTools.callTool(
        stringParam(params, "name"),
        isRecord(params.arguments) ? params.arguments : {},
      );
    if (method === "runSchedule")
      return this.runSchedule(stringParam(params, "scheduleId"));
    if (method === "createSchedule")
      return this.store.createSchedule({
        projectId: stringParam(params, "projectId"),
        name: stringParam(params, "name"),
        intervalMs:
          typeof params.intervalMs === "number" ? params.intervalMs : 60_000,
        template: stringParam(params, "template"),
        missedPolicy:
          (optionalString(params, "missedPolicy") as
            | "skip"
            | "catch-up-once"
            | undefined) ?? "skip",
      });
    if (method === "listSchedules") return this.store.listSchedules();
    if (method === "setSetting") {
      const key = stringParam(params, "key");
      const value = stringParam(params, "value");
      if (
        !["language", "theme", "permissionMode", "lastProjectId"].includes(key)
      )
        throw new Error(`Unsupported setting: ${key}`);
      this.store.setSetting(key, value);
      return this.store.getSettings();
    }
    if (method === "oauthStatus") return this.oauth.status();
    if (method === "oauthLogin")
      return this.oauth.login({
        method:
          (optionalString(params, "method") as
            | "browser"
            | "device_code"
            | undefined) ?? "browser",
        prompt: async (prompt) => {
          if (prompt.type === "select")
            return prompt.options[0]?.id ?? "browser";
          throw new Error(
            "Interactive ChatGPT login prompt must be answered by the UI",
          );
        },
      });
    if (method === "oauthRefresh") return this.oauth.refresh();
    if (method === "oauthLogout") return this.oauth.logout();
    if (method === "attachFile")
      return this.attachments.save({
        sourcePath: stringParam(params, "sourcePath"),
        projectId: optionalString(params, "projectId"),
        sessionId: optionalString(params, "sessionId"),
        name: optionalString(params, "name"),
        mimeType: optionalString(params, "mimeType"),
      });
    if (method === "listAttachments")
      return this.store.listAttachments(
        optionalString(params, "projectId"),
        optionalString(params, "sessionId"),
      );
    if (method === "browserOpen")
      return this.browser.open(
        stringParam(params, "url"),
        params.headless !== false,
      );
    if (method === "browserAction")
      return this.browser.action(params as unknown as BrowserActionInput);
    if (method === "browserClose") {
      await this.browser.close();
      return { ok: true };
    }
    if (method === "installPlugin")
      return this.plugins.installLocal(stringParam(params, "sourcePath"));
    if (method === "listPlugins") return this.plugins.list();
    if (method === "togglePlugin") {
      this.plugins.toggle(stringParam(params, "id"), Boolean(params.enabled));
      return this.plugins.list();
    }
    if (method === "invokePlugin")
      return this.plugins.invoke(stringParam(params, "id"), {
        cwd: optionalString(params, "cwd"),
        input: params.input,
      });
    if (method === "uninstallPlugin") {
      await this.plugins.uninstall(stringParam(params, "id"));
      return this.plugins.list();
    }
    if (method === "rememberMemory")
      return this.vault.remember(params as never);
    if (method === "recallMemory") return this.vault.recall(params as never);
    if (method === "searchMemory") return this.vault.search(params as never);
    if (method === "updateMemory")
      return this.vault.update(stringParam(params, "id"), params as never);
    if (method === "forgetMemory")
      return this.vault.forget(stringParam(params, "id"));
    if (method === "memorySnapshot")
      return this.vault.snapshot(params as never);
    if (method === "startGoal")
      return this.goals.start(stringParam(params, "goalId"));
    if (method === "pauseGoal")
      return this.goals.pause(stringParam(params, "goalId"));
    if (method === "resumeGoal")
      return this.goals.resume(stringParam(params, "goalId"));
    if (method === "cancelGoal")
      return this.goals.cancel(stringParam(params, "goalId"));
    if (method === "goalEvidence")
      return this.goals.evidence(
        stringParam(params, "goalId"),
        stringParam(params, "evidence"),
      );
    if (method === "completeGoal")
      return this.goals.complete(
        stringParam(params, "goalId"),
        Array.isArray(params.evidence)
          ? params.evidence.filter(
              (value): value is string => typeof value === "string",
            )
          : [],
      );
    if (method === "runMultiAgent")
      return this.coordinator.run(
        stringParam(params, "projectId"),
        (Array.isArray(params.tasks) ? params.tasks : []) as AgentTaskSpec[],
        (optionalString(params, "permissionMode") as
          | PermissionMode
          | undefined) ?? "auto",
      );
    if (method === "pickProject") return undefined;
    throw new Error(`Unsupported host method: ${method}`);
  }

  private sendMessage(params: Record<string, unknown>): { runId: string } {
    const sessionId = stringParam(params, "sessionId");
    const prompt = stringParam(params, "prompt");
    const mode =
      (optionalString(params, "mode") as AgentMode | undefined) ?? "execute";
    const permissionMode =
      (optionalString(params, "permissionMode") as
        | PermissionMode
        | undefined) ?? "auto";
    const engine = new AgentEngine(
      this.store,
      this.secrets,
      this.vault,
      this.skills,
      (input) => this.requestApproval(input),
      (event) => {
        this.broadcast(event);
        if (
          event.runId &&
          [
            "run.finished",
            "run.failed",
            "run.cancelled",
            "run.interrupted",
            "run.unknown",
          ].includes(event.type)
        )
          this.activeAgents.delete(event.runId);
      },
      this.dataDir,
    );
    const run = engine.start(sessionId, prompt, mode, permissionMode);
    this.activeAgents.set(run.id, engine);
    return { runId: run.id };
  }

  private async saveProvider(
    params: Record<string, unknown>,
  ): Promise<ProviderConfig> {
    const id = stringParam(params, "id");
    const protocol = stringParam(
      params,
      "protocol",
    ) as ProviderConfig["protocol"];
    const credential = optionalString(params, "apiKey");
    const credentialRef = credential
      ? `provider:${id}`
      : optionalString(params, "credentialRef");
    if (credential) await this.secrets.set(credentialRef!, credential);
    return this.store.saveProvider({
      id,
      name: stringParam(params, "name"),
      protocol,
      baseUrl: stringParam(params, "baseUrl"),
      modelId: stringParam(params, "modelId"),
      credentialRef,
      enabled: params.enabled !== false,
      capabilities: {
        tools: params.tools !== false,
        images: Boolean(params.images),
        reasoning: Boolean(params.reasoning),
        parallelTools: params.parallelTools !== false,
      },
    });
  }

  private async testProvider(
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const config = this.store
      .listProviders()
      .find((item) => item.id === stringParam(params, "id"));
    if (!config) throw new Error("Provider not found");
    return this.providers.test(config, new AbortController().signal);
  }

  private async git(
    diff: boolean,
    projectId: string | undefined,
    staged: boolean,
  ): Promise<string> {
    const project = projectId
      ? this.store.listProjects().find((item) => item.id === projectId)
      : this.store.listProjects()[0];
    if (!project) return "No project configured.";
    const command = diff
      ? `git diff${staged ? " --cached" : ""}`
      : "git status --short --branch";
    return new Promise((resolve) =>
      execFile(
        process.platform === "win32" ? "git.exe" : "git",
        command.slice(4).trim().split(/\s+/),
        { cwd: project.rootPath, windowsHide: true, maxBuffer: 5_000_000 },
        (error, stdout, stderr) =>
          resolve(error ? `${stderr || error.message}` : stdout),
      ),
    );
  }

  private async gitCheckpoint(
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const project = this.projectFor(params);
    if (!project) throw new Error("Project not found");
    return this.gitService.checkpoint(
      project.rootPath,
      optionalString(params, "label") ?? "agent",
    );
  }

  private async gitRevertCheckpoint(
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const project = this.projectFor(params);
    if (!project) throw new Error("Project not found");
    return this.gitService.revertCheckpoint(
      project.rootPath,
      stringParam(params, "checkpointPath"),
    );
  }

  private async createWorktree(
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const project = this.projectFor(params);
    if (!project) throw new Error("Project not found");
    const worktree = await this.gitService.createWorktree(
      project.rootPath,
      stringParam(params, "targetPath"),
      optionalString(params, "branch"),
      optionalString(params, "baseRevision") ?? "HEAD",
    );
    return this.store.recordWorktree(project.id, worktree);
  }

  private async removeWorktree(
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const project = this.projectFor(params);
    if (!project) throw new Error("Project not found");
    const targetPath = stringParam(params, "targetPath");
    const result = await this.gitService.removeWorktree(
      project.rootPath,
      targetPath,
      Boolean(params.force),
    );
    const record = this.store
      .listWorktrees(project.id)
      .find((item) => item.path === path.resolve(targetPath));
    if (record && result.ok) this.store.setWorktreeStatus(record.id, "removed");
    return result;
  }

  private projectFor(params: Record<string, unknown>) {
    const projectId = optionalString(params, "projectId");
    return projectId
      ? this.store.listProjects().find((item) => item.id === projectId)
      : this.store.listProjects()[0];
  }

  private async listFiles(projectId: string | undefined): Promise<unknown> {
    const project = projectId
      ? this.store.listProjects().find((item) => item.id === projectId)
      : this.store.listProjects()[0];
    if (!project) return [];
    const result = await executeTool(
      "list_files",
      { path: ".", depth: 3 },
      {
        cwd: project.rootPath,
        permissionMode: "auto",
        signal: new AbortController().signal,
        requestApproval: async () => true,
      },
    );
    return result.text;
  }

  private async installSkill(
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const scope =
      (optionalString(params, "scope") as "global" | "project" | undefined) ??
      "global";
    const project = optionalString(params, "projectRoot");
    if (typeof params.path === "string")
      return this.skills.installLocal(params.path, scope, project);
    return this.skills.installGit(
      stringParam(params, "url"),
      optionalString(params, "ref"),
      scope,
      project,
      optionalString(params, "subdir"),
    );
  }

  private async updateSkill(params: Record<string, unknown>): Promise<unknown> {
    const scope =
      (optionalString(params, "scope") as "global" | "project" | undefined) ??
      "global";
    return this.skills.updateLocal(
      stringParam(params, "path"),
      scope,
      optionalString(params, "projectRoot"),
    );
  }

  private async runSkillScript(
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const environment = isRecord(params.env)
      ? Object.fromEntries(
          Object.entries(params.env).map(([key, value]) => [
            key,
            String(value),
          ]),
        )
      : undefined;
    return this.skills.runScript(
      stringParam(params, "name"),
      stringParam(params, "scriptPath"),
      {
        ...(optionalString(params, "cwd")
          ? { cwd: optionalString(params, "cwd") }
          : {}),
        ...(environment ? { env: environment } : {}),
        ...(typeof params.input === "string" ? { input: params.input } : {}),
        ...(typeof params.timeoutMs === "number"
          ? { timeoutMs: params.timeoutMs }
          : {}),
      },
      optionalString(params, "projectRoot"),
    );
  }

  private async configureMcp(
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const action = params.action;
    if (typeof action === "string") {
      let command: McpConfigCommand;
      if (action === "add" && !isRecord(params.config)) {
        const { action: _action, ...raw } = params;
        const transport = String(raw.transport);
        const name = String(raw.name);
        const id =
          typeof raw.id === "string" && raw.id.trim()
            ? raw.id
            : mcpIdFromName(name);
        const config = {
          ...raw,
          id,
          ...(transport !== "stdio" && !raw.url && typeof raw.command === "string"
            ? { url: raw.command }
            : {}),
        } as McpServerConfig;
        command = { action: "add", config };
      } else {
        command = params as unknown as McpConfigCommand;
      }
      if (command.action === "add" || command.action === "update") {
        const config = command.config as McpServerConfig;
        if (config.credentialRef && config.bearerToken)
          await this.secrets.set(config.credentialRef, config.bearerToken);
      }
      return this.mcp.configure(command);
    }
    // Preserve the original raw-config command for older clients.
    return this.mcp.configure({
      action: "add",
      config: params as unknown as McpServerConfig,
    });
  }

  private async runSchedule(scheduleId: string): Promise<unknown> {
    const schedule = this.store
      .listSchedules()
      .find((candidate) => candidate.id === scheduleId);
    if (!schedule) throw new Error("Schedule not found");
    if (!schedule.enabled) throw new Error("Schedule is disabled");
    if (!schedule.nextRunAt) throw new Error("Schedule has no next run time");
    const expectedTime = Date.parse(schedule.nextRunAt);
    if (!Number.isFinite(expectedTime))
      throw new Error("Schedule time is invalid");

    // A manual run is still claimed through the same compare-and-swap path as
    // the background scheduler. Treat it as occurring at the scheduled time
    // so a stale schedule is run on demand instead of being silently skipped
    // by the missed-policy check.
    const claimNow = new Date(Math.max(Date.now(), expectedTime));
    if (!this.store.claimScheduleRun(schedule.id, schedule.nextRunAt, claimNow))
      return {
        status: "skipped",
        scheduleId,
        message: "Schedule was claimed by another Host or run.",
      };
    return this.launchSchedule({ ...schedule, nextRunAt: schedule.nextRunAt });
  }

  private launchSchedule(schedule: {
    id: string;
    projectId: string;
    template: string;
    nextRunAt: string;
  }): {
    status: "started" | "failed";
    scheduleId: string;
    sessionId: string;
    runId?: string;
    error?: string;
  } {
    const session = this.store.createSession(
      schedule.projectId,
      schedule.template,
      "execute",
    );
    try {
      const run = this.sendMessage({
        sessionId: session.id,
        prompt: schedule.template,
        mode: "execute",
        permissionMode: "auto",
      });
      this.emit({
        type: "schedule.started",
        projectId: schedule.projectId,
        sessionId: session.id,
        runId: run.runId,
        payload: {
          scheduleId: schedule.id,
          runKey: `${schedule.id}:${schedule.nextRunAt}`,
        },
      });
      return {
        status: "started",
        scheduleId: schedule.id,
        sessionId: session.id,
        runId: run.runId,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.emit({
        type: "schedule.failed",
        projectId: schedule.projectId,
        sessionId: session.id,
        payload: { scheduleId: schedule.id, error: message },
      });
      return {
        status: "failed",
        scheduleId: schedule.id,
        sessionId: session.id,
        error: message,
      };
    }
  }

  private requestApproval(
    input: ApprovalRequest & { runId: string; sessionId: string },
  ): Promise<boolean> {
    const session = this.store.getSession(input.sessionId);
    const approval = this.store.createApproval({
      projectId: session?.projectId,
      sessionId: input.sessionId,
      runId: input.runId,
      tool: input.tool,
      args: input.args,
      risk: input.risk,
    });
    this.emit({
      type: "approval.created",
      projectId: session?.projectId,
      sessionId: input.sessionId,
      runId: input.runId,
      payload: {
        approvalId: approval.id,
        tool: input.tool,
        args: input.args,
        risk: input.risk,
      },
    });
    return new Promise((resolve) =>
      this.pendingApprovals.set(approval.id, { resolve }),
    );
  }
  private resolveApproval(id: string, allowed: boolean): boolean {
    const persisted = this.store.resolveApproval(id, allowed);
    const pending = this.pendingApprovals.get(id);
    if (pending) {
      pending.resolve(allowed);
      this.pendingApprovals.delete(id);
    }
    if (persisted)
      this.emit({
        type: "approval.resolved",
        sessionId: this.store.getApproval(id)?.sessionId,
        runId: this.store.getApproval(id)?.runId,
        payload: { approvalId: id, allowed },
      });
    return persisted || Boolean(pending);
  }
  private async abort(runId: string): Promise<void> {
    const engine = this.activeAgents.get(runId);
    if (engine) {
      await engine.abort(runId);
      return;
    }
    const run = this.store
      .listRuns()
      .find((candidate) => candidate.id === runId);
    if (
      !run ||
      ["succeeded", "failed", "cancelled", "interrupted", "unknown"].includes(
        run.status,
      )
    )
      return;
    this.store.updateRun(runId, "cancelled");
    this.emit({ type: "run.cancelled", runId, payload: {} });
  }
  private emit(
    event: Omit<
      RunEvent,
      "eventId" | "sequence" | "timestamp" | "schemaVersion"
    >,
  ): void {
    this.broadcast(this.store.emit(event));
  }
  private broadcast(event: RunEvent): void {
    const line = JSON.stringify({ event }) + "\n";
    for (const socket of this.sockets)
      if (!socket.destroyed) socket.write(line);
  }
  private write(socket: Socket, response: HostResponse): void {
    if (!socket.destroyed) socket.write(`${JSON.stringify(response)}\n`);
  }
  private async runSchedules(): Promise<void> {
    for (const schedule of this.store.dueSchedules()) {
      if (!this.store.claimScheduleRun(schedule.id, schedule.nextRunAt))
        continue;
      this.launchSchedule(schedule);
    }
  }
}

export async function readHostInfo(
  dataDir: string,
): Promise<HostInfo | undefined> {
  try {
    const value: unknown = JSON.parse(
      await fs.readFile(path.join(dataDir, "host.json"), "utf8"),
    );
    if (!isRecord(value)) return undefined;
    if (
      typeof value.endpoint !== "string" ||
      !value.endpoint ||
      typeof value.token !== "string" ||
      !value.token ||
      typeof value.pid !== "number" ||
      !Number.isInteger(value.pid) ||
      typeof value.version !== "string"
    )
      return undefined;
    return {
      endpoint: value.endpoint,
      token: value.token,
      pid: value.pid,
      version: value.version,
    };
  } catch {
    return undefined;
  }
}

export async function probeHost(info: HostInfo): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection(info.endpoint);
    let buffer = "";
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => finish(false), 400);
    socket.setEncoding("utf8");
    socket.once("connect", () => {
      socket.write(
        `${JSON.stringify({
          id: crypto.randomUUID(),
          token: info.token,
          method: "hostStatus",
          params: {},
        })}\n`,
      );
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const index = buffer.indexOf("\n");
      if (index < 0) return;
      try {
        const response = JSON.parse(buffer.slice(0, index)) as {
          ok?: boolean;
          result?: { status?: unknown };
        };
        finish(response.ok === true && response.result?.status === "ready");
      } catch {
        finish(false);
      }
    });
    socket.once("error", () => finish(false));
    socket.once("close", () => finish(false));
  });
}

async function endpointReachable(endpoint: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection(endpoint);
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, 300);
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(false);
    });
  });
}
export function endpointFor(dataDir: string): string {
  const hash = crypto
    .createHash("sha1")
    .update(path.resolve(dataDir))
    .digest("hex")
    .slice(0, 16);
  return process.platform === "win32"
    ? `\\\\.\\pipe\\tsunami-${hash}`
    : path.join(dataDir, "host.sock");
}
function stringParam(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== "string" || !value)
    throw new Error(`Missing parameter: ${key}`);
  return value;
}
function optionalString(
  params: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = params[key];
  return typeof value === "string" && value ? value : undefined;
}

function mcpIdFromName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .slice(0, 120);
  return slug || "mcp-server";
}

function optionalInteger(
  params: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = params[key];
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateParams(
  method: HostMethod,
  params: Record<string, unknown>,
): void {
  const requireString = (key: string): void => {
    const value = params[key];
    if (typeof value !== "string" || !value.trim())
      throw new Error(`Invalid parameter: ${key} must be a non-empty string`);
  };
  const requireStringFrom = (
    source: Record<string, unknown>,
    key: string,
  ): void => {
    const value = source[key];
    if (typeof value !== "string" || !value.trim())
      throw new Error(`Invalid parameter: config.${key} must be a non-empty string`);
  };
  const requireTransportFrom = (source: Record<string, unknown>): void => {
    if (!( ["stdio", "streamable-http", "sse"] as unknown[]).includes(source.transport))
      throw new Error("Invalid parameter: config.transport");
  };
  const optionalEnum = (key: string, values: readonly string[]): void => {
    if (
      params[key] !== undefined &&
      (typeof params[key] !== "string" || !values.includes(params[key]))
    )
      throw new Error(`Invalid parameter: ${key}`);
  };
  switch (method) {
    case "snapshot":
      for (const key of ["afterSequence", "eventLimit"]) {
        if (
          params[key] !== undefined &&
          (typeof params[key] !== "number" ||
            !Number.isInteger(params[key]) ||
            params[key] < 0)
        )
          throw new Error(`Invalid parameter: ${key}`);
      }
      return;
    case "createProject":
      requireString("rootPath");
      optionalEnum("permissionMode", ["ask", "auto", "full", "yolo"]);
      return;
    case "createSession":
      requireString("projectId");
      optionalEnum("mode", ["plan", "execute", "goal"]);
      return;
    case "sendMessage":
      requireString("sessionId");
      requireString("prompt");
      optionalEnum("mode", ["plan", "execute", "goal"]);
      optionalEnum("permissionMode", ["ask", "auto", "full", "yolo"]);
      return;
    case "abortRun":
      requireString("runId");
      return;
    case "approve":
      requireString("approvalId");
      if (typeof params.allowed !== "boolean")
        throw new Error("Invalid parameter: allowed must be boolean");
      return;
    case "saveProvider":
      for (const key of ["id", "name", "baseUrl", "modelId"])
        requireString(key);
      optionalEnum("protocol", [
        "openai-chat",
        "openai-responses",
        "anthropic",
        "openai-codex",
      ]);
      requireString("protocol");
      return;
    case "testProvider":
      requireString("id");
      return;
    case "createGoal":
      requireString("projectId");
      requireString("objective");
      if (
        params.acceptanceCriteria !== undefined &&
        (!Array.isArray(params.acceptanceCriteria) ||
          params.acceptanceCriteria.some((item) => typeof item !== "string"))
      )
        throw new Error("Invalid parameter: acceptanceCriteria");
      return;
    case "updateGoal":
      requireString("goalId");
      optionalEnum("status", [
        "draft",
        "active",
        "paused",
        "awaiting_approval",
        "blocked",
        "budget_exceeded",
        "completed",
        "cancelled",
        "failed",
      ]);
      return;
    case "setSetting":
      requireString("key");
      requireString("value");
      return;
    case "browserOpen":
      requireString("url");
      if (params.headless !== undefined && typeof params.headless !== "boolean")
        throw new Error("Invalid parameter: headless");
      return;
    case "browserAction":
      optionalEnum("action", ["snapshot", "click", "fill", "screenshot"]);
      requireString("action");
      return;
    case "gitCheckpoint":
      optionalString(params, "projectId");
      return;
    case "gitRevertCheckpoint":
      requireString("checkpointPath");
      return;
    case "createWorktree":
      requireString("targetPath");
      return;
    case "removeWorktree":
      requireString("targetPath");
      if (params.force !== undefined && typeof params.force !== "boolean")
        throw new Error("Invalid parameter: force");
      return;
    case "installSkill":
      if (typeof params.path !== "string" && typeof params.url !== "string")
        throw new Error("Invalid parameter: path or url is required");
      optionalEnum("scope", ["global", "project"]);
      return;
    case "updateSkill":
      requireString("path");
      optionalEnum("scope", ["global", "project"]);
      return;
    case "uninstallSkill":
      requireString("id");
      return;
    case "loadSkill":
      requireString("name");
      return;
    case "readSkillReference":
      requireString("name");
      requireString("referencePath");
      return;
    case "runSkillScript":
      requireString("name");
      requireString("scriptPath");
      if (
        params.timeoutMs !== undefined &&
        (typeof params.timeoutMs !== "number" || params.timeoutMs < 0)
      )
        throw new Error("Invalid parameter: timeoutMs");
      return;
    case "skillDiagnostics":
      return;
    case "checkUpdate":
      requireString("manifestUrl");
      return;
    case "updateStatus":
    case "downloadUpdate":
    case "backupData":
    case "prepareUpdate":
    case "clearUpdate":
      return;
    case "toggleSkill":
      requireString("id");
      if (typeof params.enabled !== "boolean")
        throw new Error("Invalid parameter: enabled must be boolean");
      return;
    case "configureMcp": {
      const actions = ["add", "update", "remove", "toggle", "connect", "disconnect"];
      if (params.action === undefined) {
        // Legacy callers submit a raw server config.
        requireString("id");
        requireString("name");
        optionalEnum("transport", ["stdio", "streamable-http", "sse"]);
        requireString("transport");
        return;
      }
      if (typeof params.action !== "string" || !actions.includes(params.action))
        throw new Error("Invalid parameter: action");
      if (params.action === "add") {
        if (isRecord(params.config)) {
          requireStringFrom(params.config, "id");
          requireStringFrom(params.config, "name");
          requireTransportFrom(params.config);
        } else {
          requireString("name");
          requireString("transport");
          if (params.command !== undefined && typeof params.command !== "string")
            throw new Error("Invalid parameter: command");
        }
        return;
      }
      requireString("id");
      if (params.action === "update" || params.action === "connect") {
        if (params.config !== undefined && !isRecord(params.config))
          throw new Error("Invalid parameter: config");
      }
      if (params.action === "toggle" && typeof params.enabled !== "boolean")
        throw new Error("Invalid parameter: enabled must be boolean");
      return;
    }
    case "mcpTools":
      return;
    case "mcpCallTool":
      requireString("name");
      if (params.arguments !== undefined && !isRecord(params.arguments))
        throw new Error("Invalid parameter: arguments");
      return;
    case "runSchedule":
      requireString("scheduleId");
      return;
    case "createSchedule":
      for (const key of ["projectId", "name", "template"]) requireString(key);
      if (
        params.intervalMs !== undefined &&
        (typeof params.intervalMs !== "number" || params.intervalMs < 0)
      )
        throw new Error("Invalid parameter: intervalMs");
      optionalEnum("missedPolicy", ["skip", "catch-up-once"]);
      return;
    case "oauthLogin":
      optionalEnum("method", ["browser", "device_code"]);
      return;
    case "attachFile":
      requireString("sourcePath");
      return;
    case "togglePlugin":
      requireString("id");
      if (typeof params.enabled !== "boolean")
        throw new Error("Invalid parameter: enabled must be boolean");
      return;
    case "invokePlugin":
      requireString("id");
      return;
    case "updateMemory":
    case "forgetMemory":
      requireString("id");
      return;
    case "startGoal":
    case "pauseGoal":
    case "resumeGoal":
    case "cancelGoal":
      requireString("goalId");
      return;
    case "goalEvidence":
      requireString("goalId");
      requireString("evidence");
      return;
    case "completeGoal":
      requireString("goalId");
      return;
    case "runMultiAgent":
      requireString("projectId");
      if (!Array.isArray(params.tasks))
        throw new Error("Invalid parameter: tasks");
      optionalEnum("permissionMode", ["ask", "auto", "full", "yolo"]);
      return;
    default:
      return;
  }
}
