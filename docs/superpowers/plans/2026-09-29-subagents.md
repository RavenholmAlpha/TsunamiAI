# 子代理能力 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让主代理能通过工具自主派发、追问、等待、取消、合并子代理。

**Architecture:** 新增 `SubagentService`（封装改造后的 `MultiAgentCoordinator`）和 `SubagentToolProvider`（实现 `McpAgentToolProvider`），经现有 MCP loopback 通道暴露给 Engine。AgentEngine 每次 run 按 sessionId 构造 provider，与 Host 的 MCP provider 组合。

**Tech Stack:** TypeScript、Node、vitest、git CLI、better-sqlite3（RuntimeStore）。

**Spec:** `docs/superpowers/specs/2026-09-29-subagents-design.md`

## Global Constraints

- 最大嵌套深度 2；每父会话并发 3；子 run 超时 15 分钟；diff 摘要上限 6000 字符。
- 子代理 permissionMode 不得比父代理更宽（`ask` < `auto` < `full` < `yolo`）。
- plan 模式下不提供子代理工具。
- 现有 `tests/multi-agent-lifecycle.test.ts`、`tests/multi-agent-batch-view.test.ts` 必须保持通过。
- 每个任务完成时运行：`npm run typecheck`、`npm run lint`、`npx vitest run <相关测试>`。
- 只 `git add` 本任务涉及的文件，工作区有大量无关未提交改动。

## 已知事实（实现者必读）

- `AgentEngine.start(sessionId, prompt, mode, permissionMode, providerId?, attachments?)` 返回 `RunSummary`；终态事件为 `run.finished|run.failed|run.cancelled|run.interrupted|run.unknown`，经构造函数的 `emit` 回调发出。
- `AgentEngine.abort(runId, timeoutMs?)` 为 async。
- 权限扩展（`engine-adapter.ts` `buildPermissionExtension`）以 `projectRoot` 为 ROOT：worker 的 projectRoot 是其 worktree，所以 `auto`/`full` 下 worktree 内写入天然免审批，越界写入要审批。无需改扩展。
- 只读由 `readOnlyTools`（`READ_ONLY_TOOL_NAMES`）控制，当前仅由 `mode === "plan"` 推出。
- MCP 工具在 Engine 内名称带 `mcp_` 前缀；`ask` 模式下所有 `mcp_` 调用都会先弹审批。

## 文件结构

| 文件 | 职责 |
|---|---|
| `src/runtime/multi-agent.ts`（改） | 调度、worktree、等待终态、merge/cleanup |
| `src/runtime/subagent-roles.ts`（新） | 角色 Markdown 解析与查找 |
| `src/runtime/subagent-service.ts`（新） | 子代理生命周期、权限求交、深度、通知队列 |
| `src/runtime/subagent-tools.ts`（新） | 5 个工具的 schema 与分发 |
| `src/runtime/mcp-tool-source.ts`（改） | `composeToolProviders` |
| `src/runtime/agent-engine.ts`（改） | 只读覆盖、每 run 构造子代理 provider、通知注入 |
| `src/runtime/git.ts`（改） | `isClean`、`merge`、`deleteBranch` |
| `src/runtime/host.ts`（改） | 装配、RPC `mergeAgent`/`discardAgent` |
| `src/renderer/GoalPanel.tsx`（改） | 合并/丢弃按钮与 merged/discarded 事件 |

---

### Task 1: Coordinator 底层修复

**Files:**
- Modify: `src/runtime/multi-agent.ts`
- Test: `tests/multi-agent-lifecycle.test.ts`

**Interfaces:**
- Produces: worker key `${batchId}:${taskId}`；worktree 路径 `<dataDir>/worktrees/<projectId>/<batchId>/<taskId>`；`CoordinatorOptions.pollIntervalMs?: number`（测试用）；超时后 `engine.abort(runId)` 并把结果状态记为 `"unknown"`、`error: "Sub-agent timed out"`。

- [ ] **Step 1: 写失败测试**（追加到 `tests/multi-agent-lifecycle.test.ts`，复用文件内 `git` 助手与 repo 初始化方式）

```ts
it("keeps workers of concurrent batches with the same task id apart", async () => {
  // 初始化 repo/store/coordinator 同第一个用例
  const [a, b] = await Promise.all([
    coordinator.run(parent.id, [{ id: "t", title: "A", prompt: "a" }]),
    coordinator.run(parent.id, [{ id: "t", title: "B", prompt: "b" }]),
  ]);
  expect(a[0].worktreePath).not.toBe(b[0].worktreePath);
  expect(a[0].worktreePath).toContain(path.join("worktrees", parent.id));
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run tests/multi-agent-lifecycle.test.ts`
Expected: FAIL（第二个批次 `git worktree add` 因路径/分支已存在失败，或路径相同）

- [ ] **Step 3: 实现**

在 `dispatchTask` 中：

```ts
const worktreePath = path.join(this.dataDir, "worktrees", parent.id, batchId, task.id);
// 分支名同样带批次，避免同名分支冲突
const branch = task.branch ?? `tsunami-${safeName(batchId)}-${safeName(task.id)}`;
```

`track` 与 `cancel`/`review` 改用复合 key：

```ts
private key(batchId: string, taskId: string): string {
  return `${batchId}:${taskId}`;
}
```

`review(taskId)` 改签名为 `review(batchId: string, taskId: string)`；`this.workers.set(this.key(batchId, task.id), worker)`；`batchWorkers` 存复合 key。

`waitForTerminal` 超时分支：

```ts
const worker = [...this.workers.values()].find((w) => w.result.runId === runId);
await worker?.engine?.abort(runId).catch(() => undefined);
return "unknown";
```

并在 `monitor` 中若返回 `"unknown"` 且 `store.getRun(runId)?.status` 仍非终态，设 `result.error = "Sub-agent timed out"`。轮询间隔改为 `this.options.pollIntervalMs`（默认 50）。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run tests/multi-agent-lifecycle.test.ts tests/multi-agent-batch-view.test.ts && npm run typecheck`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/runtime/multi-agent.ts tests/multi-agent-lifecycle.test.ts
git commit -m "fix(multi-agent): isolate workers per batch and abort on timeout"
```

### Task 2: 角色系统

**Files:**
- Create: `src/runtime/subagent-roles.ts`
- Test: `tests/subagent-roles.test.ts`

**Interfaces:**
- Produces:

