# TSUNAMI 仓库审查

审查日期：2026-09-23（Asia/Shanghai）  
审查范围：`D:\codexproject\TsunamiAI`、`pi` 参考仓库、`vault` 参考仓库。  
事实源：根目录 [BUILD_SPEC.md](BUILD_SPEC.md)；`pi/AGENTS.md` 适用于对 pi 源码的任何修改。

## 结论摘要

- 当前根目录不是 Git 仓库，只有需求文件和两个独立的 Git 仓库：`pi` 与 `vault`。
- 两个参考仓库在审查时均为干净工作树。本次审查没有修改其文件，也没有安装或升级其依赖。
- 用户已明确产品名为 **TSUNAMI**。BUILD_SPEC 中的临时名 Aster 因此被产品名覆盖；应用 ID、图标、数据目录和品牌文案必须集中配置。
- 审查开始时根目录没有 Electron/React/Vite 应用、共享契约、Runtime Host 或安装工程；随后主 Agent 已在根目录开始添加 TSUNAMI 产品层（当前可见 `package.json`、`tsconfig*.json`、`vite.config.ts` 和 `src/shared/contracts.ts`）。这些并行实现不改变下方参考源码基线，且仍需按验收矩阵验证。
- 本文件和同目录的实施记录是初始事实基线，不表示功能已实现或已验证。

## 工作区与 Git 状态

| 路径 | 实际仓库 | HEAD | 标签/描述 | 分支状态 | 未提交修改 |
|---|---|---|---|---|---|
| 根目录 | 否 | — | — | — | — |
| `pi` | 是 | `002fc8385268300ca91a5fc95f935c2afbbdac02` | `v0.87.1-12-g002fc8385` | `main...origin/main` | 无 |
| `vault` | 是 | `051a5ee8bffc6cb45295cc258a4cfc48182f9df5` | `v0.1.0` | `main...origin/main` | 无 |

审查时记录的提交信息：

- pi：`feat: expose provider stream events to extensions (#9901)`，2026-09-23T16:03:30+02:00。
- Vault：`docs: update README with complete P1/P2 feature status and new feature documentation`，2026-05-09T14:38:17+08:00。

根目录没有 `AGENTS.md`；发现并完整读取的适用规则是 `pi/AGENTS.md`。Vault 没有单独的 AGENTS.md。

## pi 参考源码审查

### 包和依赖事实

pi 根 `package.json` 是 npm workspace（lockfile v3），根版本为 `0.0.3`；核心工作区包均为 `0.87.1`。Node 引擎约束是 `>=22.19.0`，审查机实际为 Node `v24.8.0`、npm `11.6.0`。`pi/node_modules` 已存在。

相关包：

| 包 | 版本 | 责任 | 事实入口 |
|---|---:|---|---|
| `@earendil-works/pi-ai` | 0.87.1 | Provider、规范化消息、流式协议、模型和认证 | `packages/ai/src/api/*`, `packages/ai/src/providers/*`, `packages/ai/src/auth/*` |
| `@earendil-works/pi-agent-core` | 0.87.1 | Agent 循环、工具调用、会话状态 | `packages/agent/src/agent-loop.ts`, `packages/agent/src/harness/*` |
| `@earendil-works/pi-coding-agent` | 0.87.1 | SDK、Coding Agent 工具、Skills、Extensions、会话管理 | `packages/coding-agent/src/core/sdk.ts`, `src/core/session-manager.ts` |
| `@earendil-works/pi-durable` | 0.87.1 | Durable conversation/task/document 记录，Memory/JSONL/SQLite storage | `packages/durable/src/*` |
| `@earendil-works/pi-session-backend-sqlite-node` | 0.87.1 | Node SQLite Session backend | `packages/session-backends/sqlite-node/src/*` |
| `@earendil-works/pi-protocol` | 0.87.1 | 实验性 CBOR framed routed protocol | `packages/protocol/src/*` |
| `@earendil-works/pi-client` | 0.87.1 | 远程 Session client 与 Unix transport | `packages/client/src/*` |
| `@earendil-works/pi-server` | 0.87.1 | 实验性本地 server、Session attachment routing、Unix transport | `packages/server/src/*` |

