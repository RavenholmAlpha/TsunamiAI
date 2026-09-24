# TSUNAMI 验证记录

本文件只登记实际执行过的命令和可定位证据。fixture 通过、源码构建、ABI 重建、最终 packaged smoke 和真实外部服务分开记录；没有凭据或上游 dist 时不写成成功。

## 参考源码基线

| 检查 | 结果 |
|---|---|
| `git -C pi status --short --branch` | `## main...origin/main`，无修改 |
| `git -C vault status --short --branch` | `## main...origin/main`，无修改 |
| pi revision/tag | `002fc8385268300ca91a5fc95f935c2afbbdac02`, `v0.87.1-12-g002fc8385` |
| Vault revision/tag | `051a5ee8bffc6cb45295cc258a4cfc48182f9df5`, `v0.1.0` |
| `Test-Path pi/packages/coding-agent/dist` | 最终 package/fixture 时为 `False`；01:50 后另行生成，未进入 final installer |
| `Test-Path pi/packages/ai/dist` | `True`；final installer `resources/upstream` 含 `pi-ai` |
| `Test-Path vault/dist` | final package/fixture 时为 `False`；01:50 后另行生成，未进入 final installer |

## 最新本地质量和构建命令

以下命令在 `D:\codexproject\TsunamiAI`、Windows PowerShell 执行（2026-09-24）：

| 命令 | 退出码/结果 |
|---|---|
| `npm run typecheck` | **0**：renderer 与 Electron tsconfig 均通过 |
| `npm run lint` | **0**：Biome 检查 34 个文件，无 warning/error |
| `npm test` | **0**：Vitest 3 files / 9 tests passed（`oauth-bridge.test.ts`、`runtime.test.ts`、`memory.test.ts`） |
| `npm test -- --run tests/oauth-bridge.test.ts` | **0**：3 tests |
| `npm test -- --run tests/memory.test.ts` | **0**：4 tests |
| `npm run verify:providers` | **0**：`{"ok":true,"text":"fixture","tool":"read_file"}` |
| `npm run verify:protocols` | **0**：`openai-chat:ok`、`openai-responses:ok`、`anthropic:ok` |
| `npm run verify:host` | **0**：named-pipe Host project/session/snapshot smoke |
| `npm run verify:fixture` | **0**：2 provider requests、8 run events、`TSUNAMI fixture result\n` 写入临时仓库 |
| `npm run verify:workflow` | **0**：Git checkpoint/worktree、attachment、plugin invocation、schedule claim fixture |
| `npm run build` | **0**：Vite renderer、Electron TypeScript、preload bundle |
| `npx electron-rebuild -f -w better-sqlite3 -v 38.3.0` | **0**：为 Electron 38.3.0 重建 native module（`npmRebuild:false` package sequence） |
| `npx electron-builder --win nsis`（在 rebuild 后） | **0**：NSIS 产物生成；当时过程明确警告 `pi/packages/coding-agent/dist` 与 `vault/dist` 不存在 |
| `npm rebuild better-sqlite3`（package smoke 后） | **0**：恢复 Node 137 native module，随后 Node gates 全部通过 |

`verify:host` 与 `verify:fixture` 并行执行时曾出现临时 Vault SQLite `EBUSY unlink ...data/memory/memory.db` 和 Windows `UV_HANDLE_CLOSING` 断言；按串行命令重跑均为 exit 0。并发清理问题仍是待修复风险，不能删除该失败证据。

## Provider/Agent fixture 边界

- `tests/provider-fixture.ts`：确定性 OpenAI Chat SSE，生产 `ProviderRegistry` 解析文本和 `read_file` tool call；exit 0。
- `tests/protocol-fixtures.ts`：同一个确定性 HTTP/SSE server 覆盖 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 的文本和 tool call 解析；exit 0。
- `tests/fixture-vertical.ts`：Runtime Host + ProviderRegistry + ToolExecutor 真实修改临时仓库的 `result.txt`，检查 `tool.succeeded`/`assistant.final`、两次请求和 8 个事件；exit 0。
- 当前 fixture 路径不是 Pi RPC loop：fixture 执行时 `pi/packages/coding-agent/dist` 缺失；该 dist 后于 01:50 生成但没有重新 package 或 Pi RPC smoke，不能把上述三项标为“pi 真实循环已验证”。

