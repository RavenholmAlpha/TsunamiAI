# TSUNAMI 架构决策记录

状态说明：这些是基于 `BUILD_SPEC.md` 和本地源码审查形成的初始决策。实现中如有证据要求改变，追加新决策，不删除历史记录。

## D-001：品牌和配置集中化

- **决定**：产品名使用 TSUNAMI。品牌名、应用 ID、图标、数据目录、安装显示名和文案从共享配置读取。
- **原因**：用户已明确名称；BUILD_SPEC 要求名称不散落硬编码。
- **验证**：安装包、窗口标题、托盘、日志和数据目录都由同一配置导出覆盖；暂未实现。

## D-002：pi/Vault 只通过清晰适配层接入

- **决定**：`pi/` 与 `vault/` 保留为参考 checkout，不在本阶段直接改动。TSUNAMI 的产品逻辑放在独立的 desktop/runtime/adapter/shared-contracts 目录。
- **原因**：保护用户提供的源码、降低上游升级成本，满足“不要动里面的代码”。
- **验证**：审查时两个仓库均干净；后续任何必要补丁都必须在 `UPSTREAM.md` 记录。

## D-003：UI 和 Runtime Host 分进程

- **决定**：Electron 主进程负责窗口/托盘/生命周期，React renderer 只处理展示和输入；独立的用户级 Runtime Host 持有 pi sessions、工具、Vault、MCP、浏览器、scheduler 和事件事实源。
- **原因**：关闭 UI 仍须继续执行，renderer 不能接触长期密钥、数据库或任意命令。
- **传输**：Windows 优先 named pipe + 随机认证/访问控制；Unix 侧抽象为 socket。IPC 契约使用共享类型和运行时 schema 校验。
- **验证**：必须通过退出 UI、Host 继续执行、重开补事件的 E2E；暂未验证。

## D-004：数据责任和权威来源

- **决定**：pi 的真实 Session/branch/transcript 是模型上下文权威；TSUNAMI SQLite 只存项目、设置、scheduler、Goal、审批、运行事件和读模型；Vault 存协作 Task/Run/Lease/Commit/Snapshot/Artifact/记忆；Secret Store 存 API key/OAuth/MCP 凭据。
- **原因**：避免 UI 数据库和 pi transcript 各自保存并覆盖一份“最终上下文”。
- **实现要求**：跨存储更新用 idempotency/outbox/补偿，不能宣称跨数据库原子；未知外部副作用恢复为 `unknown`/`interrupted`，不可盲目重放。

## D-005：模型协议复用 pi 的真实 provider

- **决定**：三协议分别映射到 pi-ai 的 `openai-completions`、`openai-responses`、`anthropic-messages`，而不是在 UI 里切换标签后仍发同一请求。ChatGPT/Codex 使用 pi 的 `openai-codex` OAuth/provider，和 OpenAI API key 分开。
- **原因**：本地源码已有流、工具调用、增量 JSON、usage、错误和 OAuth 逻辑；复制会造成协议差异和持久化漂移。
- **验证**：每个 provider 都要通过真实 fixture 的 request→stream→tool→result→final；真实外部账号另行标记。

## D-006：Windows 执行路径 PowerShell-first

- **决定**：默认工具使用 pi 已有 PowerShell 工具和 `pwsh.exe`/`powershell.exe` 解析；Git Bash 是显式可选项。进程树终止使用受控 `taskkill /F /T` 等 Host-owned cleanup。
- **原因**：BUILD_SPEC 不允许暗中依赖 Bash/WSL，且要求真实 Windows 路径、cwd、CRLF、中文路径和退出码验证。

## D-007：Vault 作为嵌入式核心，不是装饰性 MCP

- **决定**：Host 直接封装 Vault core/storage，显式设置用户数据目录和关闭流程；MCP 连接是额外工作流，不是记忆的唯一实现。
- **原因**：BUILD_SPEC 要求 Vault 深度记忆、多 Agent lease/snapshot/commit 和跨会话召回；Vault 当前 core services 和 SQLite 模型可复用。
- **边界**：Vault 当前入口是 CommonJS/全局 services/本地 HTTP+MCP，需 adapter 处理实例隔离、迁移、错误和 Electron native ABI。

## D-008：权限统一入口且不宣称 OS 沙箱

- **决定**：文件、PowerShell、Git、MCP、Browser、Skills 和插件全部经过同一个 PermissionService/审计入口，支持人工审批、自动审批、完全权限、YOLO 四档。YOLO 仍有审计、取消、预算和进程清理。
- **原因**：BUILD_SPEC 明确首发不做 OS sandbox；受信任插件仍可能拥有宿主机用户权限，产品不能伪称绝对隔离。

