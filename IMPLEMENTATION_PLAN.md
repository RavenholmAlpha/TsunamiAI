# TSUNAMI 实施计划

目标：按 [BUILD_SPEC.md](BUILD_SPEC.md) 构建 Windows-first 的真实 Coding Agent Harness。此计划遵守“每阶段交付可运行纵向流程、尽早构建安装包”的顺序；不以静态 UI 或假聊天作为阶段完成证据。

## 当前基线

- 已完成：读取需求和适用 AGENTS 规则，审查 pi/Vault checkout、版本、包结构、导出、认证、工具、Skills、会话、Windows 支持和许可证事实；形成 `REPO_AUDIT.md`、`UPSTREAM.md`、`DECISIONS.md`、`REQUIREMENTS.md`、`PROGRESS.md`、`VERIFICATION.md`。
- 尚未证明：TSUNAMI 应用代码、真实 Host、Electron 窗口、安装包、三协议闭环、Vault adapter、外部 OAuth、截图和任何验收场景。
- 参考源码保护：不直接修改 `pi/`、`vault/`。所有产品实现放根目录新增模块；如后续必须补丁，先更新 `UPSTREAM.md`。

## 目标模块边界

```text
desktop (Electron main + React/Vite renderer + tray)
  ↕ typed IPC / runtime schema / reconnect cursor
runtime (独立 Host、scheduler、permissions、events、secrets、SQLite)
  ├─ pi-adapter → pi-ai / pi-agent-core / pi-coding-agent sessions + tools
  ├─ vault-adapter → embedded Vault core/storage
  ├─ providers → protocol/config/capability/error mapping
  ├─ mcp → official SDK transports, auth, resources/prompts/tools
  ├─ skills/plugins → pi resource/extension bridge and TSUNAMI manifest
  ├─ git/worktrees → owned process and checkpoint/review/revert flow
  └─ browser/attachments → Playwright and Artifact references
shared-contracts (schemas, event envelope, IPC, status, migrations)
tests (unit, contract, integration, desktop E2E, recovery, package smoke)
```

权威关系：pi transcript/session 是模型上下文；TSUNAMI SQLite 是应用读模型/调度/审批；Vault 是协作记忆/成果；Secret Store 是凭据。跨存储不宣称天然原子，使用 idempotency/outbox/补偿。

## 分阶段交付

### 阶段 1：桌面壳、Host、数据目录和最早安装包

1. 建立 Electron + React + TypeScript strict + Vite 工程，集中 TSUNAMI brand/config。
2. 建立 shared contracts、schema migration、用户数据目录和 structured event store。
3. 建立独立 Runtime Host、Windows named pipe（Unix socket abstraction）、单实例、握手、健康检查、重连和托盘。
4. 做最小空项目/无凭据状态，但连接、错误和后台生命周期必须是真实的。
5. 立即用 electron-builder/NSIS 构建第一份 Windows 安装包，验证 asar/native path、安装目录与用户数据目录分离。

阶段门：安装后无需源码/node_modules 可启动；退出 UI 后 Host 存活；有 package smoke 证据。

### 阶段 2：pi、三协议、凭据和单 Agent

1. 通过 pi adapter 创建真实 `AgentSession`/runtime，接入会话恢复、事件、compaction、tool registry。
2. 接入 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages；实现 fixture SSE/工具/错误/取消。
3. 接入安全 API key storage 和 pi Codex OAuth；OAuth 无真实授权时保持等待/未登录。
4. 先跑通“安装→项目→模型→临时仓库→工具修改→测试→diff/结果”的真实纵向流程。

阶段门：三协议不是 UI 标签；工具读写临时仓库并保留 pi transcript。

### 阶段 3：编码工作流、Git、权限和主界面

1. 文件树、搜索、编辑、PowerShell、终端、diff/Monaco、结果 Artifact。
2. 加载项目层级 AGENTS.md、Skills 和 prompt templates；显示来源和优先级。
3. 实现 Git status/diff/stage/commit/branch/fetch/pull/push/revert/checkpoint，保护原有 dirty edits。
4. 建立统一 PermissionService 和人工/自动/完全/YOLO 四档；审批审计。
5. 完成主布局、输入区、状态、错误、空态、中英文和主题 tokens。

### 阶段 4：Vault、Skills、MCP、插件

1. 嵌入 Vault core/storage，处理用户数据目录、迁移、关闭、错误和 read model。
2. 完成 memory/lease/snapshot/commit/artifact 事件和来源显示。
3. Skills 安装/索引/按需加载/执行/更新冲突；MCP stdio/Streamable HTTP/SSE、Resources/Prompts、auth、cancel/reconnect。
4. 在 pi extension 之上提供 manifest/config/permission bridge；交付非编码示例插件。

### 阶段 5：多 Agent、worktree、Goal、scheduler、恢复

1. 每个并行 Agent 使用独立 worktree/branch/cwd；Vault lease/commit handoff 和父 Agent review/merge。
2. Goal 持久化、pause/resume、steer/follow-up、预算/无进展/完成证据。
3. Host scheduler 支持 cron/一次性任务、时区、错过策略、唯一运行键、并发策略、审批等待和通知。
4. 强杀 Host/worker 后恢复 session/Goal；已确认副作用不重放，unknown/interrupted 可处理。

### 阶段 6：Browser、附件、统计、诊断和体验

1. Playwright 独立 profile、本地页面预览、DOM/截图/控制台、端口生命周期。
2. 图片/文本附件哈希、能力检查、持久化引用、Artifact 定位。
3. usage/缓存/耗时/工具/错误/重试统计、脱敏诊断包、日志轮转和虚拟化。
4. 实际测试中文输入法、高 DPI、长路径/空格、1280×800/1440×900、浅/深主题和中/英文。

### 阶段 7：全矩阵、安装/升级和交付

1. 单元、协议契约、服务集成、真实工具、桌面 E2E、故障恢复、安装 smoke 全部执行。
2. 最终 Windows NSIS 包在隔离目录/快捷方式启动，记录路径、大小、SHA-256、签名状态。
3. 验证迁移、备份/恢复、更新源未配置状态和卸载数据策略。
4. 更新 `REQUIREMENTS.md`、`PROGRESS.md`、`VERIFICATION.md`、`UPSTREAM.md`；保留真实外部联调和阻塞清单。

## 纵向流程优先级

先完成一个 fixture 驱动的纵向闭环：`add project → provider config → real pi session → read/edit/powershell tool → test → diff → checkpoint/revert → persisted events`。随后在 UI 关闭/Host 重开路径复验。该流程通过后继续扩展 Vault、多 Agent 和调度，不以“聊天消息显示成功”替代工具结果。

## 工程约束

- 使用已有 npm lockfile；新增依赖固定版本并审查 native/lifecycle scripts。
- pi 源码规则要求对 pi 代码变更运行 `npm run check`；不运行不存在的命令，不删除测试或吞异常。
- 依赖外部 API 的测试用确定性 HTTP/SSE fixture；真实服务测试单独报告，不读取当前 Codex 凭据。
- 所有阶段以可复现命令、退出码、日志、截图或包 hash 作为证据；没有证据保持 pending/external-blocked。

