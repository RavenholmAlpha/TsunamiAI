# TSUNAMI 架构

Electron main/preload 提供窗口、系统集成和受控 IPC。React renderer 只持有展示状态。Runtime Host 是独立进程，拥有 Windows named pipe、应用 SQLite、Pi RPC 子进程、Vault core、Skills、MCP、Git、Browser、Plugins、Scheduler 和凭据服务。Renderer 不直接读数据库或执行系统命令。

`src/shared/contracts.ts` 定义方法、事件和读模型。Host 事件写入 `app_events`，带 sequence、eventId、timestamp 和 schemaVersion；UI 重连后从 Host snapshot 补齐。Pi JSONL session 是模型上下文权威；TSUNAMI SQLite 保存项目、会话索引、运行、审批、调度和事件；Vault 保存协作任务、运行、快照、成果和长期记忆；SecretStore 保存模型认证。跨数据库更新不宣称天然原子，恢复中的不确定副作用标为 unknown。

`src/runtime/pi-adapter.ts` 映射 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 和 OpenAI Codex 路径到本地 pi 模型运行时。`src/runtime/agent-engine.ts` 管理运行状态并把 Pi 工具事件投影到 UI。`src/runtime/vault-adapter.ts` 与 `vault-bundle-entry.ts` 加载 Vault core，注入用户数据目录并显式关闭数据库。打包运行时优先使用 installer 内的 Pi/Vault 资源，避免从开发 checkout 误加载不同 ABI 的原生模块。

插件的本地 manifest 位于 `plugin.json`，含 id、name、version、entry 和可选 permissions/configSchema；`run(context)` 返回 JSON 可序列化结果。插件调用由 Host 管理，但首发不提供 OS 沙箱，受信任插件能以当前 Windows 用户权限运行。细节见 [PLUGIN_SDK.md](PLUGIN_SDK.md)。

Windows 已实际构建 NSIS 并运行安装版纵向、后台、崩溃恢复 smoke。macOS/Linux 只保留 socket/平台抽象，未在对应平台构建或验收。签名、发布源、真实 ChatGPT 和远程服务联调需要外部授权。