## Electron/视觉证据

最终安装目录 `dist/smoke-install-final4` 的命令结果：

```text
npx tsx tests/electron-install-smoke.ts exit 0
title: TSUNAMI
hostReady: true
```

真实截图（最终安装 smoke，2026-09-24 01:45:28，1424×835 RGB）：

| 文件 | 字节 | SHA-256 |
|---|---:|---|
| `artifacts/screenshots/tsunami-light-zh.png` | 40,437 | `FCF9D9F5BE8770F71BED2716133CECF62DE637425D51833EF7FFFDF509ED4FB2` |
| `artifacts/screenshots/tsunami-dark-en.png` | 39,991 | `A9048C8737CAEED945A074AA5C963136DDE8D7F615AB74AC72926AFE1ECB60E9` |

截图证明最终安装目录的中英文/浅深主题和真实 Electron 窗口渲染；尚未覆盖 1280×800、高 DPI、输入法组合、后台断开和完整主工作流。

## NSIS 产物和安装验证

最终稳定构建序列：`npmRebuild:false` + `npx electron-rebuild -f -w better-sqlite3 -v 38.3.0` → `npm run build` → `npx electron-builder --win nsis`（2026-09-24 01:44）。

| 产物 | 大小 | SHA-256 | 签名 |
|---|---:|---|---|
| [`dist/TSUNAMI-0.1.0-Windows-x64.exe`](dist/TSUNAMI-0.1.0-Windows-x64.exe) | 96,594,879 bytes | `628FD0DED39B731DE860D2188596F2D5DD53E5B85ABE1403F7F34A300D9EF9C6` | `Get-AuthenticodeSignature`: `NotSigned` |
| `dist/TSUNAMI-0.1.0-Windows-x64.exe.blockmap` | 103,310 bytes | `A97834288FFBE254CB065A11ABA602A4C50832DBE9E18C67007FA32E8ED21D49` | n/a |
| `dist/win-unpacked/TSUNAMI.exe` | 209,828,352 bytes | `5E5F8C61DCF7D7478A383DFF4C0842F346C482FE71D42A8409B6187648AA3439` | `NotSigned` |

最终安装目录为 `dist/smoke-install-final4`，其中 `TSUNAMI.exe` 为 209,828,352 bytes，SHA-256 `5E5F8C61DCF7D7478A383DFF4C0842F346C482FE71D42A8409B6187648AA3439`；`npx tsx tests/electron-install-smoke.ts` exit 0，标题 TSUNAMI、Host ready。

最新包 direct Host smoke：

```text
dist/win-unpacked/TSUNAMI.exe --host --data-dir=<temp>
exit 0
host.json: present
stderr: empty/null
```

因此最终 NSIS 已通过 direct Host 和安装目录 smoke；native module 在 smoke 后切回 Node 137，并重新通过 Node gates。Pi coding-agent/Vault dist 后于 package 生成且未进入 installer resources，因此仍不覆盖 Pi/Vault deep runtime。

## 未执行/未通过的验证

- Pi `rpc-entry.js` 真实 session、Pi tool loop、session restore/compaction：dist 后于 package 生成，未通过 Pi RPC 验证。
- 编译版 Vault core、lease/snapshot/commit/artifact 与跨进程关闭：dist 后于 package 生成，未进入 installer 或通过 Vault contract 验证；memory fallback 单测不等于 Vault 验证。
- 当前最终 NSIS 的 Electron UI/Host smoke：已通过；仍未验证快捷方式、更新/迁移和卸载路径。
- UI 退出后 Host 继续、重开游标补事件、强杀恢复和 unknown 副作用：未验证。
- 真实 ChatGPT OAuth/API key、远程 MCP OAuth、代码签名和更新发布：外部条件缺失，标 `external-blocked`。

## Final authoritative addendum (2026-09-24 01:46)

### Final installer

| Item | Result |
|---|---|
| Build sequence | `npx electron-rebuild -f -w better-sqlite3 -v 38.3.0` → `npm run build` → `npx electron-builder --win nsis` |
| Installer | `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe` |
| Size | 96,594,879 bytes |
| SHA-256 | `628FD0DED39B731DE860D2188596F2D5DD53E5B85ABE1403F7F34A300D9EF9C6` |
| Signature | Not signed; no certificate was provided |
| Install smoke | Installed to `dist\smoke-install-final4`; `npx tsx tests/electron-install-smoke.ts` exit 0 |
| Direct Host smoke | `dist\win-unpacked\TSUNAMI.exe --host --data-dir=<temp>` wrote `host.json`, stderr empty |

