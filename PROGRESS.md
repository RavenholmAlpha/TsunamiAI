# TSUNAMI 进度记录

更新时间：2026-09-24（Asia/Shanghai）  
当前目标：依据 `BUILD_SPEC.md` 持续实现和验证 TSUNAMI；本文件只登记真实代码、命令和证据，不把 UI 或打包配置当作全目标完成。

## 当前状态

- **参考源码保护**：`pi` HEAD `002fc8385268300ca91a5fc95f935c2afbbdac02`、`vault` HEAD `051a5ee8bffc6cb45295cc258a4cfc48182f9df5` 均保持干净；本轮没有修改它们。
- **TSUNAMI 产品层**：已有 Electron main/preload、React/Vite renderer、Runtime Host、named-pipe client、SQLite runtime store、provider adapters、tool executor、Pi RPC adapter、Vault adapter、Skills/MCP/Plugin/Browser/Attachment/Git/OAuth 模块。
- **本地质量门**：Node 137 环境下最新 `npm run typecheck`、`npm run lint`、`npm test` 均通过；主 Agent 记录为 3 个文件、9 个测试；单独 OAuth（3）和 Memory（4）测试也通过。`npm run build` 通过。
- **Fixture 闭环**：三协议 fixture、Provider tool fixture、named-pipe Host smoke、真实文件写入 vertical fixture 均串行通过。它们使用 TSUNAMI 的 ProviderRegistry/ToolExecutor；这些 dist 在 fixture/package 执行后于 01:50 才生成，未被最终 installer 嵌入或通过 Pi/Vault deep smoke，不能把结果描述为 Pi RPC 或嵌入式 Vault 完整联调。
- **视觉证据**：最新 `dist/smoke-install-final4` 的 `npx tsx tests/electron-install-smoke.ts` exit 0，生成中/英、浅/深真实截图，尺寸 1424×835；路径和 SHA 见 `VERIFICATION.md`。
- **安装包**：最终权威 NSIS 产物为 `dist/TSUNAMI-0.1.0-Windows-x64.exe`，96,594,879 bytes，SHA-256 `628FD0DED39B731DE860D2188596F2D5DD53E5B85ABE1403F7F34A300D9EF9C6`，未签名。`dist/win-unpacked/TSUNAMI.exe --host` direct check 已写出 `host.json`，stderr 为空；安装目录 smoke 已通过。
- **外部联调**：没有读取当前 Codex 凭据；真实 ChatGPT OAuth/API key、签名证书和更新发布源仍未验证。

## 已完成事实工作

| 日期/时间 | 工作 | 结果和证据 |
|---|---|---|
| 2026-09-23 | 读取 `BUILD_SPEC.md`、`pi/AGENTS.md`，审查 pi/Vault 版本、包、导出、认证、工具、Skills、Windows 支持 | `REPO_AUDIT.md`、`UPSTREAM.md` |
| 2026-09-24 01:28 | `npm run typecheck` | exit 0 |
| 2026-09-24 01:27 | `npm run lint` | exit 0，Biome 检查 34 个文件 |
| 2026-09-24 01:46 | `npm test` | exit 0，3 files / 9 tests passed；单独 OAuth（3）和 Memory（4）测试也 exit 0 |
| 2026-09-24 01:28 | `npm run verify:providers` | exit 0，`{"ok":true,"text":"fixture","tool":"read_file"}` |
| 2026-09-24 01:28 | `npm run verify:protocols` | exit 0，`openai-chat:ok`、`openai-responses:ok`、`anthropic:ok` |
| 2026-09-24 01:28 | `npm run verify:host` | exit 0，Host named pipe project/session snapshot smoke |
| 2026-09-24 01:28 | `npm run verify:fixture` | exit 0，2 requests、8 events、真实 `result.txt` 写入 |
| 2026-09-24 01:28 | `npm run build` | exit 0，Vite renderer + Electron TS/preload |
| 2026-09-24 01:44 | `npx electron-rebuild -f -w better-sqlite3 -v 38.3.0` → `npm run build` → `npx electron-builder --win nsis` | exit 0；NSIS 产物生成；`npmRebuild:false`，日志仍提示 pi coding-agent/vault dist 缺失（该深度运行时保持 external-blocked） |
| 2026-09-24 01:45 | `npx tsx tests/electron-install-smoke.ts` | exit 0；标题 TSUNAMI、Host ready、两张真实截图；安装目录为 `dist/smoke-install-final4` |
| 2026-09-24 01:46 | Node gates after `npm rebuild better-sqlite3` | `npm run typecheck`、`npm run lint`、`npm test`、providers/protocols/host/fixture/workflow 均 exit 0 |

