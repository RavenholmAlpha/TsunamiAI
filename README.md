<div align="center">

# TSUNAMI

Windows 优先的桌面 Coding Agent Harness

![version](https://img.shields.io/badge/version-0.1.0-blue)
![platform](https://img.shields.io/badge/platform-Windows%20x64%20%7C%20macOS-0078D6)
![electron](https://img.shields.io/badge/Electron-38.3.0-47848F)
![node](https://img.shields.io/badge/Node-24-339933)
![typescript](https://img.shields.io/badge/TypeScript-5.9-3178C6)
![status](https://img.shields.io/badge/status-release%20candidate-orange)

[快速开始](#快速开始) · [功能](#功能) · [架构](#架构) · [开发](#开发) · [验证状态](#验证状态) · [文档](#文档)

</div>

---

TSUNAMI 把真实的 Agent 工具循环、多 Agent 协作和长期记忆放进一个桌面应用。Electron UI 连接独立常驻的 Runtime Host；Host 通过内置的 Tsunami Engine（`engine/`，源自 [pi](https://github.com/earendil-works/pi)）执行工具，并把协作任务、运行记录与记忆写入嵌入式 [Vault](https://github.com/RavenholmAlpha/vault)。

项目数据和凭据保存在当前用户的数据目录，不写入安装目录。

## 功能

| 模块 | 说明 |
|---|---|
| 模型接入 | OpenAI Chat Completions、OpenAI Responses、Anthropic Messages，以及 ChatGPT / Codex OAuth（浏览器登录或设备码） |
| 运行模式 | Plan、Execute、Goal；Execute 通过 Engine 调用真实工具，事件与文件差异在会话和 Changes 面板可查 |
| 权限 | 人工审批、自动审批、完全权限、YOLO 四档，统一审批审计 |
| 后台运行 | 关闭窗口或退出 UI 后 Host 继续执行；重新打开按事件游标补齐会话。要连同后台任务一起结束，在 macOS 的应用菜单或菜单栏图标菜单中选择“退出并停止后台任务” |
| 崩溃恢复 | Host 意外结束后，应用会自动重新启动并连接它，原因记录在数据目录的 `logs/runtime.log`；Host 被强杀后，运行中任务标记为 `interrupted` / `unknown`，不自动重放可能有副作用的工具 |
| 多 Agent | 独立 Git worktree、Vault 交接、失败与重复保护 |
| Goal | 持久目标，支持暂停/继续、无进展阻断、预算耗尽和证据完成 |
| Skills | 本地目录或固定 Git commit 安装，可选子目录；启停、按需读取引用、脚本执行、更新冲突保护 |
| MCP | 官方 SDK，支持 stdio、Streamable HTTP、兼容 SSE；Tools / Resources / Prompts |
| 记忆 | Vault 跨会话记忆，按项目检索，保留来源和状态 |
| 工作区 | 右侧栏可切换聊天、终端、文件、浏览器、变更、运行详情和工件；每轮对话显示修改文件及增删行数 |
| 终端 | 基于 `node-pty` 和 xterm 的交互式 PowerShell，在当前项目根目录启动，可添加多个终端 |
| 浏览器与附件 | Electron 原生网页视图与供 Agent 调用的 Playwright 浏览器；粘贴图片显示缩略图，附件按 SHA-256 存储并校验 |
| 调度 | 唯一运行键 CAS 认领，支持 skip / catch-up-once 错过策略 |
| 插件 | 本地插件安装、调用、启停、卸载，见 [PLUGIN_SDK.md](PLUGIN_SDK.md) |
| Git | status、diff、checkpoint、worktree，保留用户改动 |
| 更新 | 读取 manifest、SHA-256 校验、下载、备份和待安装标记 |
| 界面 | 中文 / 英文，浅色 / 深色，已测试 1280×800 与 125% 缩放 |

## 快速开始

### 安装

1. Windows：运行 `dist/TSUNAMI-Sci-0.1.0-Windows-x64.exe`（本地构建，未签名，Windows SmartScreen 可能提示）。
   macOS 14 及以上：打开 `dist/TSUNAMI-Sci-0.1.0-macOS-x64.dmg`（Intel）或 `…-macOS-arm64.dmg`（Apple 芯片），把 TSUNAMI Sci 拖进“应用程序”。首次打开见[下文](#macos-首次打开)。
2. 打开 TSUNAMI，选择 **添加项目**。
3. 进入 **设置 → 配置模型** 添加模型连接。

### macOS 首次打开

没有经过 Apple 公证的安装包，从网上下载后第一次打开会被 macOS 拦下，提示“Apple 无法验证”。确认安装包来源可信后：

1. 双击 TSUNAMI Sci，在提示中点“完成”（不要点“移到废纸篓”）。
2. 打开 **系统设置 → 隐私与安全性**，在页面下方找到 TSUNAMI Sci，点 **仍要打开**，再用登录密码或触控 ID 确认。

每个下载的版本只需确认一次。在自己的 Mac 上构建的应用不会被拦。

模型密钥用系统钥匙串加密。没有 Apple 证书签名的应用，每装一个新版本，macOS 都可能询问是否允许它使用钥匙串中的 “TSUNAMI Sci Safe Storage”，输入登录密码并点 **始终允许** 即可。

### 配置模型

- **API Key / 兼容端点**：选择 OpenAI Chat Completions、OpenAI Responses 或 Anthropic Messages，填入 Base URL 与 Key。
- **ChatGPT 订阅**：选择 “ChatGPT / Codex OAuth”，保留官方 Base URL 和预填的 Codex 模型，点击 “ChatGPT 登录” 或 “设备码登录”。授权成功后连接自动保存并选中。

OAuth 凭据由 Host 加密保存，运行前自动刷新。ChatGPT 订阅凭据只用于 Codex 路径，不用于 OpenAI API 计费端点。

### 第一个任务

选择 Plan、Execute 或 Goal，输入任务即可。首次使用建议保持 **人工审批**。

### 工作区

右侧工具栏可切换聊天、终端、文件、浏览器、变更、运行详情和工件。打开“终端”会在当前项目目录启动 PowerShell（macOS 上是你的登录 shell），“新建”可添加终端；切换面板后终端会话继续运行。浏览器面板可输入地址查看页面，Agent 的浏览器工具可读取和操作网页。对话输入框支持粘贴或拖入图片，发送前可从缩略图移除。`Ctrl+B` 切换左侧栏，`Ctrl+K` 打开命令面板。

> [!WARNING]
> 权限档位是应用内审批规则，不是操作系统沙箱。插件和第三方 Skills/MCP 以当前 Windows 用户权限运行。升级权限前请确认项目和工具来源。

## 架构

```text
┌──────────────────────────┐        ┌──────────────────────────────────────────┐
│  Electron                │        │  Runtime Host（独立常驻进程）              │
│  ├─ main / preload       │  IPC   │  ├─ Agent Engine ── Engine RPC 子进程      │
│  └─ React renderer       │◀──────▶│  ├─ Vault core（任务/运行/快照/记忆）       │
│     仅持有展示状态        │ named  │  ├─ SQLite（项目/会话/运行/审批/事件）      │
└──────────────────────────┘  pipe  │  ├─ Skills · MCP · Plugins · Scheduler    │
                                    │  ├─ Git · Browser · Attachments           │
                                    │  └─ SecretStore（模型与 OAuth 凭据）        │
                                    └──────────────────────────────────────────┘
```

- Renderer 不直接访问数据库、命令或密钥。
- `src/shared/contracts.ts` 定义 Host 方法、事件和读模型。事件带 `sequence`、`eventId`、`timestamp`、`schemaVersion`，UI 重连后从 snapshot 补齐。
- Engine JSONL session 是模型上下文的权威来源；跨数据库更新不宣称原子，不确定副作用标为 `unknown`。

完整说明见 [ARCHITECTURE.md](ARCHITECTURE.md)，关键取舍见 [DECISIONS.md](DECISIONS.md)。

## 开发

### 环境要求

- Windows 10/11 x64，或 macOS 14 及以上（Intel 或 Apple 芯片）
- Node.js 24（ABI 137）；在 Mac 上须与芯片一致（Intel 用 x64 版，Apple 芯片用 arm64 版）
- Git（macOS：`xcode-select --install`）

### 安装依赖

```powershell
npm install --ignore-scripts
npx playwright install chromium
```

`better-sqlite3` 和 `node-pty` 是原生模块，Node 与 Electron 的 ABI 不同，需要按目标重建（见下文）。

### 本地运行

```powershell
npm run rebuild:electron
npm run dev
```

`dev` 同时启动 Vite（`127.0.0.1:5173`）、Electron 主进程 TypeScript watch 和 Electron。

### 常用脚本

| 命令 | 作用 |
|---|---|
| `npm run typecheck` | renderer 与 Electron 两套 tsconfig 类型检查 |
| `npm run lint` | Biome 检查 `src` 与 `tests`，警告即失败 |
| `npm test` | Vitest 单元与集成测试 |
| `npm run verify:node` | 重建 Node ABI，运行测试和 Engine/Vault fixture |
| `npm run verify:electron` | 重建 Electron ABI，编译 Host，检查 `dist/` 中已打包的应用 |
| `npm run verify:engine` / `verify:mcp` / `verify:vault` | 单项 fixture 验证 |
| `npm run build` | 类型检查并构建 renderer、Electron、Vault bundle，staging 浏览器运行时 |
| `npm run package` | 重建 Electron 原生模块、构建应用并生成当前系统的安装包 |
| `npm run verify:package` | 检查已打包的应用是否完整，并实际运行 Host、Vault、Engine、Python 内核、终端和浏览器 |

`verify:node` 与 `verify:electron` 需分开运行，因为二者会把原生模块重建到不同 ABI。

### 打包 Windows 安装包

```powershell
npm run package
```

产物位于 `dist/`。打包后如需继续跑 Node 测试，先执行 `npm run rebuild:node` 恢复 Node ABI。缺少 Playwright Chromium 时 `npm run build` 会明确失败。
打包前请退出正在运行的开发版 Electron，它可能占用 `better_sqlite3.node` 并阻止重建。生成安装包之前会自动运行 `npm run verify:package`，应用不完整或不能工作时打包失败并列出原因；也可以单独运行它，检查任意位置的应用：`npm run verify:package -- "<应用路径>"`。

### 打包 macOS 安装包

```bash
bash scripts/build-mac-installer.sh
```

这一条命令就够了：它下载搜索工具、Python 和科学计算包，安装依赖，构建、签名并检查应用，最后在 `dist/` 生成 DMG 和 ZIP。需要联网和约 6 GB 空间；在一台 16 核 Intel Mac 上，第一次用了约 5 分钟，之后约 2 分钟。下载内容保存在 `~/.cache/tsunami-sci-packaging`，可以随时删除。

应用中的原生模块、Python 和浏览器都取自构建所用的 Mac，所以 Intel Mac 只能构建 x64 版，Apple 芯片只能构建 arm64 版。两种版本都需要时，用 GitHub Actions 的 `release-installers.yml`，它运行同一个脚本。

仓库所在路径不能含有 UUID（形如 `93c3964e-c252-…`）：npm 会在输出中抹去它，electron-builder 就找不到依赖；遇到这种路径脚本会直接停下并说明。

以下各项没有也能构建，区别如下：

| 可选项 | 设置方法 | 没有时 |
|---|---|---|
| Apple “Developer ID Application” 证书 | 放进登录钥匙串，或设置 `CSC_LINK` 与 `CSC_KEY_PASSWORD` | 只做本机签名（ad hoc）：本机可用；从网上下载后要按[上文](#macos-首次打开)手动允许 |
| Apple 公证 | 在有证书的基础上设置 `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD` 和 `APPLE_TEAM_ID` | 有证书但未公证的应用，下载后仍要手动允许 |
| 更新公钥（Ed25519） | `TSUNAMI_UPDATE_PUBLIC_KEY_FILE` 指向公钥 PEM 文件；私钥不要放进仓库 | 应用拒绝所有更新，新版本需手动下载安装 |

### 项目结构

```text
src/
├─ desktop/     Electron main、preload、Host 客户端
├─ renderer/    React UI（会话、Changes、Goal、调度、记忆、MCP、工作站等面板）
├─ runtime/     Runtime Host：Agent Engine、Engine/Vault adapter、Skills、MCP、Git、调度、更新
└─ shared/      Host 契约：方法、事件、读模型
skills/         内置 Skills
tests/          Vitest 测试与 fixture 脚本
scripts/        构建与验证脚本
engine/         Tsunami Engine 源码（自维护，源自 pi，MIT）
vault/          上游源码基线（只读）
```

TSUNAMI 的适配代码位于 `src/runtime/`。`engine/` 由本仓库直接维护；`vault/` 固定在特定 revision，不直接修改，规则见 [UPSTREAM.md](UPSTREAM.md)。

## 数据、更新与卸载

- **数据位置**：项目、会话、记忆、附件和凭据位于当前用户数据目录。
- **更新**：未配置发布源时不会报告新版本。安装更新需先结束运行中的任务并退出 Host（macOS：“退出并停止后台任务”）。如果更新后仍在使用旧版本的 Host，应用启动时会询问是否重新启动它。
- **备份与恢复**：只允许在 Host 停止后离线执行。
- **卸载**：NSIS 卸载默认只删除程序文件，保留用户数据；macOS 上先退出应用并停止后台任务，再把应用移到废纸篓，`~/Library/Application Support/TSUNAMI Sci` 中的数据会保留。删除数据前请先确认备份，再明确选择离线删除。

## 验证状态

当前为 0.1.0 release candidate。验收矩阵区分 `implemented`、`fixture-verified`、`verified` 与 `external-blocked`，详见 [REQUIREMENTS.md](REQUIREMENTS.md)。

| 状态 | 范围 |
|---|---|
| 本地安装包已验证 | 安装与首次配置、单 Agent 纵向闭环、UI 退出后台继续与重连、浏览器运行时、NSIS 安装/卸载 |
| fixture 已验证 | 三种模型协议、多 Agent、Goal、崩溃恢复、Skills、MCP 三种传输、Vault 协作、调度、插件、权限矩阵 |
| 外部阻塞 | 真实 ChatGPT/Codex 授权、真实模型服务联调、远程 MCP OAuth、代码签名、更新发布服务 |

尚未覆盖：IME 输入与更完整的高 DPI 矩阵、调度在系统休眠/时钟跳变下的行为、插件细粒度权限 UI。macOS 安装包在 Intel Mac 上构建并通过 `npm run verify:package`；Apple 芯片版、证书签名和公证未验收。Linux 仅保留平台抽象，未构建或验收。

验收命令与安装包 SHA-256 见 [VERIFICATION.md](VERIFICATION.md)。

## 文档

| 文档 | 内容 |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | 进程模型、数据归属、adapter 边界 |
| [BUILD_SPEC.md](BUILD_SPEC.md) | 产品构建规格（需求事实源） |
| [REQUIREMENTS.md](REQUIREMENTS.md) | 需求与验收矩阵 |
| [VERIFICATION.md](VERIFICATION.md) | 验收命令、证据与产物哈希 |
| [DECISIONS.md](DECISIONS.md) | 架构决策记录 |
| [PLUGIN_SDK.md](PLUGIN_SDK.md) | 插件 manifest 与入口约定 |
| [UPSTREAM.md](UPSTREAM.md) | 上游 revision、复用范围与升级流程 |
| [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) · [PROGRESS.md](PROGRESS.md) | 实施计划与进度 |

## 致谢

- [pi](https://github.com/earendil-works/pi)（MIT）：Agent 运行时、模型 Provider 与工具循环
- [Vault](https://github.com/RavenholmAlpha/vault)（ISC）：协作任务、快照与记忆核心
- [Lucide](https://lucide.dev)：图标，许可见 `src/renderer/public/licenses/LUCIDE-LICENSE.txt`

## 许可

本仓库目前未声明开源许可（`package.json` 标记为 `private`）。第三方组件遵循各自许可证。