```ts
export interface SubagentRole {
  name: string;
  description: string;
  tools?: string[];            // 白名单；undefined 表示不额外限制
  model?: string;              // providerId
  isolation: "shared" | "worktree";
  readOnly: boolean;           // shared 且无写工具时为 true
  canSpawn: boolean;
}
export const BUILTIN_ROLES: Record<string, SubagentRole>;
export function parseRoleFile(text: string, file: string): SubagentRole; // 非法时 throw 带文件名
export function loadRoles(projectRoot: string, dataDir: string): Map<string, SubagentRole>;
```

- [ ] **Step 1: 写失败测试**

```ts
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_ROLES, loadRoles, parseRoleFile } from "../src/runtime/subagent-roles.js";

describe("subagent roles", () => {
  it("ships explore and general-purpose", () => {
    expect(BUILTIN_ROLES.explore).toMatchObject({ isolation: "shared", readOnly: true, canSpawn: false });
    expect(BUILTIN_ROLES["general-purpose"]).toMatchObject({ isolation: "worktree", readOnly: false, canSpawn: true });
  });
  it("parses frontmatter and rejects missing name", () => {
    const role = parseRoleFile("---\nname: reviewer\ndescription: Reviews\ntools: read, grep\nisolation: shared\n---\nBody", "r.md");
    expect(role).toMatchObject({ name: "reviewer", tools: ["read", "grep"], readOnly: true });
    expect(() => parseRoleFile("---\ndescription: x\n---\n", "bad.md")).toThrow(/bad\.md/);
  });
  it("project roles override user roles override builtins", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "roles-"));
    const project = path.join(root, "p");
    const data = path.join(root, "d");
    await fs.mkdir(path.join(project, ".tsunami", "agents"), { recursive: true });
    await fs.mkdir(path.join(data, "agents"), { recursive: true });
    await fs.writeFile(path.join(data, "agents", "explore.md"), "---\nname: explore\ndescription: user\n---\n");
    await fs.writeFile(path.join(project, ".tsunami", "agents", "explore.md"), "---\nname: explore\ndescription: project\n---\n");
    expect(loadRoles(project, data).get("explore")?.description).toBe("project");
    await fs.rm(root, { recursive: true, force: true });
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run tests/subagent-roles.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现** `src/runtime/subagent-roles.ts`

```ts
import fs from "node:fs";
import path from "node:path";
import { READ_ONLY_TOOL_NAMES } from "./engine-adapter.js";

export interface SubagentRole { /* 同 Interfaces */ }

export const BUILTIN_ROLES: Record<string, SubagentRole> = {
  explore: {
    name: "explore",
    description: "Read-only agent for searching and understanding code. Returns findings, never edits.",
    isolation: "shared", readOnly: true, canSpawn: false,
  },
  "general-purpose": {
    name: "general-purpose",
    description: "Agent for multi-step tasks that may edit code. Works in its own git worktree.",
    isolation: "worktree", readOnly: false, canSpawn: true,
  },
};

export function parseRoleFile(text: string, file: string): SubagentRole {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) throw new Error(`Agent role ${file} has no frontmatter`);
  const fields = new Map<string, string>();
  for (const line of match[1].split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) fields.set(line.slice(0, i).trim(), line.slice(i + 1).trim());
  }
  const name = fields.get("name");
  const description = fields.get("description");
  if (!name || !/^[a-z0-9][a-z0-9-]*$/.test(name))
    throw new Error(`Agent role ${file} needs a lowercase name`);
  if (!description) throw new Error(`Agent role ${file} needs a description`);
  const tools = fields.get("tools")?.split(",").map((t) => t.trim()).filter(Boolean);
  const isolationRaw = fields.get("isolation") ?? "worktree";
  if (isolationRaw !== "shared" && isolationRaw !== "worktree")
    throw new Error(`Agent role ${file} has invalid isolation ${isolationRaw}`);
  const readOnly = isolationRaw === "shared" &&
    (tools ?? []).every((t) => (READ_ONLY_TOOL_NAMES as readonly string[]).includes(t));
  // shared 角色若带写工具会改动父工作区，不允许
  if (isolationRaw === "shared" && !readOnly)
    throw new Error(`Agent role ${file}: shared isolation only allows read-only tools`);
  return {
    name, description, ...(tools ? { tools } : {}),
    ...(fields.get("model") ? { model: fields.get("model") } : {}),
    isolation: isolationRaw, readOnly, canSpawn: !readOnly,
  };
}

function readDir(dir: string, into: Map<string, SubagentRole>): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort()) {
    const file = path.join(dir, entry);
    const role = parseRoleFile(fs.readFileSync(file, "utf8"), file);
    into.set(role.name, role);
  }
}

export function loadRoles(projectRoot: string, dataDir: string): Map<string, SubagentRole> {
  const roles = new Map(Object.entries(BUILTIN_ROLES));
  readDir(path.join(dataDir, "agents"), roles);
  readDir(path.join(projectRoot, ".tsunami", "agents"), roles);
  return roles;
}
```

注意：测试里 `explore` 覆盖文件没有 `isolation`，默认为 `worktree`、`readOnly:false`，只断言 description，符合预期。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run tests/subagent-roles.test.ts && npm run typecheck && npm run lint`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/runtime/subagent-roles.ts tests/subagent-roles.test.ts
git commit -m "feat(subagents): add markdown agent roles"
```

### Task 3: SubagentService（同步派发、权限求交、深度）

**Files:**
- Create: `src/runtime/subagent-service.ts`
- Modify: `src/runtime/multi-agent.ts`（抽出 `createWorkspace`）
- Modify: `src/runtime/agent-engine.ts`（`start` 增加 `overrides` 参数）
- Test: `tests/subagent-service.test.ts`

**Interfaces:**
- Consumes: `loadRoles`、`SubagentRole`（Task 2）。
- Produces:

```ts
// agent-engine.ts
export interface RunOverrides { readOnly?: boolean }
start(sessionId, prompt, mode, permissionMode, providerId?, attachments?, overrides?: RunOverrides): RunSummary
// 适配器处：readOnlyTools: mode === "plan" || overrides?.readOnly === true

// multi-agent.ts
async createWorkspace(parentProjectId: string, batchId: string, taskId: string, title: string, permissionMode: PermissionMode):
  Promise<{ projectId: string; worktreePath: string; branch: string }>
// dispatchTask 改为调用它