## 当前验收状态摘要

- 已有 fixture 证据：provider protocol parsing、tool call/result、PowerShell/file executor、named-pipe request/event、SQLite store/memory/OAuth state helpers、最终安装目录 UI screenshots、Git checkpoint/worktree、attachment、plugin、schedule workflow。
- 尚未完整验证：pi 真实 RPC Agent loop、编译版 Vault core/lease/snapshot/commit、关闭 UI 后 Host 继续并重连补事件、强杀恢复/unknown 副作用、真实 ChatGPT login、MCP resources/prompts/auth 全矩阵、multi-agent/worktree merge、scheduler idle/错过策略、附件/浏览器端到端、更新/卸载。

## 下一步（按阻塞顺序）

1. 构建固定 revision 的 pi coding-agent（含 `rpc-entry.js`）和 Vault dist，修正 extraResources，执行真正 Pi RPC 与嵌入 Vault contract tests。
2. 补 Host UI 退出/重开、崩溃恢复、审批持久化、MCP/Skills/plugin/browser/attachments/scheduler/multi-agent 端到端证据。
3. 对当前最终 NSIS 包补充快捷方式、卸载/迁移和更新路径证据；当前安装启动 smoke 已通过。

## 外部阻塞

- ChatGPT/Codex OAuth 和真实三协议服务需要用户授权或 API key；fixture 通过不能替代真实联调。
- 当前没有代码签名证书、更新发布地址或 CI secrets；可交付未签名本地包，不能伪造正式分发验证。
- `pi/packages/coding-agent/dist`、`vault/dist` 已在 01:50 后生成，但晚于最终 01:44 package；最终 installer resources 仅含 `pi-ai`，尚未重新打包/验证 Pi RPC 或 Vault core。

## 2026-09-24 final verification addendum (authoritative)

- Final NSIS artifact: `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe`, 96,594,879 bytes, SHA-256 `628FD0DED39B731DE860D2188596F2D5DD53E5B85ABE1403F7F34A300D9EF9C6`. `npmRebuild=false` is set in electron-builder; Electron 38.3.0 ABI was built explicitly with `npx electron-rebuild -f -w better-sqlite3 -v 38.3.0` before packaging.
- Direct unpacked Host smoke after the final package: `dist\win-unpacked\TSUNAMI.exe --host --data-dir=<temp>` wrote `host.json=true`; stderr was empty.
- Isolated install smoke after the final package: installed to `dist\smoke-install-final4`; `npx tsx tests/electron-install-smoke.ts` exited 0 and verified title `TSUNAMI`, Host ready, and renderer bridge.
- Real screenshots from the final install smoke: `artifacts/screenshots/tsunami-light-zh.png` (40,437 bytes, SHA-256 `FCF9D9F5BE8770F71BED2716133CECF62DE637425D51833EF7FFFDF509ED4FB2`) and `artifacts/screenshots/tsunami-dark-en.png` (39,991 bytes, SHA-256 `A9048C8737CAEED945A074AA5C963136DDE8D7F615AB74AC72926AFE1ECB60E9`).
- After packaging, `npm rebuild better-sqlite3` restored Node ABI 137 for Node-side verification without changing the already-built installer. Final Node-side commands all exited 0: `npm run typecheck`, `npm run lint`, `npm test` (3 files/9 tests), `npm run verify:providers`, `npm run verify:protocols`, `npm run verify:host`, `npm run verify:fixture`, `npm run verify:workflow`.
- `verify:protocols` covers OpenAI Chat Completions, OpenAI Responses, and Anthropic Messages fixtures. `verify:fixture` reports 2 requests, 8 events, and a real `result.txt` write. `verify:workflow` covers Git checkpoint/reverse, isolated worktree, attachment hash storage, plugin invocation, and scheduler claim.
- Current blockers remain explicit: Pi coding-agent/Vault dist were generated after the final package and are absent from its resources, so Pi RPC and embedded Vault core are not verified; local ProviderRegistry/ToolExecutor and MemoryStore fallback are clearly labeled fixture/local paths. Real ChatGPT/API credentials, code signing, and update publishing remain external-blocked.

