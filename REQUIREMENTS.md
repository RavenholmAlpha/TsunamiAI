# TSUNAMI 需求与验收矩阵

事实源：[BUILD_SPEC.md](BUILD_SPEC.md)。状态严格区分实现、fixture 验证和最终产品验证：

- `pending`：尚无实现或证据。
- `implemented`：代码入口存在，但闭环证据不完整。
- `fixture-verified`：确定性 fixture/单测通过；不代表真实外部服务或 pi/Vault 完整运行时通过。
- `verified`：目标闭环在当前交付产物上可复现，证据路径已记录。
- `external-blocked`：本地实现/fixture 可用，但需要真实账号、证书或发布服务。
- `failed`：有可复现失败；保留错误和修复条件。

## 核心验收场景（BUILD_SPEC A-P）

| ID | 必须证明的闭环 | 当前实现/证据 | 当前状态 |
|---|---|---|---|
| A | 隔离用户目录安装并启动；添加项目、保存 Provider、重启恢复；无凭据有真实引导 | `dist/smoke-install-final4` install smoke exit 0，Host ready；持久化重启和无凭据引导尚未完整 E2E | implemented |
| B | Chat Completions、Responses、Anthropic 分别完成流式输出、tool call/result、错误/取消等 | `tests/provider-fixture.ts`、`tests/protocol-fixtures.ts` exit 0；使用 TSUNAMI ProviderRegistry，不是 Pi RPC；真实服务错误矩阵未覆盖 | fixture-verified |
| C | ChatGPT/Codex 浏览器或设备码登录、state/PKCE、刷新、注销、失效恢复 | `src/runtime/oauth-bridge.ts` + `tests/oauth-bridge.test.ts` 3 tests；无真实授权和真实请求 | external-blocked |
| D | 单 Agent 读取规则、修改临时仓库、执行验证、diff/checkpoint、安全撤销并保留用户改动 | `tests/fixture-vertical.ts` exit 0，2 requests/8 events/真实 `result.txt`；当前为 ProviderRegistry/ToolExecutor loop；Pi dist 在 fixture 后生成，未纳入同一端到端证据；workflow fixture 单独覆盖 Git checkpoint/worktree | fixture-verified |
| E | 至少两个真实 Agent 独立 worktree、Vault 交接、冲突/失败/取消/预算聚合 | `GitService`/worktree 与 Vault adapter 入口存在；无 multi-agent integration；Vault dist 在 final package 后生成且未嵌入/验证 | implemented |
| F | 持久 Goal 多步执行、暂停/继续、steer、无进展、预算耗尽、有证据完成 | Goal schema/store/UI 入口存在；无 Goal lifecycle integration | implemented |
| G | 退出窗口/UI 后 Host 继续，重开补游标事件，停止后台清理 | named-pipe Host `tests/host-smoke.ts` exit 0；未做 UI 退出/重连/补事件 E2E | implemented |
| H | 强杀 Host/worker 后恢复，已确认副作用不重放，unknown/interrupted 可处理 | 状态枚举和 Host/Run 记录存在；无 crash/recovery E2E | implemented |
| I | 本地/Git Skill 安装、索引、按需正文/脚本、启停/更新冲突 | `src/runtime/skills.ts` 入口存在；无 local/Git fixture 执行和冲突测试 | implemented |
| J | MCP stdio、Streamable HTTP、兼容 SSE；Tools/Resources/Prompts、取消/认证/重连 | `src/runtime/mcp.ts` 使用官方 SDK并声明三 transport；无完整生命周期 fixture | implemented |
| K | Vault 跨会话记忆、来源/修改/删除/索引；lease/续租/过期/幂等/Snapshot 冲突 | `src/runtime/memory.ts` + `tests/memory.test.ts` 4 tests；Vault dist 在 final package 后生成且未嵌入/验证，当前不是 Vault core 验证 | implemented |
| L | Playwright 本地网站、DOM/截图/控制台；附件保存、图片检查、重启恢复 | Browser/Attachment classes 已实现；最终安装 smoke 有真实 renderer 截图，但无 Browser/Attachment E2E | implemented |
| M | UI 退出期间 scheduler、唯一运行键、错过策略、审批等待不放行 | Schedule schema/Host tick/claim methods存在；无 scheduler lifecycle test | implemented |
| N | 示例非编码插件安装、配置、调用、产物、禁用、卸载 | `PluginManager` 入口存在；无示例插件 fixture/自动化测试 | implemented |
| O | 中英文、浅/深、IME、高 DPI、1280×800/1440×900、长路径、终端退出、长会话 | 最新 packaged smoke exit 0；截图 1424×835（中/英、浅/深）；1280×800、IME、高 DPI、长路径和长会话仍未覆盖 | implemented |
| P | NSIS 存在；安装后脱离源码启动；更新/迁移/卸载 | 最新稳定 `npmRebuild:false` + Electron rebuild + `npm run build` + NSIS exit 0；`dist/smoke-install-final4` 安装目录 smoke exit 0，direct unpacked Host `host.json=true`/stderr 为空；更新/迁移/卸载未覆盖，签名 NotSigned | implemented |