## D-009：证据优先的状态语义

- **决定**：文档和 UI 分开显示 `implemented`、`verified`、`external-blocked`、`failed`、`pending`；fixture 通过不等于真实账号/正式分发通过。缺少凭据、签名证书或更新源时记录外部阻塞，不返回假成功。

## D-010：Fixture 与 Pi/Vault 运行时证据分开

- **决定**：ProviderRegistry/ToolExecutor 的 deterministic HTTP/SSE fixture 可以验证协议解析和工具闭环，但不能代替 Pi RPC Agent loop。VaultAdapter 的 MemoryStore fallback 可以验证本地记忆 schema，但不能代替编译版 Vault core。
- **事实**：fixture 和 01:44 final package 时 `pi/packages/coding-agent/dist` 与 `vault/dist` 不存在，package 日志明确记录这两个 extraResources source missing；两者于 01:50 后才生成，未被最终 installer 重新打包。`detectPiRpcEntry()`/VaultAdapter 因此没有形成最终包内 deep runtime 证据。
- **影响**：B/D/K 的 fixture 结果分别记录为 `fixture-verified` 或 `implemented`；需要把生成的固定 revision dist 重新打包并执行真实 Pi/Vault contract tests 后才能提升状态。

## D-011：Electron 原生模块必须按目标 ABI 验证

- **决定**：electron-builder exit 0 不足以证明安装包可运行；每次换 Electron 或 native dependency 后，都要在最终 `.exe` 的 Host 模式和隔离用户目录中运行 smoke，并记录 ABI/签名/路径。
- **事实**：最终序列使用 `npmRebuild:false`，显式 `npx electron-rebuild -f -w better-sqlite3 -v 38.3.0`，再执行 `npm run build` 和 `npx electron-builder --win nsis`；direct `dist/win-unpacked/TSUNAMI.exe --host` 写出 `host.json` 且 stderr 为空，`dist/smoke-install-final4` 安装 smoke exit 0。随后执行 `npm rebuild better-sqlite3` 恢复 Node 137，Node gates 全部 exit 0。P/R-010 的 ABI 部分已验证，Pi/Vault dist 虽后生成但未进入最终包，仍单独阻塞 deep runtime。

## D-012：打包运行时必须优先使用 installer-owned Pi/Vault 资源

- **决定**：当 Electron 提供 `process.resourcesPath` 时，`PiAdapter.detectPiRpcEntry()` 和 `findVaultEntrypoint()` 先检查 `resources/upstream` 与 `app.asar`，再回退到 `process.cwd()` 的开发 checkout。
- **原因**：从开发目录启动已安装程序时，`process.cwd()` 可能仍包含 `pi/`、`dist-electron/` 和 Node ABI 137 原生模块；先选开发路径会让 Electron ABI 139 Host 加载错误的 better-sqlite3 或不完整依赖。
- **证据**：final14 安装到 `dist/smoke-install-final14` 后，工作区 better-sqlite3 被重建为 Node ABI 137，再运行 `tests/electron-vertical.ts`；安装程序仍完成 Pi 两次请求、工具写入、Vault session 事件和 succeeded run。资源目录包含 1,546 个 Pi coding-agent 文件和 60 个 upstream dependency directories。

## D-013：调度与取消必须走真实运行时路径

- **决定**：手动 scheduler 触发与后台 tick 共用 CAS claim、会话创建、AgentEngine 启动和 `schedule.started` 事件；`abortRun` 等待真实 Pi abort，未确认时终止 worker，并阻止终态后的迟到事件写入已关闭数据库。
- **原因**：排队标签或仅更新状态不能满足真实 Agent Harness 的取消和调度语义；Windows 进程关闭时必须避免原生子进程和 SQLite 回调悬挂。
- **证据**：`tests/host-reliability.test.ts` 6 tests pass；其中包含手动 scheduler Host IPC 与阻塞 Pi HTTP 请求取消。

## D-014：安装包自带浏览器运行时

- **决定**：Playwright 包和 Chromium Headless Shell 在构建阶段由 `scripts/stage-browser.mjs` staging 到 `resources/upstream/playwright`，BrowserManager 优先使用 installer-owned executable。
- **原因**：安装后的浏览器功能不能依赖开发者机器的外部缓存。
- **证据**：final27 `packaged-browser.ts` 在空 `PLAYWRIGHT_BROWSERS_PATH` 下通过；NSIS 安装目录含 `headless_shell.exe`。