## 2026-09-24 final superseding addendum (latest artifact)

- pi model data was hydrated and `pi npm run build:offline` exited 0, producing `pi/packages/coding-agent/dist` and all required package dist. Vault `npm run build` exited 0, producing `vault/dist`. Both subrepositories remain clean in tracked Git state; generated dist/data are ignored build artifacts and no source files were patched.
- Final NSIS artifact is `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe`, **130,463,778 bytes**, SHA-256 `701E6929631A99187ECC8D5738AF906C492AEE0B495D70E08A68C843B5BE256E`.
- Final package includes `resources/upstream/pi-coding-agent`, `resources/upstream/pi-ai`, `resources/upstream/vault`, `resources/upstream/node_modules`, and the bundled Vault core. `npx tsx tests/verify:pi` equivalent (`npm run verify:pi` with the packaged Pi root) exited 0: 2 requests, 25 Pi RPC events, real file write. `npm run verify:packaged-host` exited 0 with `vault.available=true` and `Embedded Vault ready`.
- Final install smoke used `dist/smoke-install-final6`; `npx tsx tests/electron-install-smoke.ts` exited 0 and produced the real light/Chinese and dark/English screenshots.
- After packaging, Node ABI 137 was restored with `npm rebuild better-sqlite3`; final Node gates all exited 0: `npm run typecheck`, `npm run lint`, `npm test` (3 files/9 tests), `npm run verify:providers`, `npm run verify:protocols`, `npm run verify:host`, `npm run verify:fixture`, `npm run verify:workflow`, `npm run verify:pi`, `npm run verify:vault`.
- Remaining external boundaries: no user API key/ChatGPT authorization was used for live service calls; code signing and update publishing are not configured. Fixture service evidence and real local Pi/Vault evidence are reported separately from external service status.

## 2026-09-24 latest superseding final (02:51)

- Final installer after Pi/Vault runtime integration: `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe`, **130,466,035 bytes**, SHA-256 `4642F5B951D5767CBCE6108E8A8C4D3CE76960A450E9F7FA8C0F68073F3901D4`.
- This package includes `resources/upstream/pi-coding-agent`, `pi-ai`, `vault`, `upstream/node_modules` runtime dependencies, and bundled `dist-electron/vault-bundle.cjs`.
- Packaged Pi RPC fixture: `npm run verify:pi` with `TSUNAMI_PI_ROOT=dist/win-unpacked/resources/upstream/pi-coding-agent` exited 0 (2 provider requests, 25 Pi events, real write and settled response).
- Packaged Vault/Host fixture: `npm run verify:packaged-host` exited 0 with `{vault.available:true,message:"Embedded Vault ready"}`.
- Install smoke: installed final artifact to `dist\smoke-install-final7`; `npx tsx tests/electron-install-smoke.ts` exited 0 and generated the current screenshots.
- After packaging, Node ABI was restored with `npm rebuild better-sqlite3`; final Node gates all exited 0: `npm run typecheck`, `npm run lint`, `npm test` (3 files/9 tests), `verify:providers`, `verify:protocols`, `verify:host`, `verify:fixture`, `verify:workflow`, `verify:pi`, and `verify:vault`.

## 2026-09-24 final authoritative addendum (07:25 Asia/Shanghai)

This section supersedes older artifact and “dist missing” notes above; those remain as intermediate-build history.