## 横切要求

| ID | 要求 | 当前证据 | 当前状态 |
|---|---|---|---|
| R-001 | TSUNAMI 品牌配置集中化 | `src/shared/contracts.ts` PRODUCT，package appId/productName，窗口标题和截图均 TSUNAMI | fixture-verified |
| R-002 | Renderer 不接触 DB/命令/密钥；Electron isolation/sandbox/CSP/sender 校验 | preload/contextIsolation/nodeIntegration 配置存在；无独立安全测试和 CSP 审查证据 | implemented |
| R-003 | 事件 envelope 字段、sequence、schemaVersion、重连游标去重 | `RunEvent`/SQLite event store/Host event stream 存在；仅 Host smoke 验证 snapshot，未验证重连补游标 | implemented |
| R-004 | API key/OAuth/MCP 凭据安全存储和脱敏 | SecretStore 单测通过，Electron safeStorage 分支存在；真实 packaged safeStorage/诊断包检查未完成 | fixture-verified |
| R-005 | AGENTS.md/Skills/rules 来源、优先级、刷新 | AgentEngine/SkillsManager 入口存在；无冲突/刷新 E2E | implemented |
| R-006 | 四档权限统一、审批审计 | contracts/PermissionMode、工具 approval 事件和 UI 选择存在；无完整 permission matrix | implemented |
| R-007 | Git status/diff/stage/commit/branch/remote/revert/checkpoint，保留用户改动 | `GitService` status/diff/checkpoint/worktree 入口；无完整 git fixture E2E | implemented |
| R-008 | usage、耗时、工具耗时、错误/重试、脱敏诊断和日志轮转 | RunSummary/events/tokens/duration fields存在；无统计/diagnostic acceptance test | implemented |
| R-009 | Host 用户级常驻、单实例、崩溃/退避/迁移 | named-pipe Host smoke 和 detached spawn 代码存在；退出/崩溃/restart 未验证 | implemented |
| R-010 | native ABI/asar/中文路径/未签名状态真实说明 | Electron ABI 已重建；direct unpacked Host `host.json=true`、stderr 为空；package hash/NotSigned 已登记；Pi/Vault dist 虽在 01:50 后生成但未进入最终 package | implemented |

## 已知阻塞

1. `pi/packages/coding-agent/dist` 和 `vault/dist` 在 01:50 后才生成，晚于 01:44 final package；最终 installer resources 未含它们，当前 fixture 不等于 Pi RPC/Vault core 验证。
2. 最新 packaged Host 的 ABI smoke 已通过；后续若切换 Electron/native 依赖，必须重复 ABI rebuild 和 direct Host smoke。
3. 真实 ChatGPT/API/MCP OAuth、代码签名和更新发布服务没有授权，分别保持 external-blocked。