锁文件为 `pi/package-lock.json`；未发现需要混用的其他锁文件。参考仓库许可证为 MIT（`pi/LICENSE`）。

### 已确认可复用能力

- **三协议底层实现**：`pi-ai` 已分别实现 `openai-completions`、`openai-responses` 和 `anthropic-messages` 的 stream/streamSimple、工具调用、增量事件和结果处理。对应文件为 `packages/ai/src/api/openai-completions.ts`、`openai-responses.ts`、`anthropic-messages.ts`。
- **模型与认证抽象**：`Provider`/`Models` 类型负责模型目录、API/凭据解析、`stream`/`complete`；`packages/ai/src/providers/openai.ts`、`openai-codex.ts`、`anthropic.ts` 是实际 provider 工厂。`Models.login`、`logout`、OAuth refresh 和 credential store 由源码提供。
- **ChatGPT/Codex OAuth**：`packages/ai/src/auth/oauth/openai-codex.ts` 包含浏览器回调、state、PKCE、设备码轮询、取消/超时和 token refresh；provider 使用 `openai-codex-responses`，base URL 为 `https://chatgpt.com/backend-api`。这条订阅认证与 OpenAI API key 是两条不同路径。
- **真实 Agent 循环**：`createAgentSession()`、`AgentSession`、`createAgentSessionRuntime()` 和 `AgentSessionRuntime` 在 `packages/coding-agent/src/core/sdk.ts`/`agent-session-runtime.ts` 暴露。`pi-agent-core` 的循环会处理 message/stream/tool execution 事件，并支持并行或顺序工具调用。
- **工具**：coding-agent 已有 read、write、edit、find、grep、ls、bash 和 Windows PowerShell 工具工厂；可通过 SDK 选择工具、注册 custom tools，并用统一的 tool event 观察执行。
- **会话和压缩**：`SessionManager`、JSONL/session tree、分支、导出、恢复和 compaction 位于 `packages/coding-agent/src/core/session-manager.ts` 与 `src/core/compaction/*`。`pi-durable` 另外提供 SQLite/JSONL durable storage；SQLite Session backend 是一文件一个 Session 的 Node 实现。
- **Skills/Extensions**：`core/skills.ts`、`core/resource-loader.ts` 支持全局 `~/.pi/agent/skills`、项目 `.pi/skills`、额外路径、`SKILL.md` frontmatter 校验、source/collision diagnostics、按需正文加载和 `disable-model-invocation`。Extension loader/runtime 可注册 tools、commands、hooks、UI 交互和资源。
- **Windows 执行支持**：`src/utils/shell.ts` 有 PowerShell 配置（优先 `pwsh.exe`，再 `powershell.exe`）、Git Bash 检测、Windows path 查找；`killProcessTree()` 使用 `taskkill /F /T` 清理进程树。`coding-agent` 还包含 Windows native self-update 辅助和 binary build 脚本。
- **进程协议基础**：`pi-protocol` 提供版本握手、server/session/attachment route、CBOR framing、取消和 bounded frame；`pi-client`/`pi-server` 当前公开的是 Unix transport。它们是实验性协议，peer authentication 和 Windows named pipe 仍需 TSUNAMI 适配层实现。

### 适配边界和未确认项

- pi 的服务/协议包明确将 server/worker lifecycle、认证策略和业务 service schema 留给宿主应用。TSUNAMI 不能把 RPC/CLI 文本当作 SDK；必须由 Runtime Host 直接持有 session、工具和事件。
- pi 当前公开的 transport 是 Unix socket，未发现 Windows named pipe 实现。TSUNAMI 在 Windows 上需要独立的 named-pipe transport/IPC 封装，并保留 Unix socket 抽象供其他平台。
- pi 的 `getShellConfig()` 在 Windows 侧优先 Git Bash；TSUNAMI 的产品要求是 PowerShell-first，因此 Host 默认调用 `createPowerShellTool`/PowerShell 配置，并把 Git Bash 作为显式可选 shell。
- 参考源码没有 TSUNAMI 的 Electron UI、应用级 SQLite、Vault adapter、Scheduler、Browser/Attachment 产品层或 NSIS 配置；这些不能被描述为已有能力。