The final installer contains Electron ABI 139. The workspace was then rebuilt to Node ABI 137 with `npm rebuild better-sqlite3` and all Node-side gates were rerun successfully. This rebuild does not alter the packaged installer.

### Final screenshot evidence

- `artifacts/screenshots/tsunami-light-zh.png`: 40,437 bytes, SHA-256 `FCF9D9F5BE8770F71BED2716133CECF62DE637425D51833EF7FFFDF509ED4FB2`
- `artifacts/screenshots/tsunami-dark-en.png`: 39,991 bytes, SHA-256 `A9048C8737CAEED945A074AA5C963136DDE8D7F615AB74AC72926AFE1ECB60E9`

### Final Node-side command results

`npm run typecheck`, `npm run lint`, `npm test` (3 files/9 tests), `npm run verify:providers`, `npm run verify:protocols`, `npm run verify:host`, `npm run verify:fixture`, and `npm run verify:workflow` all exited 0 after the final Node ABI rebuild.

### Remaining boundaries

The final package was built before the later workspace generation of `pi/packages/coding-agent/dist` and `vault/dist`; those directories are not present in final installer resources and no Pi RPC/Vault contract smoke was run. The fixture paths are explicitly TSUNAMI ProviderRegistry/ToolExecutor and MemoryStore fallback. Real API keys/ChatGPT authorization, signing certificates, update publishing, and remote MCP OAuth were not available.

## Final superseding addendum (2026-09-24 02:44)

| Item | Result |
|---|---|
| pi build | `npm run hydrate:model-data` and `npm run build:offline` exit 0; `pi/packages/coding-agent/dist` and `pi/packages/ai/dist` exist; tracked Git state remains clean |
| Vault build | `vault npm run build` exit 0; `vault/dist` exists; tracked Git state remains clean |
| Final NSIS | `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe` |
| Final size/hash | 130,463,778 bytes / `701E6929631A99187ECC8D5738AF906C492AEE0B495D70E08A68C843B5BE256E` |
| Electron ABI | explicit Electron 38.3.0 rebuild before package; `npmRebuild=false` prevents a second ABI switch |
| Packaged Pi | `npm run verify:pi` with packaged `resources/upstream/pi-coding-agent` exit 0; 2 model requests, 25 Pi events, real tool write |
| Packaged Vault | `npm run verify:packaged-host` exit 0; `vault.available=true`, `Embedded Vault ready` |
| Install smoke | installed `dist/smoke-install-final6`; `npx tsx tests/electron-install-smoke.ts` exit 0 |
| Node gates after package | Node ABI restored with `npm rebuild better-sqlite3`; typecheck, lint, Vitest, provider/protocol/Host/vertical/workflow/Pi/Vault fixtures all exit 0 |

The package is unsigned because no certificate was provided. Real ChatGPT/API credentials, remote MCP OAuth, code-signing and update publishing were not used. These remain external-blocked rather than simulated as successful.

## Latest final authoritative addendum (02:51)

| Item | Result |
|---|---|
| Final NSIS | `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe` |
| Final size/SHA-256 | 130,466,035 bytes / `4642F5B951D5767CBCE6108E8A8C4D3CE76960A450E9F7FA8C0F68073F3901D4` |
| Runtime resources | Pi coding-agent/ai dist, Vault dist, Pi external dependencies, bundled Vault core |
| Packaged Pi fixture | `npm run verify:pi` exit 0: 2 requests, 25 events, real file write |
| Packaged Vault fixture | `npm run verify:packaged-host` exit 0: embedded Vault ready |
| Install smoke | final7 isolated installation, `npx tsx tests/electron-install-smoke.ts` exit 0 |
| Node gates after package | Node ABI rebuild then typecheck/lint/Vitest/provider/protocol/Host/vertical/workflow/Pi/Vault gates all exit 0 |

The final artifact is unsigned. Live account authorization, real paid API calls, remote MCP OAuth, certificate signing, and update publishing were not attempted.

## Final authoritative verification (2026-09-24 07:25 Asia/Shanghai)

### Installer and resource isolation