## Final authoritative status (2026-09-24)

The earlier ABI failure was resolved by separating the Electron packaging rebuild (ABI 139) from the final Node test rebuild (ABI 137). A final NSIS install smoke passed from `dist\smoke-install-final4`; see `VERIFICATION.md` final addendum for the exact artifact hash and screenshots. A/P and R-010 are locally verified for packaging/launch; Pi RPC/Vault core rows remain partial or external-blocked because their dist was generated only after the final package and is not embedded or deep-smoke verified.

## Latest final status (supersedes earlier package rows)

Pi RPC and embedded Vault are now fixture-verified in the packaged resource layout: `npm run verify:pi` (25 Pi events and real file write), `npm run verify:vault` (bundled Vault source), and `npm run verify:packaged-host` (`vault.available=true`). The latest final installer is 130,463,778 bytes with SHA-256 `701E6929631A99187ECC8D5738AF906C492AEE0B495D70E08A68C843B5BE256E`, installed final6 smoke passed. Live external API/ChatGPT authorization, signing, and update publishing remain external-blocked.

## Latest final superseding status (02:51)

A/P and R-010 are verified in the final installed artifact. Pi RPC and bundled Vault are now fixture-verified in the packaged resource layout. Multi-agent/Goal/scheduler/Git/attachment/plugin/browser/MCP code paths exist; only the rows with explicit integration evidence are marked verified. Real external model calls, ChatGPT authorization, remote MCP OAuth, signing, and update publishing remain external-blocked.

## Final acceptance update (2026-09-24 07:25 Asia/Shanghai)

The current evidence is the final14 installed artifact and the serial command set in `VERIFICATION.md`.

| Requirement | Current status | Evidence |
|---|---|---|
| A | verified locally | final14 install, Host ready, IPC project/session/provider setup; restart persistence remains untested |
| B | fixture-verified | three protocol fixtures; packaged Pi fixture separately proves its RPC loop |
| D | verified locally for the installed local fixture | final14 Electron vertical created a project, Pi executed `write_file`, and the temporary repository changed |
| J | fixture-verified | official MCP SDK fixture returned one tool, resource, and prompt; full transport/auth matrix remains open |
| K | fixture-verified | packaged Vault loaded, emitted `vault.session`, and completed the run lifecycle; full lease/snapshot/commit matrix remains open |
| O | fixture-verified | real final14 screenshots cover Chinese/light and English/dark at 1424×835; IME, high DPI, and 1280×800 remain open |
| P | verified locally | 134,216,275-byte NSIS installer, isolated install, direct Host and Electron vertical smoke; signature/update/uninstall remain external or untested |

Multi-agent/Goal lifecycle, UI close/reconnect, crash recovery, Skills conflict, full MCP transport/auth, Browser/Attachment, scheduler missed-run, plugin UX, and high-DPI/IME acceptance remain `implemented` pending dedicated E2E evidence. Real credentials, signing, update publishing, and remote OAuth remain `external-blocked`.

## Final15 acceptance update (2026-09-24 09:05 Asia/Shanghai)

| Requirement | Updated status | Evidence |
|---|---|---|
| E | fixture-verified | `tests/multi-agent-lifecycle.test.ts` runs two independent worktree workers and verifies failure reporting/duplicate protection |
| F | fixture-verified | `tests/goal-lifecycle.test.ts` verifies pause/resume, persistence, no-progress blocking, evidence completion, and budget exhaustion |
| G | verified locally | `tests/electron-background.ts` proves UI exit, detached Host continuation, persisted run/tool event, and UI reopen recovery on final15 |
| I | fixture-verified | six Skills fixtures cover local/Git subdir install, disable/reindex, references/scripts, conflict protection, external uninstall protection, and cancellation |
| B | fixture-verified with Pi protocol matrix | Pi RPC Chat/Responses/Anthropic tool loops and 401 regression are now separate from ProviderRegistry fixtures |