## Vault 参考源码审查

### 包和依赖事实

`vault/package.json`：名称 `vault`、版本 `0.1.0`、CommonJS、Node/TypeScript 项目；锁文件为 `vault/package-lock.json`（lockfile v3），`vault/node_modules` 已存在。关键依赖为 `better-sqlite3` `^12.9.0`、Fastify 5、Zod 4、`@modelcontextprotocol/sdk` `^1.29.0`、Commander 14；README 和 package manifest 均声明 ISC license，仓库根目录未发现独立 LICENSE 文件。上游 remote 是 `https://github.com/RavenholmAlpha/vault`。

### 已确认可复用能力

- `src/core/index.ts` 导出并实例化 Task、Run、ScopeLease、Artifact、Commit、Snapshot、Workspace、Event、Conflict、EntityIndex、Search、GitAssociation、Auth、Stats services。
- `src/storage/db.ts` 使用 `better-sqlite3`，开启 WAL、busy timeout 和 foreign keys；初始化 tasks、workspaces、agent_runs、scopes、leases、commits、artifacts、event_logs、git_associations、api_keys 等表，并尝试启用 FTS5。
- `src/storage/artifact_fs.ts` 提供内容寻址 Artifact 文件存储；Commit/Artifact 写入有 idempotency/content hash 约束，Snapshot 支持版本冲突检查，Scope Lease 有 TTL/heartbeat/release。
- `src/api/server.ts` 提供 localhost HTTP API（默认 `/api/v1`）；`src/mcp/server.ts` 使用官方 MCP SDK 通过 stdio 暴露任务、run、snapshot、scope、commit、artifact、timeline、search、git 和 stats 工具。
- `src/cli/index.ts` 提供 task/workspace/run/scope/commit/snapshot/artifact/timeline/conflict/stats/search/entity/git/auth 命令。README 中记录了 CLI、HTTP、MCP 三种入口和数据模型。
- 默认配置来自 `src/core/config.ts`：`VAULT_DATA_DIR` 默认当前目录 `.vault`，数据库 `.vault/sqlite/vault.db`，Artifact `.vault/artifacts`，host `127.0.0.1`，port `3000`；嵌入 Host 时必须显式注入 TSUNAMI 用户数据目录，不能写入安装目录或项目根目录。

### 适配边界和未确认项

- Vault 的 `services` 是共享进程级实例，当前入口面向 CLI/HTTP/MCP 服务。要满足“嵌入式核心记忆”，TSUNAMI 应在 Host 中封装初始化、配置隔离、生命周期和错误映射，而不是仅显示一个 Vault URL 或依赖用户另开服务。
- Vault 没有现成的 TSUNAMI 数据迁移、备份 UI、事件游标协议或 Electron ABI 处理；这些属于产品 adapter/应用数据库工作。
- README 宣称的 P0/P1/P2 是上游项目自述，尚未作为 TSUNAMI 验收证据；必须重新执行针对 TSUNAMI 的服务集成和故障测试。

## 初始风险与保护措施

1. **参考源码保护**：`pi` 和 `vault` 是只读参考基线。本阶段没有修改、重写、移动、切换分支、更新 lockfile 或运行会写入其源码的命令。任何必要补丁须放在 TSUNAMI adapter 或另有清晰的小范围分支，并更新 `UPSTREAM.md`。
2. **原生模块**：`better-sqlite3`、pi 的图片/终端依赖和 Electron ABI 可能需要 rebuild/打包路径验证；安装包必须提前构建一次。
3. **实验性协议**：pi protocol/client/server README 明确为 experimental；Windows transport、peer authentication、Host lifecycle 不能假定由其完成。
4. **外部认证**：ChatGPT OAuth、真实 API key、代码签名证书和更新发布源是外部条件；本地 fixture/契约实现与真实联调必须分别记录。