// subagent-service.ts
export type SubagentStatus = "running" | "succeeded" | "failed" | "cancelled" | "timed_out";
export interface SubagentRecord {
  id: string; parentSessionId: string; role: string; description: string;
  sessionId: string; runId: string; projectId: string;
  worktreePath?: string; branch?: string; status: SubagentStatus;
}
export interface SubagentResult extends SubagentRecord {
  answer: string; changedFiles: string[]; diffSummary: string; error?: string;
}
export interface SpawnInput {
  description: string; prompt: string; subagent_type: string;
  run_in_background?: boolean; permission_mode?: PermissionMode; depends_on?: string[];
}
export interface ParentContext { sessionId: string; permissionMode: PermissionMode }
export interface RunStarter {
  start(sessionId: string, prompt: string, permissionMode: PermissionMode,
        overrides: RunOverrides, providerId?: string): { runId: string };
  abort(runId: string): Promise<void>;
}
export function narrowPermission(parent: PermissionMode, requested?: PermissionMode): PermissionMode;
export class SubagentService {
  constructor(deps: { store: RuntimeStore; dataDir: string; coordinator: MultiAgentCoordinator;
    runs: RunStarter; emit: (e: CoordinatorEvent) => void;
    limits?: { maxDepth?: number; maxConcurrent?: number; timeoutMs?: number; pollIntervalMs?: number } });
  roles(projectRoot: string): SubagentRole[];
  spawn(parent: ParentContext, input: SpawnInput): Promise<SubagentResult | { id: string; status: "running" }>;
  get(id: string): SubagentRecord | undefined;
  list(parentSessionId: string): SubagentRecord[];
}
```

`CoordinatorEvent` 需从 `multi-agent.ts` 导出（当前为非导出 interface）。

- [ ] **Step 1: 写失败测试**

测试用假 `RunStarter`：在 `start` 里 `store.createRun` 不需要，直接复用 `store` 建 run 并异步置终态、写入 assistant 消息。

```ts
import { describe, expect, it } from "vitest";
import { narrowPermission, SubagentService } from "../src/runtime/subagent-service.js";
// setup(): 与 multi-agent-lifecycle 相同的临时 git repo、RuntimeStore、MultiAgentCoordinator
// 返回 { store, parent, parentSession, coordinator, dataDir, cleanup }

function fakeRuns(store: RuntimeStore, answer = "done", calls: unknown[] = []) {
  return {
    start(sessionId: string, prompt: string, permissionMode: string, overrides: unknown) {
      calls.push({ sessionId, prompt, permissionMode, overrides });
      store.addMessage(sessionId, "user", prompt);
      const run = store.createRun(sessionId);
      setTimeout(() => {
        store.addMessage(sessionId, "assistant", answer);
        store.updateRun(run.id, "succeeded");
      }, 10);
      return { runId: run.id };
    },
    async abort(runId: string) { store.updateRun(runId, "cancelled"); },
  };
}

describe("narrowPermission", () => {
  it("never widens beyond the parent", () => {
    expect(narrowPermission("auto", "yolo")).toBe("auto");
    expect(narrowPermission("full", "ask")).toBe("ask");
    expect(narrowPermission("auto")).toBe("auto");
  });
});