H still lacks force-kill recovery, and full MCP transport/auth, Browser/Attachment UI, scheduler missed-run, plugin UX, DPI/IME, update/migration/uninstall, real credentials, signing, and publishing remain open or external-blocked.

## Final15 continuation update (2026-09-24 10:01 Asia/Shanghai)

| Requirement | Current status | Evidence |
|---|---|---|
| H | fixture-verified | final15 packaged Host force-termination test recovers the active run as `interrupted` and emits `run.interrupted` |
| L | fixture-verified | local Playwright Chromium fixture covers DOM actions, screenshot, console diagnostics, storage-state reopen, text attachments, hashes, and tamper detection |

The browser executable remains an explicit local runtime dependency; NSIS does not bundle the 144 MiB Playwright Chromium download. Full MCP transport/auth, scheduler missed-run, plugin UX, DPI/IME, update/migration/uninstall, real credentials, signing, and publishing remain open or external-blocked.

## Final16 continuation update (2026-09-24 10:12 Asia/Shanghai)

| Requirement | Current status | Evidence |
|---|---|---|
| J | fixture-verified | stdio, Streamable HTTP, and SSE MCP fixtures each exercise tools/resources/prompts and call/read/getPrompt operations |
| M | fixture-verified | scheduler tests verify unique claim compare-and-swap plus skip and catch-up-once missed policies |
| N | fixture-verified | local plugin fixture verifies install, invoke, disable, re-enable, and uninstall |
| H | fixture-verified | final16 packaged crash recovery verifies `interrupted` status and `run.interrupted` event after force termination |
| L | fixture-verified | BrowserManager and AttachmentService fixtures pass with real Playwright Chromium |

The remaining gaps are full remote MCP auth/reconnect, missed-run behavior during actual UI sleep/restart, plugin UI/permission surfaces, IME/high-DPI, update/migration/uninstall, and external credentials/signing/publishing.

## Final19 continuation update (2026-09-24 13:50 Asia/Shanghai)

| Requirement | Current status | Evidence |
|---|---|---|
| L | verified locally in installed artifact | final19 packaged BrowserManager launches its staged Chromium with browser cache disabled; `packaged-browser.ts` completes DOM snapshot and console diagnostics |
| P | fixture-verified locally | final19 NSIS includes Playwright runtime and Chromium resource; packaged update IPC and isolated uninstaller/update fixtures pass |
| R-005 | fixture-verified | `pi-context.test.ts` confirms system prompt, AGENTS rules, and managed Skill paths reach the model request |
| K | fixture-verified | embedded Vault collaboration tests cover lease TTL reaping, hierarchy conflicts, idempotent commit, and stale snapshot rejection |

The remaining gaps are full remote MCP authentication/reconnect, actual UI sleep/clock recovery for schedules, plugin permission UI, IME/high-DPI coverage, live release publishing, code signing, and external model credentials.

## Final23 release candidate update (2026-09-24 14:12 Asia/Shanghai)

The current release candidate is final23, with packaged browser and update workflows verified after the final source integrations. The overall Goal remains open because external provider authorization/signing/publishing and several user-interface acceptance matrices still require additional evidence.

## Final17 continuation update (2026-09-24 11:44 Asia/Shanghai)

| Requirement | Current status | Evidence |
|---|---|---|
| P | fixture-verified locally | UpdateManager and Host IPC verify manifest, SHA-256 download, backup/restore, pending install marker, tamper rejection, and explicit preserve/delete policy; final17 NSIS installed smoke passes |
| R-003 | verified locally for reconnect path | Persisted Host event cursor/snapshot replay is covered by final17 background recovery |
| R-008 | implemented | Run tokens, duration, tool events, retries and diagnostics are persisted; a full statistics/diagnostic export UX remains open |

