# TSUNAMI

TSUNAMI 是 Windows 优先的桌面 Coding Agent Harness。Electron UI 连接独立的 Runtime Host；Host 使用本地 pi 的真实 Agent/RPC 工具循环，并将协作任务与记忆写入嵌入式 Vault。项目和凭据保存在当前 Windows 用户的数据目录，不写入安装目录。

## 安装与首次配置

运行 `dist/TSUNAMI-0.1.0-Windows-x64.exe`。此本地构建未签名。安装后打开 TSUNAMI，选择“添加项目”，再进入“设置 → 配置模型”添加模型连接。OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 使用 API Key 或兼容端点。若使用 ChatGPT 订阅，选择“ChatGPT / Codex OAuth”，保留官方 Base URL 和预填的 Codex 模型，点击“ChatGPT 登录”或“设备码登录”；授权成功后连接会自动保存并选中。登录状态可在同一弹窗查看，也可重新登录或注销。OAuth 凭据由 Host 加密保存，运行前自动刷新；ChatGPT 订阅凭据仅用于 Codex 路径，不用于 OpenAI API 计费端点。

选择 Plan、Execute 或 Goal 后输入任务。Execute 会通过 Pi 调用真实工具，运行事件和文件差异可以在会话与 Changes 面板查看。权限有人工审批、自动审批、完全权限和 YOLO 四档。该策略是应用内的审批规则，不是操作系统沙箱。升级权限前应确认项目和工具来源。

关闭窗口会保留后台；退出 UI 后 Host 也能继续任务。重新打开会恢复会话和事件。强杀 Host 后，运行中的任务会标为 interrupted 或 unknown，避免自动重放可能已有副作用的工具。

## Skills、MCP、记忆与附件

Skills 可安装本地目录或固定 Git commit，可选仓库子目录；支持禁用、按需读取引用、脚本执行和更新冲突保护。MCP 支持 stdio、Streamable HTTP 与兼容 SSE；Tools、Resources、Prompts 会经真实 SDK 连接。第三方 Skills/MCP 自身所需的 Git、命令行工具和凭据需要在本机配置。

Vault 由 Host 嵌入管理任务、运行与成果。会话记忆可按项目检索，含来源和状态。附件按 SHA-256 保存于用户数据目录；浏览器工具使用打包的 Playwright Chromium Headless Shell。开发构建前执行 `npx playwright install chromium`，`npm run build` 会把该运行时 staging 到安装包；缺失时构建会明确失败。未装浏览器时应用会返回真实启动错误。

## 开发与本地验证

在 `D:\codexproject\TsunamiAI` 使用 `npm install --ignore-scripts` 安装固定依赖，再按本机 Node/Electron ABI 构建原生模块。常用命令：

```powershell
npm run typecheck
npm run lint
npm test
npm run verify:node
npm run verify:electron
npm run verify:pi
npm run verify:mcp
npx tsx tests/pi-protocol-fixtures.ts
```

`verify:node` rebuilds `better-sqlite3` for the active Node ABI before running
the Node test and Pi/Vault fixtures. `verify:electron` rebuilds for Electron,
compiles the Electron host, and runs the packaged-host check. Run them
separately when switching between Node and Electron builds.

Windows NSIS 构建顺序：

```powershell
npx electron-rebuild -f -w better-sqlite3 -v 38.3.0
npm run build
npx electron-builder --win nsis
```

打包后若要运行 Node 24 的测试，先执行 `npm rebuild better-sqlite3` 恢复 Node ABI。参考源码 `pi/` 和 `vault/` 是只读基线；TSUNAMI 适配代码位于 `src/runtime/`。

## 更新、备份与卸载

Host 的更新接口支持读取 manifest、校验 SHA-256、下载、备份和准备待安装标记。未配置发布源时不会伪造有新版本。真正安装更新需要在退出运行任务与 Host 后执行；备份恢复与删除数据仅允许停机后的离线流程。NSIS 默认卸载程序文件并保留用户数据。若需要删除用户数据，先确认备份，再明确选择离线删除策略。

本地验收命令与准确产物 SHA-256 见 [VERIFICATION.md](VERIFICATION.md)。功能边界与未完成项见 [REQUIREMENTS.md](REQUIREMENTS.md)。