| Item | Evidence |
|---|---|
| Build | `npx electron-rebuild -f -w better-sqlite3 -v 38.3.0` → `npm run build` → `npx electron-builder --win nsis`, all exit 0; `npmRebuild:false` |
| Installer | [`dist/TSUNAMI-0.1.0-Windows-x64.exe`](dist/TSUNAMI-0.1.0-Windows-x64.exe) |
| Size / SHA-256 | 134,216,275 bytes (128.00 MiB) / `2AF17443D9B246FACC0D81FC32AC1EBBAC1303453665D964FAC78EB0ACA31B7B` |
| Signature | Unsigned; no certificate was available |
| Isolated install | `dist/smoke-install-final14` |
| Resources | Pi coding-agent (1,546 files), Pi AI, Vault dist, bundled Vault core, 60 upstream dependency directories |
| ABI isolation | After `npm rebuild better-sqlite3` switched the workspace to Node ABI 137, final14 still completed the Electron vertical flow with its own ABI 139 resources |

### Final commands

| Command | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0; Biome checked 44 files |
| `npm test` | exit 0; 4 files / 13 tests |
| `npm run verify:providers` | exit 0; text and `read_file` fixture |
| `npm run verify:protocols` | exit 0; OpenAI Chat, OpenAI Responses, Anthropic fixtures |
| `npm run verify:host` | exit 0; named-pipe Host project/session smoke |
| `npm run verify:workflow` | exit 0; Git checkpoint/revert, worktree, attachment, plugin, schedule |
| `npm run verify:fixture` | exit 0; local Host/Pi-compatible fixture wrote `result.txt`, 29 events |
| `npm run verify:pi` | exit 0; 2 requests and 25 Pi RPC events |
| `npm run verify:vault` | exit 0; embedded Vault bundle loaded and returned a task id |
| `npm run verify:mcp` | exit 0; 1 tool, 1 resource, 1 prompt |
| `npm run verify:packaged-host` | exit 0; `vault.available=true` |
| `npx tsx tests/electron-vertical.ts` | exit 0 on final14; installed app created a project/session, ran Pi, wrote `electron-result.txt`, and reached `succeeded` |
| `npx tsx tests/electron-install-smoke.ts` | exit 0 on final14; Host ready, title TSUNAMI, dual theme/language screenshots |

### Screenshot evidence

| Screenshot | Bytes | SHA-256 |
|---|---:|---|
| [`artifacts/screenshots/tsunami-light-zh.png`](artifacts/screenshots/tsunami-light-zh.png) | 41,206 | `85513658EA38B9C711BF719725F27EE22F42FE873536655DDDC0421948EB36CB` |
| [`artifacts/screenshots/tsunami-dark-en.png`](artifacts/screenshots/tsunami-dark-en.png) | 40,439 | `2C99047999C9123EFB15CA08A7C4BF185FBA325F2579161A41815421AC0CE30B` |

Both are real 1424×835 Electron screenshots from the final14 installed smoke.

### Acceptance boundary

- Verified locally: packaged launch/Host, installed Pi RPC tool loop, embedded Vault session lifecycle, three protocol fixtures, MCP tool/resource/prompt fixture, Git/workflow fixture, dual theme/language renderer, and the 4-file/13-test unit suite.
- Implemented but not fully E2E-verified: multi-agent conflict/lease aggregation, complete Goal pause/resume/budget loop, UI close/reconnect catch-up, crash/unknown recovery, Skills conflict/update, full MCP transport/auth/reconnect matrix, Browser/Attachment UI, scheduler missed-run policy, plugin UX, high-DPI/IME/1280×800, update/migration/uninstall.
- External-blocked: real OpenAI/Anthropic calls, ChatGPT/Codex authorization, remote MCP OAuth, code signing, update publishing, and release service integration.

## Final15 continuation verification (2026-09-24 09:05 Asia/Shanghai)