Update publishing, code signing, and a live user-approved installer handoff remain external release boundaries. The local update path does not claim a remote release service is configured.

## Final19 continuation update (2026-09-24 13:47 Asia/Shanghai)

| Requirement | Current status | Evidence |
|---|---|---|
| L | verified locally in installed artifact | final19 packaged BrowserManager uses its staged Chromium Headless Shell with the external browser cache disabled; local DOM, screenshot, console diagnostics and attachment fixtures pass |
| P | fixture-verified locally | final19 NSIS includes Playwright runtime and browser resource; packaged update IPC and isolated NSIS uninstaller checks pass |
| R-005 | fixture-verified | Pi context fixture confirms TSUNAMI system prompt, AGENTS.md context, and managed Skill description reach the model request |
| K | fixture-verified | Vault collaboration fixture covers lease conflict, heartbeat, adapter TTL reaping, hierarchical conflict, idempotent commit, stale snapshot rejection |

External release service, code signing, real ChatGPT/API credentials, remote MCP OAuth, and the full DPI/IME matrix remain external or unverified boundaries.

The 1280×800 and 125% Windows scale smoke now passes on final24. IME composition and a broader high-DPI matrix still need dedicated manual evidence.

Permission enforcement now has a deterministic matrix fixture: ask-mode write/command requests require approval and are cancelled on denial; auto/full/YOLO modes still reject workspace escape paths.

## Final22 continuation update (2026-09-24 14:03 Asia/Shanghai)

| Requirement | Current status | Evidence |
|---|---|---|
| P | verified locally for the generated installer | final22 NSIS, isolated install, update IPC, uninstaller check, and resource-independent packaged browser all pass |
| R-008 | fixture-verified | `runtimeStats` is read from real SQLite runs/events/approvals and is exposed in the renderer Statistics view; runtime tests cover the zero-run read model |
| O | fixture-verified at production dimensions | final22 UI smoke captures 1424×835 light/Chinese and dark/English; IME/high-DPI/1280×800 remain open |

The remaining open requirements are remote authentication, complete sleep/clock scheduling semantics, plugin permission UI, full IME/high-DPI matrix, signing, and publishing.

## Final27 acceptance matrix (authoritative, 2026-09-24 16:35 Asia/Shanghai)

This table supersedes older status rows when evidence is newer. `verified` means reproducible in the installed local artifact; external service claims remain separate.

| ID | Final27 status | Evidence |
|---|---|---|
| A | verified locally | final27 NSIS install, TSUNAMI UI/Host ready, project/provider/session setup and persisted event recovery |
| B | fixture-verified | Pi Chat/Responses/Anthropic protocol fixtures, packaged Pi RPC tool loop, deterministic 401; live provider credentials external-blocked |
| C | external-blocked | OAuth bridge/state tests pass; real ChatGPT/Codex authorization was not available |
| D | verified locally | final27 Electron vertical creates a project, Pi performs real `write_file`, run reaches success, result is read back |
| E | fixture-verified | independent Git worktrees and failed/duplicate worker lifecycle tests |
| F | fixture-verified | Goal pause/resume, evidence completion, no-progress block, and budget tests |
| G | verified locally | final27 background test closes UI, detached Host continues, then reopens and replays persisted events |
| H | fixture-verified locally | final27 force-termination recovery yields `interrupted` and `run.interrupted`; unknown side-effect state remains conservative |
| I | fixture-verified | six Skills fixtures cover install, Git subdirectory, disable, references/scripts, conflict, cancellation |
| J | fixture-verified | official SDK stdio, Streamable HTTP, and SSE tools/resources/prompts fixtures; remote auth/reconnect open |
| K | fixture-verified locally | bundled Vault Host, memory mirror, lease TTL reaping, hierarchy conflict, idempotent commit, stale snapshot tests |
| L | verified locally | packaged Chromium with empty external cache, DOM actions/diagnostics, screenshot/storage state, attachment hash/tamper fixtures |
| M | fixture-verified | CAS unique claims, skip/catch-up policy, and Host IPC manual schedule launch; sleep/clock-jump restart semantics open |
| N | fixture-verified | local plugin install/invoke/toggle/uninstall; fine-grained plugin permission UI open |
| O | verified locally with open manual matrix | light/Chinese and dark/English screenshots plus forced 125% 1280x800 smoke; IME and broader DPI matrix open |
| P | verified locally for unsigned build | final27 NSIS, isolated install/uninstaller, packaged update preparation; signing, publishing, and migration service external/unavailable |
| R-003 | verified locally | named-pipe cursor/snapshot replay is exercised by final27 background recovery |
| R-005 | fixture-verified | Pi context test proves TSUNAMI system prompt, AGENTS rules, and managed Skill paths reach the model |
| R-006 | fixture-verified | ask/auto/full/yolo permission matrix, escape rejection, approval/cancellation behavior |
| R-008 | fixture-verified | real SQLite runtimeStats read model and renderer Statistics view; export UX remains limited |
| R-009 | verified locally for tested paths | single Host, detached continuation, and crash recovery fixtures; long-term OS login/startup matrix open |
| R-010 | verified locally | Electron ABI 139 rebuild, staged resources, final27 direct installed execution, hash and NotSigned status recorded |