describe("SubagentService.spawn", () => {
  it("runs explore synchronously in the parent cwd, read-only", async () => {
    const env = await setup();
    const calls: any[] = [];
    const service = new SubagentService({ store: env.store, dataDir: env.dataDir,
      coordinator: env.coordinator, runs: fakeRuns(env.store, "found it", calls),
      emit: () => {}, limits: { pollIntervalMs: 5 } });
    const result = await service.spawn(
      { sessionId: env.parentSession.id, permissionMode: "auto" },
      { description: "look", prompt: "find X", subagent_type: "explore" });
    expect(result).toMatchObject({ status: "succeeded", answer: "found it", role: "explore" });
    expect(calls[0].overrides).toEqual({ readOnly: true });
    expect(env.store.getSession((result as any).sessionId)?.projectId).toBe(env.parent.id);
    expect(env.store.getSession((result as any).sessionId)?.parentSessionId).toBe(env.parentSession.id);
    await env.cleanup();
  });

  it("gives general-purpose its own worktree", async () => {
    const env = await setup();
    const service = new SubagentService({ store: env.store, dataDir: env.dataDir,
      coordinator: env.coordinator, runs: fakeRuns(env.store), emit: () => {}, limits: { pollIntervalMs: 5 } });
    const result = (await service.spawn(
      { sessionId: env.parentSession.id, permissionMode: "full" },
      { description: "edit", prompt: "change", subagent_type: "general-purpose" })) as any;
    expect(result.worktreePath).toBeTruthy();
    expect(result.worktreePath).not.toBe(env.parent.rootPath);
    expect(result.branch).toMatch(/^tsunami-/);
    await env.cleanup();
  });

  it("rejects unknown roles, explore spawning, and depth overflow", async () => {
    const env = await setup();
    const service = new SubagentService({ store: env.store, dataDir: env.dataDir,
      coordinator: env.coordinator, runs: fakeRuns(env.store), emit: () => {},
      limits: { maxDepth: 1, pollIntervalMs: 5 } });
    const parent = { sessionId: env.parentSession.id, permissionMode: "auto" as const };
    await expect(service.spawn(parent, { description: "x", prompt: "x", subagent_type: "nope" }))
      .rejects.toThrow(/Unknown agent type/);
    const child = (await service.spawn(parent, { description: "x", prompt: "x", subagent_type: "explore" })) as any;
    await expect(service.spawn({ sessionId: child.sessionId, permissionMode: "auto" },
      { description: "y", prompt: "y", subagent_type: "explore" })).rejects.toThrow(/cannot spawn|depth/);
    await env.cleanup();
  });

  it("times out, aborts the run, and reports timed_out", async () => {
    const env = await setup();
    const store = env.store;
    const aborted: string[] = [];
    const runs = {
      start(sessionId: string) { const run = store.createRun(sessionId); return { runId: run.id }; },
      async abort(runId: string) { aborted.push(runId); store.updateRun(runId, "cancelled"); },
    };
    const service = new SubagentService({ store, dataDir: env.dataDir, coordinator: env.coordinator,
      runs, emit: () => {}, limits: { timeoutMs: 50, pollIntervalMs: 5 } });
    const result = (await service.spawn({ sessionId: env.parentSession.id, permissionMode: "auto" },
      { description: "slow", prompt: "slow", subagent_type: "explore" })) as any;
    expect(result.status).toBe("timed_out");
    expect(aborted).toEqual([result.runId]);
    await env.cleanup();
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run tests/subagent-service.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现**

`agent-engine.ts`：`start` 末尾追加 `overrides?: RunOverrides`，保存到 `this.runOverrides.set(run.id, overrides ?? {})`（新增 `private readonly runOverrides = new Map<string, RunOverrides>()`），适配器构造处改为 `readOnlyTools: mode === "plan" || this.runOverrides.get(runId)?.readOnly === true`，`includeCompatibilityTools` 同理取反；run 结束的 `finally` 中 `delete`。

`multi-agent.ts`：把 `dispatchTask` 里 worktree + childProject 创建抽成 `createWorkspace`（路径与分支规则同 Task 1），`dispatchTask` 调用它。导出 `CoordinatorEvent`。

`subagent-service.ts` 关键逻辑：

```ts
const ORDER: PermissionMode[] = ["ask", "auto", "full", "yolo"];
export function narrowPermission(parent: PermissionMode, requested?: PermissionMode): PermissionMode {
  if (!requested) return parent;
  return ORDER[Math.min(ORDER.indexOf(parent), ORDER.indexOf(requested))];
}

const TERMINAL = ["succeeded", "failed", "cancelled", "interrupted", "unknown"];
const DIFF_BUDGET = 6_000;

async spawn(parent: ParentContext, input: SpawnInput) {
  const parentSession = this.deps.store.getSession(parent.sessionId);
  if (!parentSession) throw new Error("Parent session not found");
  const project = this.deps.store.listProjects().find((p) => p.id === parentSession.projectId);
  if (!project) throw new Error("Project not found");
  const role = this.rolesMap(project.rootPath).get(input.subagent_type);
  if (!role) throw new Error(`Unknown agent type: ${input.subagent_type}. Available: ${[...this.rolesMap(project.rootPath).keys()].join(", ")}`);
  const parentRecord = this.bySession(parent.sessionId);
  if (parentRecord && !this.rolesMap(project.rootPath).get(parentRecord.role)?.canSpawn)
    throw new Error(`Agent type ${parentRecord.role} cannot spawn sub-agents`);
  const depth = this.depthOf(parent.sessionId);           // 沿 parentSessionId 链计数
  if (depth + 1 > this.maxDepth) throw new Error(`Sub-agent nesting limit reached (max depth ${this.maxDepth})`);
  const permissionMode = narrowPermission(parent.permissionMode, input.permission_mode);
  const id = `agent_${crypto.randomUUID().slice(0, 8)}`;
  let projectId = project.id, worktreePath: string | undefined, branch: string | undefined;
  if (role.isolation === "worktree") {
    const ws = await this.deps.coordinator.createWorkspace(project.id, id, "work", input.description, permissionMode);
    ({ projectId, worktreePath, branch } = ws);
  }
  const session = this.deps.store.createSession(projectId, input.description, "execute", undefined, parent.sessionId);
  const { runId } = this.deps.runs.start(session.id, this.withRolePrompt(role, input.prompt),
    permissionMode, { readOnly: role.readOnly }, role.model);
  const record: SubagentRecord = { id, parentSessionId: parent.sessionId, role: role.name,
    description: input.description, sessionId: session.id, runId, projectId,
    ...(worktreePath ? { worktreePath, branch } : {}), status: "running" };
  this.records.set(id, record);
  this.deps.emit({ type: "multi_agent.dispatched", projectId: project.id, sessionId: session.id, runId,
    payload: { agentId: id, role: role.name, parentSessionId: parent.sessionId, worktreePath } });
  const done = this.finish(record);
  this.completions.set(id, done);
  if (input.run_in_background) return { id, status: "running" as const };
  return done;
}

private async finish(record: SubagentRecord): Promise<SubagentResult> {
  const deadline = Date.now() + this.timeoutMs;
  let status = this.deps.store.getRun(record.runId)?.status;
  while (!TERMINAL.includes(status ?? "") && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, this.pollIntervalMs));
    status = this.deps.store.getRun(record.runId)?.status;
  }
  let error: string | undefined;
  if (!TERMINAL.includes(status ?? "")) {
    await this.deps.runs.abort(record.runId).catch(() => undefined);
    record.status = "timed_out"; error = "Sub-agent timed out";
  } else {
    record.status = status === "succeeded" ? "succeeded" : status === "cancelled" ? "cancelled" : "failed";
  }
  const answer = this.deps.store.listMessages(record.sessionId)
    .filter((m) => m.role === "assistant" && !m.toolName).at(-1)?.text ?? "";
  const { changedFiles, diffSummary } = record.worktreePath
    ? await this.summarizeDiff(record.worktreePath) : { changedFiles: [], diffSummary: "" };
  const result = { ...record, answer, changedFiles, diffSummary, ...(error ? { error } : {}) };
  this.deps.emit({ type: record.status === "succeeded" ? "multi_agent.completed" : "multi_agent.failed",
    sessionId: record.sessionId, runId: record.runId,
    payload: { agentId: record.id, status: record.status, parentSessionId: record.parentSessionId } });
  return result;
}
```

`summarizeDiff` 用 `GitService.run(worktree, ["add", "-A"])` 前不改索引：改用 `git status --porcelain` 取文件列表、`git diff HEAD` 取内容（worker 未提交），截断到 `DIFF_BUDGET` 并追加 `\n[truncated]`。`withRolePrompt` 把角色 Markdown 正文（`SubagentRole` 增加 `instructions: string`，内置角色给一句说明）放在任务前：`${role.instructions}\n\n## Task\n${prompt}`。`parseRoleFile` 同步把 frontmatter 之后的正文存入 `instructions`（Task 2 的测试不受影响）。

并发上限：`spawn` 开头若同一 `parentSessionId` 下 running 数 ≥ `maxConcurrent`（默认 3），`await` 最早的 completion 再继续（排队而非报错）。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run tests/subagent-service.test.ts tests/subagent-roles.test.ts tests/multi-agent-lifecycle.test.ts && npm run typecheck && npm run lint`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/runtime/subagent-service.ts src/runtime/subagent-roles.ts src/runtime/multi-agent.ts src/runtime/agent-engine.ts tests/subagent-service.test.ts
git commit -m "feat(subagents): add subagent service with role-scoped permissions"
```

### Task 4: 工具层与 Engine 接入（同步 `agent` 可用）

**Files:**
- Create: `src/runtime/subagent-tools.ts`
- Modify: `src/runtime/mcp-tool-source.ts`（`composeToolProviders`）
- Modify: `src/runtime/agent-engine.ts`（`setSubagents`，每 run 构造 provider）
- Modify: `src/runtime/host.ts`（装配 SubagentService）
- Test: `tests/subagent-tools.test.ts`

**Interfaces:**
- Consumes: `SubagentService`、`ParentContext`（Task 3）。
- Produces:

```ts
// mcp-tool-source.ts
export function composeToolProviders(...providers: (McpAgentToolProvider | undefined)[]): McpAgentToolProvider | undefined;
// 按工具名路由 callTool；重名时先出现者优先

// subagent-tools.ts
export const SUBAGENT_TOOL_NAMES = ["agent", "send_message", "wait_agents", "cancel_agent", "merge_agent"] as const;
export function createSubagentToolProvider(service: SubagentService, parent: ParentContext, projectRoot: string): McpAgentToolProvider;

// agent-engine.ts
setSubagents(service: SubagentService | undefined): void
```

本任务只实现 `agent` 工具；其余四个名字在 Task 5、6 加入 `listTools`。

- [ ] **Step 1: 写失败测试**

```ts
import { describe, expect, it } from "vitest";
import { composeToolProviders } from "../src/runtime/mcp-tool-source.js";
import { createSubagentToolProvider } from "../src/runtime/subagent-tools.js";

describe("composeToolProviders", () => {
  it("routes calls by tool name", async () => {
    const a = { listTools: async () => [{ name: "x", description: "", parameters: {} }], callTool: async () => "A" };
    const b = { listTools: async () => [{ name: "y", description: "", parameters: {} }], callTool: async () => "B" };
    const c = composeToolProviders(a, undefined, b)!;
    expect((await c.listTools()).map((t) => t.name)).toEqual(["x", "y"]);
    expect(await c.callTool("y", {})).toBe("B");
    await expect(c.callTool("z", {})).rejects.toThrow(/not available/);
  });
});

describe("subagent tool provider", () => {
  it("lists agent with role descriptions and forwards spawn", async () => {
    const spawned: unknown[] = [];
    const service = {
      roles: () => [{ name: "explore", description: "Read-only search" }],
      spawn: async (parent: unknown, input: unknown) => { spawned.push({ parent, input });
        return { id: "agent_1", status: "succeeded", answer: "ok", changedFiles: [], diffSummary: "" }; },
    } as any;
    const provider = createSubagentToolProvider(service, { sessionId: "s1", permissionMode: "auto" }, "/repo");
    const tools = await provider.listTools();
    const agent = tools.find((t) => t.name === "agent")!;
    expect(agent.description).toContain("explore: Read-only search");
    const out = await provider.callTool("agent", { description: "d", prompt: "p", subagent_type: "explore" });
    expect(out).toMatchObject({ agentId: "agent_1", status: "succeeded", answer: "ok" });
    expect(spawned[0]).toMatchObject({ parent: { sessionId: "s1" } });
  });
  it("rejects missing required arguments", async () => {
    const provider = createSubagentToolProvider({ roles: () => [] } as any, { sessionId: "s", permissionMode: "auto" }, "/r");
    await expect(provider.callTool("agent", { prompt: "p" })).rejects.toThrow(/description/);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run tests/subagent-tools.test.ts`
Expected: FAIL（导出不存在）

- [ ] **Step 3: 实现**

`composeToolProviders`：

```ts
export function composeToolProviders(
  ...providers: (McpAgentToolProvider | undefined)[]
): McpAgentToolProvider | undefined {
  const present = providers.filter((p): p is McpAgentToolProvider => Boolean(p));
  if (present.length === 0) return undefined;
  const owner = new Map<string, McpAgentToolProvider>();
  return {
    async listTools(signal) {
      owner.clear();
      const all: McpAgentTool[] = [];
      for (const provider of present)
        for (const tool of await provider.listTools(signal))
          if (!owner.has(tool.name)) { owner.set(tool.name, provider); all.push(tool); }
      return all;
    },
    callTool(name, args, signal) {
      const provider = owner.get(name);
      if (!provider) return Promise.reject(new Error(`Tool is not available: ${name}`));
      return provider.callTool(name, args, signal);
    },
  };
}
```

`subagent-tools.ts`：

```ts
function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`${key} is required`);
  return value;
}

export function createSubagentToolProvider(service, parent, projectRoot): McpAgentToolProvider {
  return {
    async listTools() {
      const roles = service.roles(projectRoot).map((r) => `- ${r.name}: ${r.description}`).join("\n");
      return [{
        name: "agent",
        description: [
          "Launch a sub-agent to handle a task autonomously. Returns its final answer.",
          "Agents with worktree isolation work on their own git branch; review the returned diff and use merge_agent to bring changes back.",
          "Set run_in_background to continue working; you will be notified when it finishes.",
          "Available agent types:", roles,
        ].join("\n"),
        parameters: {
          type: "object",
          properties: {
            description: { type: "string", description: "Short (3-5 word) task label" },
            prompt: { type: "string", description: "Complete, self-contained instructions" },
            subagent_type: { type: "string" },
            run_in_background: { type: "boolean" },
            permission_mode: { type: "string", enum: ["ask", "auto", "full", "yolo"] },
            depends_on: { type: "array", items: { type: "string" } },
          },
          required: ["description", "prompt", "subagent_type"],
        },
      }];
    },
    async callTool(name, args) {
      if (name !== "agent") throw new Error(`Tool is not available: ${name}`);
      const result = await service.spawn(parent, {
        description: requireString(args, "description"),
        prompt: requireString(args, "prompt"),
        subagent_type: requireString(args, "subagent_type"),
        ...(args.run_in_background === true ? { run_in_background: true } : {}),
        ...(typeof args.permission_mode === "string" ? { permission_mode: args.permission_mode as PermissionMode } : {}),
        ...(Array.isArray(args.depends_on) ? { depends_on: args.depends_on.filter((d): d is string => typeof d === "string") } : {}),
      });
      return toToolResult(result);
    },
  };
}

function toToolResult(result) {
  const { id, ...rest } = result as Record<string, unknown>;
  return { agentId: id, ...rest };
}
```

`agent-engine.ts`：新增 `private subagents?: SubagentService` 与 `setSubagents`。在 `startMcpToolEndpoint` 调用处替换 provider：

```ts
const toolProvider = mode === "plan" ? undefined : composeToolProviders(
  this.mcpTools,
  this.subagents
    ? createSubagentToolProvider(this.subagents, { sessionId: session.id, permissionMode }, cwd)
    : undefined,
);
const mcpEndpoint = toolProvider
  ? await startMcpToolEndpoint(toolProvider, this.controllers.get(runId)?.signal).catch(() => undefined)
  : undefined;
```

只读子代理（`readOnlyTools`）会被扩展拦截所有 `mcp_*` 工具，因此 explore 无法再派子代理，与角色一致。

`host.ts`：构造 coordinator 后：

```ts
this.subagents = new SubagentService({
  store: this.store, dataDir, coordinator: this.coordinator,
  runs: {
    start: (sessionId, prompt, permissionMode, overrides, providerId) => {
      const engine = this.subagentEngine();
      return { runId: engine.start(sessionId, prompt, "execute", permissionMode, providerId, undefined, overrides).id };
    },
    abort: (runId) => this.subagentEngine().abort(runId),
  },
  emit: (event) => this.emit(event),
});
```

`subagentEngine()` 懒建一个专用 `AgentEngine`（与 coordinator 的 `createEngine` 相同构造参数，approval 用 `this.requestApproval`），并对它调用 `setMcpTools(this.mcpAgentTools())` 与 `setSubagents(this.subagents)`。在 Host 设置主 engine 的两处 `engine.setMcpTools(...)`（约 `host.ts:1387`、`host.ts:1452`）后追加 `engine.setSubagents(this.subagents)`。

审批标注：`requestApproval` 的入参含 `sessionId`，在 Host 发 `approval.requested` 前查 `this.subagents.forSession(sessionId)`（把 Task 3 的私有 `bySession` 改为 public 并重命名为 `forSession`），存在时在 payload 加 `subagent: { agentId, role, parentSessionId }`。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run tests/subagent-tools.test.ts tests/subagent-service.test.ts tests/mcp-host-lifecycle.test.ts && npm run typecheck && npm run lint`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/runtime/subagent-tools.ts src/runtime/mcp-tool-source.ts src/runtime/agent-engine.ts src/runtime/host.ts src/runtime/subagent-service.ts tests/subagent-tools.test.ts
git commit -m "feat(subagents): expose agent tool to the engine"
```

### Task 5: 后台模式与通知

**Files:**
- Modify: `src/runtime/subagent-service.ts`、`src/runtime/subagent-tools.ts`、`src/runtime/agent-engine.ts`
- Test: `tests/subagent-service.test.ts`、`tests/subagent-tools.test.ts`

**Interfaces:**
- Produces:

```ts
// SubagentService
wait(parentSessionId: string, ids: string[], timeoutMs?: number): Promise<SubagentResult[]>;
cancel(parentSessionId: string, id: string): Promise<SubagentRecord>;
sendMessage(parentSessionId: string, id: string, message: string): Promise<SubagentResult | { id: string; status: "queued" }>;
cancelChildren(parentSessionId: string): Promise<void>;
drainNotifications(parentSessionId: string): string[];   // 取出并清空
forSession(sessionId: string): SubagentRecord | undefined;
```

- [ ] **Step 1: 写失败测试**（追加到 `tests/subagent-service.test.ts`，复用 `setup`、`fakeRuns`）

```ts
it("background agents notify the parent once and can be awaited", async () => {
  const env = await setup();
  const service = new SubagentService({ store: env.store, dataDir: env.dataDir, coordinator: env.coordinator,
    runs: fakeRuns(env.store, "bg done"), emit: () => {}, limits: { pollIntervalMs: 5 } });
  const parent = { sessionId: env.parentSession.id, permissionMode: "auto" as const };
  const started = (await service.spawn(parent, { description: "bg", prompt: "p",
    subagent_type: "explore", run_in_background: true })) as any;
  expect(started.status).toBe("running");
  const [result] = await service.wait(parent.sessionId, [started.id]);
  expect(result.answer).toBe("bg done");
  const notes = service.drainNotifications(parent.sessionId);
  expect(notes).toHaveLength(1);
  expect(notes[0]).toContain(started.id);
  expect(service.drainNotifications(parent.sessionId)).toEqual([]);
  await env.cleanup();
});

it("send_message continues the same session", async () => {
  const env = await setup();
  const calls: any[] = [];
  const service = new SubagentService({ store: env.store, dataDir: env.dataDir, coordinator: env.coordinator,
    runs: fakeRuns(env.store, "again", calls), emit: () => {}, limits: { pollIntervalMs: 5 } });
  const parent = { sessionId: env.parentSession.id, permissionMode: "auto" as const };
  const first = (await service.spawn(parent, { description: "a", prompt: "p", subagent_type: "explore" })) as any;
  const second = (await service.sendMessage(parent.sessionId, first.id, "follow up")) as any;
  expect(calls[1].sessionId).toBe(first.sessionId);
  expect(second.answer).toBe("again");
  await expect(service.sendMessage("other-session", first.id, "x")).rejects.toThrow(/not found/);
  await env.cleanup();
});

it("cancelChildren aborts running agents of a parent", async () => {
  const env = await setup();
  const store = env.store;
  const aborted: string[] = [];
  const runs = { start: (sessionId: string) => ({ runId: store.createRun(sessionId).id }),
    abort: async (runId: string) => { aborted.push(runId); store.updateRun(runId, "cancelled"); } };
  const service = new SubagentService({ store, dataDir: env.dataDir, coordinator: env.coordinator,
    runs, emit: () => {}, limits: { pollIntervalMs: 5 } });
  const parent = { sessionId: env.parentSession.id, permissionMode: "auto" as const };
  const bg = (await service.spawn(parent, { description: "a", prompt: "p",
    subagent_type: "explore", run_in_background: true })) as any;
  await service.cancelChildren(parent.sessionId);
  expect(aborted).toContain(bg.runId);
  await env.cleanup();
});
```

在 `tests/subagent-tools.test.ts` 追加：`listTools` 名称等于 `["agent", "send_message", "wait_agents", "cancel_agent"]`，且 `callTool("wait_agents", { ids: ["a"] })` 调用 `service.wait("s1", ["a"], undefined)`。

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run tests/subagent-service.test.ts tests/subagent-tools.test.ts`
Expected: FAIL（方法不存在）

- [ ] **Step 3: 实现**

- 所有按 id 的操作都校验 `record.parentSessionId === parentSessionId`，否则 `throw new Error(\`Sub-agent not found: ${id}\`)`，防止跨会话操作。
- `finish` 末尾：若 spawn 时 `run_in_background`，向 `this.notifications.get(parentSessionId)` 推入
  `` `<subagent-notification agentId="${id}" status="${status}">\n${answer.slice(0, 2000)}\n</subagent-notification>` ``，并 emit `multi_agent.notification`（UI 用）。
- `wait`：`Promise.race([Promise.all(ids.map(completion)), timeout])`，超时返回当前 `get(id)` 状态（不 abort）；被 wait 取回的后台结果从通知队列中移除对应条目，避免重复。
- `sendMessage`：记录 running 时把消息推入 `pending.get(id)`，在 `finish` 结束后自动 `sendMessage` 续跑并返回 `{ id, status: "queued" }`；否则直接 `runs.start(record.sessionId, message, permissionMode, { readOnly }, model)`，更新 `record.runId`、`status="running"`，返回新的 `finish(record)`。permissionMode 与 readOnly 存在 record 上（`SubagentRecord` 增加 `permissionMode`、`readOnly`、`model?`、`background`）。
- `cancel(parentSessionId, id)`：`await runs.abort(record.runId)`，返回更新后的记录。`discard` 参数在 Task 6 加入。
- `cancelChildren`：对该父会话下所有 running 记录调用 `cancel`，并递归 `cancelChildren(child.sessionId)`。
- `depends_on`：spawn 前 `await Promise.all(depends_on.map(completion))`；任一依赖非 succeeded 时直接返回 `status: "failed"`、`error: "A dependency failed"`（不启动 run）；否则把依赖的 `answer` 与 `diffSummary` 按 6000 字符平分预算附加到 prompt，文案沿用 `multi-agent.ts` `withDependencyContext`。
- `agent-engine.ts`：
  - 发起首个 attempt 前，`const notes = this.subagents?.drainNotifications(session.id) ?? []`，非空时 `message = [...notes, prompt].join("\n\n")`。
  - `abort(runId)` 中取得 run 的 sessionId 后调用 `void this.subagents?.cancelChildren(sessionId)`。
- `subagent-tools.ts`：加入 `send_message`（`to`, `message`）、`wait_agents`（`ids`, `timeout_ms?`）、`cancel_agent`（`id`）三个工具的 schema 与分发。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run tests/subagent-service.test.ts tests/subagent-tools.test.ts && npm run typecheck && npm run lint`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/runtime/subagent-service.ts src/runtime/subagent-tools.ts src/runtime/agent-engine.ts tests/subagent-service.test.ts tests/subagent-tools.test.ts
git commit -m "feat(subagents): add background agents, notifications and follow-ups"
```

### Task 6: `merge_agent`、丢弃与 UI

**Files:**
- Modify: `src/runtime/git.ts`、`src/runtime/subagent-service.ts`、`src/runtime/subagent-tools.ts`、`src/runtime/host.ts`、`src/renderer/GoalPanel.tsx`
- Test: `tests/subagent-merge.test.ts`

**Interfaces:**
- Produces:

```ts
// git.ts (GitService)
isClean(cwd: string): Promise<boolean>;                         // git status --porcelain 为空
merge(cwd: string, branch: string): Promise<{ ok: true } | { ok: false; conflicts: string[] }>;
deleteBranch(cwd: string, branch: string): Promise<GitResult>;  // git branch -D

// SubagentService
merge(parentSessionId: string, id: string, approve: () => Promise<boolean>):
  Promise<{ merged: true; commit: string } | { merged: false; reason: string; conflicts?: string[] }>;
cancel(parentSessionId: string, id: string, discard?: boolean): Promise<SubagentRecord>;  // 扩展第三参数
```

- [ ] **Step 1: 写失败测试** `tests/subagent-merge.test.ts`

复用 Task 3 的 `setup`（抽到 `tests/subagent-fixture.ts` 导出 `setup` 与 `fakeRuns`，同时让 Task 3/5 的测试改为从这里导入）。`fakeRuns` 增加可选 `edit?: (cwd: string) => Promise<void>`：在置终态前对子 session 所属 project 的 rootPath 调用。

```ts
it("merges a clean worker branch and removes the worktree", async () => {
  const env = await setup();
  const service = new SubagentService({ store: env.store, dataDir: env.dataDir, coordinator: env.coordinator,
    runs: fakeRuns(env.store, "ok", [], async (cwd) => fs.writeFile(path.join(cwd, "new.txt"), "x\n")),
    emit: () => {}, limits: { pollIntervalMs: 5 } });
  const parent = { sessionId: env.parentSession.id, permissionMode: "full" as const };
  const r = (await service.spawn(parent, { description: "w", prompt: "p", subagent_type: "general-purpose" })) as any;
  expect(r.changedFiles).toContain("new.txt");
  const out = await service.merge(parent.sessionId, r.id, async () => true);
  expect(out.merged).toBe(true);
  expect(await fs.readFile(path.join(env.parent.rootPath, "new.txt"), "utf8")).toBe("x\n");
  await expect(fs.stat(r.worktreePath)).rejects.toThrow();
  await env.cleanup();
});

it("refuses when the parent tree is dirty or approval is denied", async () => {
  // spawn 同上；在父 repo 写 dirty.txt 后 merge → { merged:false, reason:/uncommitted/ }
  // 删除 dirty.txt 后 approve 返回 false → { merged:false, reason:/denied/ }，worktree 仍存在
});

it("aborts on conflict and reports files", async () => {
  // worker 修改 README.md 为 "worker\n"；spawn 结束后在父 repo 把 README.md 改为 "parent\n" 并 commit
  // merge → { merged:false, conflicts:["README.md"] }；父 repo `git status --porcelain` 为空
});

it("discard removes worktree and branch", async () => {
  // spawn general-purpose；cancel(parent, id, true)；worktree 不存在；`git branch --list <branch>` 为空
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run tests/subagent-merge.test.ts`
Expected: FAIL（`merge` 不存在）

- [ ] **Step 3: 实现**

`git.ts`：

```ts
async isClean(cwd: string): Promise<boolean> {
  const r = await this.run(cwd, ["status", "--porcelain"]);
  return r.ok && r.stdout.trim() === "";
}

async merge(cwd: string, branch: string): Promise<{ ok: true } | { ok: false; conflicts: string[] }> {
  const r = await this.run(cwd, ["merge", "--no-ff", "--no-edit", branch], 120_000);
  if (r.ok) return { ok: true };
  const u = await this.run(cwd, ["diff", "--name-only", "--diff-filter=U"]);
  await this.run(cwd, ["merge", "--abort"]);
  return { ok: false, conflicts: u.stdout.split(/\r?\n/).filter(Boolean) };
}

async deleteBranch(cwd: string, branch: string): Promise<GitResult> {
  return this.run(cwd, ["branch", "-D", branch]);
}
```

`SubagentService.merge`：

```ts
const record = this.owned(parentSessionId, id);
if (!record.worktreePath || !record.branch) return { merged: false, reason: "Only worktree agents can be merged" };
if (record.status === "running") return { merged: false, reason: "Sub-agent is still running" };
const root = this.projectRootOf(parentSessionId);
if (!(await this.git.isClean(root)))
  return { merged: false, reason: "Parent working tree has uncommitted changes; commit or stash them first" };
// worker 的改动未提交：先在其 worktree 内提交
await this.git.run(record.worktreePath, ["add", "-A"]);
if (!(await this.git.isClean(record.worktreePath)))
  await this.git.run(record.worktreePath, ["commit", "-qm", `tsunami: ${record.description}`]);
if (!(await approve())) return { merged: false, reason: "Merge was denied" };
const out = await this.git.merge(root, record.branch);
if (!out.ok) return { merged: false, reason: "Merge conflict; the merge was aborted", conflicts: out.conflicts };
const head = (await this.git.run(root, ["rev-parse", "HEAD"])).stdout.trim();
await this.removeWorkspace(record);   // removeWorktree(root, path, true) + deleteBranch
this.deps.emit({ type: "multi_agent.merged", sessionId: record.sessionId, payload: { agentId: id, parentSessionId, commit: head } });
return { merged: true, commit: head };
```

worker 提交需要作者信息：父 repo 若无 user 配置会失败，此时返回 `{ merged:false, reason: <stderr> }`（检查 commit 结果 `ok`）。

`cancel(..., discard)`：abort 后若 `discard && record.worktreePath`，`removeWorkspace(record)` 并 emit `multi_agent.discarded`。

`subagent-tools.ts`：加入 `merge_agent`（`id`），`approve` 由 provider 构造参数注入：`createSubagentToolProvider(service, parent, projectRoot, approve?: (req: ApprovalRequest) => Promise<boolean>)`；调用时传 `() => approve({ tool: "merge_agent", args: { id }, risk: "Merges a sub-agent branch into the working tree." })`。未注入时拒绝（默认拒绝原则）。`cancel_agent` 增加 `discard?: boolean`。AgentEngine 构造 provider 时传入 `(req) => this.approval({ ...req, runId, sessionId: session.id })`。

`host.ts`：新增 RPC `mergeAgent`（`parentSessionId`, `agentId`，approve 为 `async () => true`，因为是用户在 UI 点击）与 `discardAgent`。

`GoalPanel.tsx`：在 batch 视图的归约里处理 `multi_agent.merged` / `multi_agent.discarded`（状态显示为 merged / discarded）；对带 `worktreePath` 且已结束的 agent 行显示「合并」「丢弃」按钮，调用上述 RPC。沿用文件现有的 `text` 本地化表，新增 `merge`、`discard`、`merged`、`discarded` 四个中英文案。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run tests/subagent-merge.test.ts tests/subagent-service.test.ts tests/multi-agent-batch-view.test.ts && npm run typecheck && npm run lint`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/runtime/git.ts src/runtime/subagent-service.ts src/runtime/subagent-tools.ts src/runtime/agent-engine.ts src/runtime/host.ts src/renderer/GoalPanel.tsx tests/subagent-merge.test.ts tests/subagent-fixture.ts tests/subagent-service.test.ts
git commit -m "feat(subagents): merge and discard worker branches"
```

### Task 7: 持久化与崩溃恢复

**Files:**
- Modify: `src/runtime/store.ts`、`src/runtime/subagent-service.ts`、`src/runtime/host.ts`
- Test: `tests/subagent-recovery.test.ts`

**Interfaces:**
- Produces:

```ts
// store.ts
saveSubagent(record: SubagentRecord & { background: boolean }): void;   // upsert，表 subagents
listSubagents(filter?: { status?: string }): Array<SubagentRecord & { background: boolean }>;
// SubagentService
recover(resume: (runId: string) => void): string[];   // 返回恢复的 agentId
```

- [ ] **Step 1: 写失败测试**

```ts
it("restores records, resumes interrupted runs and still notifies the parent", async () => {
  const env = await setup();
  const s1 = new SubagentService({ store: env.store, dataDir: env.dataDir, coordinator: env.coordinator,
    runs: { start: (sid) => ({ runId: env.store.createRun(sid).id }), abort: async () => {} },
    emit: () => {}, limits: { pollIntervalMs: 5 } });
  const parent = { sessionId: env.parentSession.id, permissionMode: "auto" as const };
  const bg = (await s1.spawn(parent, { description: "a", prompt: "p",
    subagent_type: "explore", run_in_background: true })) as any;
  env.store.updateRun(bg.runId, "interrupted");            // 模拟进程崩溃
  const resumed: string[] = [];
  const s2 = new SubagentService({ store: env.store, dataDir: env.dataDir, coordinator: env.coordinator,
    runs: { start: () => ({ runId: "" }), abort: async () => {} }, emit: () => {}, limits: { pollIntervalMs: 5 } });
  expect(s2.recover((runId) => { resumed.push(runId); env.store.addMessage(bg.sessionId, "assistant", "resumed");
    env.store.updateRun(runId, "succeeded"); })).toEqual([bg.id]);
  expect(resumed).toEqual([bg.runId]);
  const [r] = await s2.wait(parent.sessionId, [bg.id]);
  expect(r.answer).toBe("resumed");
});

it("marks runs stuck mid-tool as failed without resuming", async () => {
  // 同上但 updateRun(bg.runId, "unknown")；recover 不调用 resume；get(id).status === "failed"
  // drainNotifications 含 "outcome is uncertain"
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run tests/subagent-recovery.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

- `store.ts`：按文件现有迁移方式新增表：

```sql
CREATE TABLE IF NOT EXISTS subagents (
  id TEXT PRIMARY KEY,
  parent_session_id TEXT NOT NULL,
  data TEXT NOT NULL,          -- JSON 序列化的记录
  status TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

- `SubagentService`：记录每次状态变化时 `store.saveSubagent`。`recover`：遍历 `status = 'running'` 的记录，按 run 状态分三类处理：
  - `interrupted`：调用 `resume(runId)` 后重新 `finish`；
  - `unknown`：标记 failed，error 为 `"Sub-agent stopped during a tool call; its outcome is uncertain and it was not resumed"`，后台记录推入通知；
  - 已终态：直接 `finish` 以产出结果与通知。
- `host.ts`：在现有 `this.coordinator.recover()` 旁调用 `this.subagents.recover((runId) => this.subagentEngine().resume(runId))`，失败时发 `multi_agent.recovery_failed`（沿用现有事件）。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run tests/subagent-recovery.test.ts tests/host-reliability.test.ts && npm run typecheck && npm run lint`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/runtime/store.ts src/runtime/subagent-service.ts src/runtime/host.ts tests/subagent-recovery.test.ts
git commit -m "feat(subagents): persist and recover sub-agents"
```

### Task 8: 全量验证

- [ ] **Step 1:** Run: `npm run typecheck && npm run lint && npm test` Expected: 全部 PASS（记录任何与本改动无关的既有失败，不在本计划内修复）
- [ ] **Step 2:** Run: `npm run build` Expected: 成功
- [ ] **Step 3:** 用真实 provider 手动冒烟：主会话中要求"用 explore 子代理找出 X"，确认 UI 出现子会话且主代理收到结论；再要求 general-purpose 改一个文件并 `merge_agent`。