| Area | Evidence |
|---|---|
| Final installer | `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe`, 134,224,107 bytes (128.01 MiB), SHA-256 `40C573A339E0AC2A2BD4835F2FA713E25C8B6B3757ED2EAA82639F2AB6ED85AC`, unsigned |
| Installed background recovery | `npx tsx tests/electron-background.ts` exit 0: Host survived UI exit, completed the held run, reopened UI showed persisted tool event; `requests=2`, `recoveredEvents=32` |
| Installed vertical | `npx tsx tests/electron-vertical.ts` exit 0 on `dist/smoke-install-final15` |
| Installed UI smoke | `npx tsx tests/electron-install-smoke.ts` exit 0 on final15 |
| Goal/Multi-Agent/Skills | Vitest `tests/goal-lifecycle.test.ts`, `tests/multi-agent-lifecycle.test.ts`, `tests/skills-fixture.test.ts`: 11 tests passed |
| Pi protocol matrix | `npx tsx tests/pi-protocol-fixtures.ts`: Chat 2/26, Responses 2/26, Anthropic 2/25, deterministic 401/11 |
| Full local suite | `npm test`: 7 files / 24 tests passed; typecheck and lint passed on 49 files |
| Process cleanup | No final15 TSUNAMI processes remained after the installed tests |

The installed background test closes the UI process through the real preload IPC, keeps the detached Host alive, releases a held provider response, and reconnects a second UI instance to the same Host/data directory. This upgrades G from implemented to locally verified for the deterministic fixture. Crash/force-kill recovery H remains open.

## Local browser, attachment, and crash recovery evidence (2026-09-24 10:01 Asia/Shanghai)

| Check | Result |
|---|---|
| `npx playwright install chromium` | exit 0; Chromium 136.0.7103.25 installed under the user Playwright cache |
| `npx vitest run --config vitest.config.ts tests/browser-attachment.test.ts` | exit 0; 2 tests |
| Browser fixture | local HTTP page navigation, fill, click, snapshot, console error capture, screenshot, storage-state close/reopen |
| Attachment fixture | SHA-256 content store, text readback, tamper detection |
| `npx tsx tests/packaged-crash-recovery.ts` | exit 0; final15 Host was force-terminated during a held provider request and restarted with `run.interrupted` |

The browser executable is a machine-level Playwright runtime dependency; it is not copied into the NSIS installer. The application reports browser launch errors through `BrowserManager` when that dependency is absent.

## Final16 continuation verification (2026-09-24 10:12 Asia/Shanghai)

| Check | Result |
|---|---|
| Final NSIS | `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe`, 134,224,572 bytes (128.01 MiB), SHA-256 `7A9D74C2AE9344E088467C9F86EB2887AE5EB015DB8F40702E8C301D11C34D9E` |
| MCP matrix | `npm run verify:mcp` exit 0: stdio, Streamable HTTP, SSE; each tools/resources/prompts 1/1/1; missing route error recorded |
| Scheduler/plugin | `tests/scheduler-plugin.test.ts`: unique schedule claim, skip/catch-up policy, local plugin invoke/toggle/uninstall; 2 tests passed |
| Browser/attachment | `tests/browser-attachment.test.ts`: 2 tests passed with installed Chromium |
| Crash recovery | `tests/packaged-crash-recovery.ts` exit 0: recovered status `interrupted`, event `run.interrupted` |
| Installed final16 | vertical, background continuation, UI smoke, and crash recovery all exited 0; no final16 processes remained |

The final16 package includes the scheduler/store changes. Its browser automation still expects a Playwright Chromium runtime to be installed on the host; the NSIS artifact does not bundle that 144 MiB browser download.

## Final19 packaged runtime verification (2026-09-24 13:50 Asia/Shanghai)

| Item | Result |
|---|---|
| Installer | `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe` |
| Size / SHA-256 | 202,289,412 bytes (192.92 MiB) / `A9640EF0AB03851CD7D0CC07654B28443722F3CE40E8A00278A003DF06A5FDB7` |
| Browser resources | `resources/upstream/playwright/chromium_headless_shell/chrome-win/headless_shell.exe`; Playwright and Playwright Core are in `app.asar` |
| Packaged browser | `npx tsx tests/packaged-browser.ts` exit 0 with `PLAYWRIGHT_BROWSERS_PATH` pointed at an empty cache |
| Installed workflow | vertical, background continuation, UI smoke, crash recovery, packaged update, packaged Host all exit 0 on final19 |
| Full local suite | 13 Vitest files / 35 tests, typecheck and lint pass |

The browser runtime is staged reproducibly by `scripts/stage-browser.mjs` during `npm run build`; no developer-specific absolute browser path is used by the final package.

## Final17 update workflow verification (2026-09-24 11:44 Asia/Shanghai)