- `pi` remains at `002fc8385268300ca91a5fc95f935c2afbbdac02` (`v0.87.1-12-g002fc8385`) and `vault` at `051a5ee8bffc6cb45295cc258a4cfc48182f9df5` (`v0.1.0`). Both tracked worktrees are clean; no upstream source was changed.
- Final build sequence: `npx electron-rebuild -f -w better-sqlite3 -v 38.3.0` → `npm run build` → `npx electron-builder --win nsis`, all exit 0. `npmRebuild:false` keeps Electron ABI 139. `npm rebuild better-sqlite3` then restored Node ABI 137 for Node-side gates.
- Final installer: `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe`, 134,216,275 bytes (128.00 MiB), SHA-256 `2AF17443D9B246FACC0D81FC32AC1EBBAC1303453665D964FAC78EB0ACA31B7B`, unsigned. Isolated install: `dist\smoke-install-final14`.
- Installer resources contain Pi coding-agent (1,546 files), Pi AI, generated Vault, bundled Vault core, and 60 upstream dependency directories. Packaged lookup now prefers installer resources over a checkout found through `process.cwd()`.
- Final14 `npx tsx tests/electron-vertical.ts` passed after the workspace was intentionally switched to Node ABI 137: installed Electron created a project/session, saved a local provider, Pi made two requests, executed `write_file`, emitted `tool.succeeded`, and reached `succeeded`.
- Final14 `npx tsx tests/electron-install-smoke.ts` passed; Host ready, title `TSUNAMI`, dual theme/language screenshots, and no leftover final14 processes.
- Final Node gates: typecheck, lint, Vitest (4 files/13 tests), provider/protocol/Host/workflow/vertical/Pi/Vault/MCP/packaged-Host checks all exited 0.
- Real API keys, ChatGPT authorization, remote MCP OAuth, signing certificate, update endpoint, and release service remain external-blocked.

## 2026-09-24 final15 continuation (09:05 Asia/Shanghai)

- Added installed-artifact background recovery evidence: `tests/electron-background.ts` starts a real run, exits the UI process while the model fixture is held, proves the same detached Host writes the file, reopens the UI, and proves the completed run/tool event is visible from the persisted cursor/snapshot. Final output: `hostPid=34200`, `requests=2`, `recoveredEvents=32`, `uiEventVisible=true`.
- Added Pi protocol coverage for OpenAI Chat, OpenAI Responses, Anthropic Messages, streamed tool rounds, final replies, `agent_settled`, and a deterministic 401 error. Output: Chat 2/26 events, Responses 2/26, Anthropic 2/25, 401/11.
- Added Goal lifecycle, Multi-Agent worktree failure handling, and Skills fixtures. Full Vitest now reports **7 files / 24 tests**; Goal 3, Multi-Agent 2, Skills 6 are included.
- Added Host skill IPC methods for Git subdirectory installation, local update, uninstall protection, load/reference/script execution, and diagnostics. These are typed Host methods with runtime validation.
- Final15 installer: `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe`, 134,224,107 bytes, SHA-256 `40C573A339E0AC2A2BD4835F2FA713E25C8B6B3757ED2EAA82639F2AB6ED85AC`; final15 install smoke, vertical, and background tests all exit 0.
- Browser/attachment fixture now passes after installing the Playwright Chromium runtime: local page navigation/fill/click/snapshot/console diagnostics/screenshot/storage-state reopen, plus attachment hash persistence and tamper detection.
- Added `tests/packaged-crash-recovery.ts`: final15 Host is terminated while a provider request is held, restarted with the same data directory, and the run is recovered as `interrupted` with `run.interrupted`.
- MCP now has an official-SDK fixture for stdio, Streamable HTTP, and SSE; each transport exercises tools, resources, prompts, calls, reads, and prompt retrieval. Scheduler claim/missed-policy and plugin install/invoke/toggle/uninstall fixtures also pass.
- Final16 installer after the scheduler/store integration: `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe`, 134,224,572 bytes, SHA-256 `7A9D74C2AE9344E088467C9F86EB2887AE5EB015DB8F40702E8C301D11C34D9E`; final16 vertical, background, smoke, and crash recovery tests pass.
- Added UpdateManager and Host IPC for manifest checks, verified downloads, backups, pending install markers, and explicit data-preservation policy. UpdateManager and Host IPC fixtures pass.
- Final17 installer: `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe`, 134,227,280 bytes, SHA-256 `A9DB57634A42E99A7C937B8E09BBE4C49B58A1DCB4B4E83355926CC07ABA0E5F`; final17 vertical, background, UI smoke, crash recovery, and packaged Host checks pass.
- Final19 packages Playwright runtime and a staged Chromium Headless Shell under `resources/upstream/playwright`; `tests/packaged-browser.ts` passes with the external browser cache intentionally disabled. Final19 installer is 202,289,412 bytes, SHA-256 `A9640EF0AB03851CD7D0CC07654B28443722F3CE40E8A00278A003DF06A5FDB7`.
- Final22 revalidated the same packaged browser and all installed workflows after the final documentation/stats integration. Installer: 202,290,233 bytes, SHA-256 `6CFA81A297D96D4E53475E2F0276F14CD99475B7546EA58CD181FAE443DF9B61`.
- Final23 is the current release candidate after the UpdateManager, statistics, Vault lease reaping, and Pi context fixes: 202,290,155 bytes, SHA-256 `FF8A673967626401BD3405DDD0C0A71D8EEEF8BA846DC345BA3AEA2639E5325C`. Packaged browser and update fixtures pass with no external browser cache.
- Final24 contains the plugin UI and Statistics view changes. Installer: 202,290,213 bytes, SHA-256 `52D8954951D1D1B2D5AF94F12D8157D2BD40D46213552C251E2367C9CB4CCCAC`; final24 UI smoke, packaged browser, and packaged update checks pass.