### Remaining blockers

Verification is reproducible through `npm run verify:node` (Node ABI rebuild,
tests, Pi and Vault fixtures) and `npm run verify:electron` (Electron ABI
rebuild, host compilation, and packaged-host smoke). These commands must be
run independently because the native module ABI differs between Node and
Electron.

- Live OpenAI/Anthropic/ChatGPT calls and remote MCP OAuth require user credentials or authorization.
- Code signing, update publication, and release hosting require external certificates/services.
- Manual IME composition, a broader Windows DPI matrix, scheduler sleep/clock-jump/restart tests, and fine-grained plugin permission UI still need product evidence.

## 2026-09-26 parallel harness completion

- MCP now has a single Host/UI command schema for add, update, remove, toggle, connect, and disconnect; persisted redacted configuration reconnects on Host startup; MCP tools/resources/prompts are exposed through a cancellable Pi-compatible tool bridge.
- Goals now have durable run records, evidence/progress tracking, step/token/time/concurrency budget checks, Host lifecycle methods, and automatic binding for goal-mode runs.
- Scheduling now supports interval/cron expressions, IANA timezones, bounded misfire handling, retry primitives, stable run keys, and Host/store create/update/toggle/delete operations.
- Plugins now validate declared capabilities/config schema and execute in cancellable worker isolation with timeout cleanup.
- Renderer now exposes MCP, Goal, Scheduler, Memory, Browser, Attachment, Plugin, Multi-Agent, and diagnostics-oriented product surfaces; unsupported operations are labeled instead of reporting fake success.
- Diagnostics export is recursively redacted and logs rotate within a bounded retention policy. Update manifests support Ed25519 signature verification and explicit rollback-required migration state.
- Verification: Node ABI suite passed with 41 test files / 187 tests; Electron ABI suite passed with 41 files / 185 tests and 2 environment-specific skips; `npm run typecheck`, full Biome, renderer build, `npm run verify:node`, `npm run verify:electron`, `npm run build`, and NSIS packaging passed. OAuth browser-flow tests are skipped only in Electron because Electron exposes a read-only `process.resourcesPath`; they pass under Node.
- Current installer: `dist/TSUNAMI-0.1.0-Windows-x64.exe`, 205,256,233 bytes, SHA-256 `8B4B7E2096317B8F891490B3F79BEF8EB4EAA293BA3285899EC278FBD7BA8E76`. The artifact remains unsigned and live external OAuth/publishing services remain external-blocked.