| Check | Result |
|---|---|
| Final NSIS | `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe`, 134,227,280 bytes (128.01 MiB), SHA-256 `A9DB57634A42E99A7C937B8E09BBE4C49B58A1DCB4B4E83355926CC07ABA0E5F` |
| UpdateManager fixtures | 2 tests: local manifest check, SHA-256 download, backup, pending marker, restore, tamper rejection, preserve/delete policy |
| Host update IPC | 1 test: updateStatus/checkUpdate/downloadUpdate/backupData/prepareUpdate/clearUpdate over real Host IPC |
| Node gates | 10 Vitest files / 30 tests before final17 package; typecheck and lint passed on 55 files |
| Installed final17 | vertical, background continuation, UI smoke, crash recovery, and packaged Host checks all exit 0 |

Update installation is prepared through a verified pending marker and artifact hash. The actual final installer handoff still requires a user-approved quit/restart boundary and an external release source; no online update service or signing certificate was available.

## Final19 packaged browser verification (2026-09-24 13:47 Asia/Shanghai)

| Check | Result |
|---|---|
| Final NSIS | `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe`, 202,289,412 bytes (192.92 MiB), SHA-256 `A9640EF0AB03851CD7D0CC07654B28443722F3CE40E8A00278A003DF06A5FDB7` |
| Browser resource | `resources/upstream/playwright/chromium_headless_shell/chrome-win/headless_shell.exe` is included in the isolated install |
| Browser package | `playwright` and `playwright-core` are included in `app.asar`; BrowserManager selects the packaged headless shell when Electron exposes `resourcesPath` |
| Packaged browser fixture | `npx tsx tests/packaged-browser.ts` exit 0 with `PLAYWRIGHT_BROWSERS_PATH` pointed at an empty cache; title `TSUNAMI browser`, console diagnostic captured |
| Installed final19 | vertical, background, UI smoke, crash recovery, packaged update, and packaged browser checks all exit 0 |

The Playwright browser is now part of the installer resources. The fixture still installs Chromium during development to create `dist-browser`; the NSIS package contains the staged runtime itself.

## Final22 completion pass (2026-09-24 14:03 Asia/Shanghai)

| Check | Result |
|---|---|
| Installer | `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe`, 202,290,233 bytes (192.92 MiB), SHA-256 `6CFA81A297D96D4E53475E2F0276F14CD99475B7546EA58CD181FAE443DF9B61` |
| Local suite | 13 Vitest files / 35 tests, typecheck and lint pass |
| Installed final22 | Pi vertical, background continuation, UI smoke, force-kill recovery, packaged browser, packaged update, and Packaged Host all exit 0 |
| Data/runtime resources | Pi/Vault resources, Playwright package, staged Chromium Headless Shell, Electron ABI 139 native module |
| Upstream protection | pi and vault tracked worktrees clean at fixed revisions |

The final package does not claim live provider accounts, ChatGPT authorization, remote MCP OAuth, signing, or publishing infrastructure.

## DPI/window evidence (2026-09-24)

`npx tsx tests/electron-dpi-smoke.ts` exit 0 on final24 with `--force-device-scale-factor=1.25`, `--high-dpi-support=1`, and a 1280×800 viewport. Renderer metrics were `innerWidth=1280`, `innerHeight=800`, `devicePixelRatio=1`, title `TSUNAMI`. Screenshot: [`artifacts/screenshots/tsunami-dpi-125-1280x800.png`](artifacts/screenshots/tsunami-dpi-125-1280x800.png), 41,716 bytes, SHA-256 `499C325D3F29517E65E1749BEB3D7AE597EB6407DC421B88F444D92FBB6B645A`.

## Final24 UI completion pass (2026-09-24 14:25 Asia/Shanghai)

| Item | Result |
|---|---|
| Installer | `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe`, 202,290,213 bytes (192.92 MiB), SHA-256 `52D8954951D1D1B2D5AF94F12D8157D2BD40D46213552C251E2367C9CB4CCCAC` |
| UI changes | Plugin install/toggle controls and Statistics view are included in renderer; both use real Host data |
| Installed checks | final24 UI smoke, packaged browser and packaged update pass; no final24 processes remain |
| Source gates | 13 Vitest files / 35 tests, typecheck and lint pass before final24 build |

Remaining external boundaries are documented in REQUIREMENTS.md.