## 2026-09-24 final27 continuation (16:35 Asia/Shanghai)

- Fixed two runtime correctness gaps found by regression evidence: manual schedule runs now use the same compare-and-swap claim/session/Agent launch path as the background scheduler; `abortRun` waits for the real Pi abort and kills a worker that cannot acknowledge it, while late terminal events are ignored before SQLite shutdown.
- Final source gates: `npm run typecheck` exit 0; `npm run lint` exit 0 (61 files); `npm test` exit 0 (**14 files / 39 tests**). The Host reliability file now has 6 passing tests, including manual schedule launch and cancellation of a blocked Pi HTTP request.
- Final build sequence all exit 0: `npx electron-rebuild -f -w better-sqlite3 -v 38.3.0`, `npm run build`, `npx electron-builder --win nsis`. After packaging, `npm rebuild better-sqlite3` restored Node ABI 137 for the final Node gates.
- Final NSIS artifact: `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe`, 202,282,506 bytes, SHA-256 `5A11887A5A28A98409B1559E106F6F2D341603929A723D0DD49B65627558D23D`, unsigned. Isolated install: `dist/smoke-install-final27`.
- final27 installed artifact evidence: `npm run verify:pi` (2 provider requests, 25 Pi events, real tool loop), `npm run verify:packaged-host` (`vault.available=true`), `electron-vertical.ts` (2 requests, 28 events, real file write), `electron-background.ts` (detached Host continuation and event recovery), `packaged-crash-recovery.ts` (`interrupted`/`run.interrupted`), `packaged-browser.ts` (bundled browser with empty external cache), `packaged-update.ts` (verified 24-byte artifact), `electron-install-smoke.ts` (TSUNAMI title and dual screenshots), and `electron-dpi-smoke.ts` (1280×800 at forced 125% scale) all exit 0.
- Current upstream baselines remain clean and unchanged: pi `002fc8385268300ca91a5fc95f935c2afbbdac02`; vault `051a5ee8bffc6cb45295cc258a4cfc48182f9df5`.
- External blockers remain real API keys/ChatGPT authorization, remote MCP OAuth, code-signing certificate, and update publishing. Local acceptance gaps remain manual IME composition, broader DPI matrix, scheduler sleep/clock-jump restart semantics, fine-grained plugin permission UI, and full UI-level MCP auth/reconnect.
- Post-build cancellation evidence: `npx tsx tests/packaged-abort.ts` exit 0 against `dist/smoke-install-final27`; a real packaged Pi HTTP request closed after `abortRun`, persisted status `cancelled`.