## Final23 release candidate (2026-09-24 14:12 Asia/Shanghai)

| Item | Result |
|---|---|
| Installer | `D:\codexproject\TsunamiAI\dist\TSUNAMI-0.1.0-Windows-x64.exe` |
| Size / SHA-256 | 202,290,155 bytes (192.92 MiB) / `FF8A673967626401BD3405DDD0C0A71D8EEEF8BA846DC345BA3AEA2639E5325C` |
| Installed directory | `dist/smoke-install-final23` |
| Packaged browser | exit 0, title `TSUNAMI browser`, console diagnostic captured with empty external browser cache |
| Packaged update | exit 0, downloaded artifact verified and pending marker cleared |
| Packaged Host | exit 0, embedded Vault ready |
| Upstream state | pi and Vault tracked worktrees clean; no upstream source changes |

The release candidate includes the staged Chromium runtime, Pi context propagation, Vault lease reconciliation, UpdateManager Host IPC, real statistics view, and all previously verified local flows.

## Final27 authoritative verification (2026-09-24 16:35 Asia/Shanghai)

This section supersedes earlier artifact rows. All paths below are in the current workspace.

| Check | Result |
|---|---|
| NSIS build | `npx electron-rebuild -f -w better-sqlite3 -v 38.3.0` -> `npm run build` -> `npx electron-builder --win nsis`; all exit 0 |
| Installer | [`dist/TSUNAMI-0.1.0-Windows-x64.exe`](dist/TSUNAMI-0.1.0-Windows-x64.exe), 202,282,506 bytes (192.91 MiB), SHA-256 `5A11887A5A28A98409B1559E106F6F2D341603929A723D0DD49B65627558D23D`, `NotSigned` |
| Isolated install | `dist/smoke-install-final27/TSUNAMI.exe`, 209,828,352 bytes; NSIS uninstaller present |
| Local quality gates | `npm rebuild better-sqlite3`; `npm run typecheck`, `npm run lint`, `npm test` all exit 0; 14 Vitest files / 39 tests |
| Pi/Vault | `npm run verify:pi` exit 0 (2 requests, 25 events, real write); `npm run verify:packaged-host` exit 0 (`Embedded Vault ready`) |
| Installed agent loop | `npx tsx tests/electron-vertical.ts` exit 0 (2 requests, 28 events, real `electron-result.txt`) |
| UI/background/recovery | `electron-install-smoke.ts`, `electron-background.ts`, `packaged-crash-recovery.ts` exit 0; title TSUNAMI, detached Host event recovery, `interrupted` + `run.interrupted` |
| Browser/update | `packaged-browser.ts` exit 0 with external browser cache disabled; `packaged-update.ts` exit 0 (`phase=ready`, 24 bytes) |
| DPI | `electron-dpi-smoke.ts` exit 0 at 1280x800 with forced 125% scale; title TSUNAMI |

### Final27 screenshots

| Screenshot | Bytes / SHA-256 |
|---|---|
| [`artifacts/screenshots/tsunami-light-zh.png`](artifacts/screenshots/tsunami-light-zh.png) | 41,898 / `A7FEC7230853BDFBF545FD882AAD8E2F51843F1209FE89CDCB99706388417C62` |
| [`artifacts/screenshots/tsunami-dark-en.png`](artifacts/screenshots/tsunami-dark-en.png) | 40,616 / `32025FA81348253471E458D4EEFA8944602A1EA1A0715D26A484753955B8131F` |
| [`artifacts/screenshots/tsunami-dpi-125-1280x800.png`](artifacts/screenshots/tsunami-dpi-125-1280x800.png) | 41,211 / `43DE777E8E0799899F3B98BEA1EB0FA036AF51B2D5936C3B6F5A0A159315EA05` |

The installer contains the Pi coding-agent, pi-ai, generated Vault, bundled Vault core, Playwright runtime, and staged Chromium Headless Shell. No live external account or signing service was used; those states remain explicitly external-blocked.

### Final27 abort evidence (post-build)

`npx tsx tests/packaged-abort.ts` exited 0 (`ok=true`): a real final27 Host held an OpenAI-compatible HTTP request, `abortRun` closed the pending connection, and the persisted run status was `cancelled`. The fixture listens for the HTTP socket `close` event because the request body has already ended; this distinguishes actual connection teardown from a label-only status update.
