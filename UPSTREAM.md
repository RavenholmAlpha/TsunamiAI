# 上游与版本记录

本文件记录 TSUNAMI 当前直接参考的本地源码。版本和能力以本地 checkout 为准；不把 npm registry 上的其他版本当作已验证实现。

## 固定来源

| 上游 | 本地路径 | Remote | 固定 revision | tag/描述 | 许可事实 | 当前修改 |
|---|---|---|---|---|---|---|
| pi | `pi/` | `https://github.com/earendil-works/pi` | `002fc8385268300ca91a5fc95f935c2afbbdac02` | `v0.87.1-12-g002fc8385` | MIT，见 `pi/LICENSE` | 无；作为源码参考和适配目标 |
| Vault | `vault/` | `https://github.com/RavenholmAlpha/vault` | `051a5ee8bffc6cb45295cc258a4cfc48182f9df5` | `v0.1.0` | `package.json`/README 声明 ISC；根目录未发现 LICENSE 文件 | 无；作为嵌入式服务参考 |

审查时两个仓库均为 `main...origin/main` 且无未提交修改。pi workspace 包版本为 `0.87.1`，pi 根 workspace 版本为 `0.0.3`；Vault 包版本为 `0.1.0`。锁文件分别为 `pi/package-lock.json` 和 `vault/package-lock.json`，均 lockfile v3。

## 复用范围

### pi

TSUNAMI 计划直接通过包导出或受控 adapter 使用：

- `@earendil-works/pi-ai`：Provider/Models、OpenAI Chat Completions、OpenAI Responses、Anthropic Messages、OpenAI Codex OAuth/Responses。
- `@earendil-works/pi-coding-agent`：`createAgentSession`/runtime、SessionManager、compaction、tools、skills、resource loader、extensions 和 Windows PowerShell 工具。
- `@earendil-works/pi-agent-core`：真实 Agent loop、工具结果和事件语义。
- `@earendil-works/pi-durable` 与 `@earendil-works/pi-session-backend-sqlite-node`：在完成 owner/并发/迁移审查后选择会话持久化实现。
- `@earendil-works/pi-protocol`/`pi-client`/`pi-server`：仅复用已验证的 envelope/CBOR/服务路由概念；Windows named pipe、认证和 Host lifecycle 由 TSUNAMI 实现。

不得通过启动交互式 pi CLI、抓终端输出或在 TSUNAMI 中复制一套不可追踪的 fake agent 来替代这些能力。

### Vault

TSUNAMI 计划通过 `vault/src/core/*`、`src/storage/*` 的 adapter 嵌入 Task/Run/Lease/Commit/Snapshot/Artifact/Event/Search/Git/Stats 核心。Host 负责显式数据目录、初始化和关闭，产品 UI 使用 typed contract，不把 Vault 仅作为“配置了一个 URL”的 MCP server。任何直接导入源码的做法都必须保留 ISC 声明、固定 revision，并验证 better-sqlite3 与 Electron ABI。

## 本地补丁规则

截至本记录，pi/Vault 没有 TSUNAMI 修改。若后续发现必须改上游：

1. 在 `pi/` 或 `vault/` 的独立分支记录最小补丁及原因，不覆盖用户修改。
2. 在本文件新增 revision、文件路径、接口变化、上游 issue/PR 和回滚办法。
3. 保持产品逻辑在 `desktop/`、`runtime/`、`pi-adapter/`、`vault-adapter/` 等 TSUNAMI 层，补丁只解决可复用能力缺口。
4. 按各仓库 `AGENTS.md`/README 的规则执行 typecheck、检查和测试；不要修改锁文件来绕过检查。

## 升级流程

升级不是本次初始审查的结论。执行时必须：

1. 保留当前 revision 和工作树快照，读取上游 changelog、license 和 breaking changes。
2. 在隔离 checkout 中更新单个上游，重新核对 package exports、实际类型、OAuth、session、tool、Windows 路径和 native dependencies。
3. 运行 TSUNAMI 的 provider/agent/session/Vault contract tests 以及 Windows package smoke；比较事件 schema、会话迁移和数据模型。
4. 更新本文件、`DECISIONS.md`、`REQUIREMENTS.md` 与 `VERIFICATION.md`，明确实现/验证/外部联调边界。
5. 只在证据充分且可回滚时合入，保留上游版权和许可证声明。

## 2026-09-24 TSUNAMI 集成快照

- `src/runtime/pi-adapter.ts` 是 JSONL RPC process adapter，能够探测 source checkout 或 packaged `rpc-entry.js`；fixture/final package 时 `pi/packages/coding-agent/dist` 不存在，故 fixture 未形成 Pi RPC 证据。该 dist 于 01:50 后生成，但没有重新打入 final installer 或重跑 Pi smoke。
- `pi/packages/ai/dist` 存在并被 electron-builder 打入 `resources/upstream/pi-ai`；final installer resources 没有后生成的 coding-agent dist。
- `src/runtime/vault-adapter.ts` 会尝试加载 `vault/dist/src/core/index.js`；fixture/final package 时该路径不存在并使用 MemoryStore fallback。Vault dist 于 01:50 后生成，但未重新打包或执行 Vault contract smoke。
- 最终 package 序列设置 `npmRebuild:false`，显式用 `npx electron-rebuild -f -w better-sqlite3 -v 38.3.0` 后执行 build/NSIS；direct Host 和 `dist/smoke-install-final4` smoke 通过。随后 `npm rebuild better-sqlite3` 恢复 Node 137 并通过 Node gates。这些事实不构成对 pi/Vault 的源码修改，也不能从上游版本记录中删除。

## 2026-09-24 final integration snapshot

- Generated artifacts now exist: pi offline dist and Vault dist. TSUNAMI adds `src/runtime/pi-adapter.ts` for Pi JSONL RPC, `src/runtime/vault-adapter.ts` plus `vault-bundle-entry.ts` for bundled Vault core, and `src/runtime/memory.ts` for durable fallback/mirroring.
- The final package includes Pi/Vault runtime resources and their required external package set under `resources/upstream/node_modules`; `npmRebuild=false` plus explicit `electron-rebuild` keeps the packaged native ABI stable.
- Both upstream Git repositories remain clean in tracked files. Generated model data/dist are ignored build artifacts produced by their documented build commands; no upstream source code was patched.

## Latest final integration snapshot (02:51)

The final package now embeds the generated Pi coding-agent/ai dist, Pi runtime dependency set, Vault dist, and a bundled Vault core entry with an explicit `closeDb` hook. The Pi adapter sets `PI_PACKAGE_DIR` for packaged assets and prefers bundled RPC entrypoints. No tracked pi/Vault source changes were made; generated dist/model data were produced by upstream build commands and remain ignored artifacts. Final package and smoke evidence are in `VERIFICATION.md`.

## Final upstream integration snapshot (2026-09-24 07:25 Asia/Shanghai)

- **pi**: revision `002fc8385268300ca91a5fc95f935c2afbbdac02`, `v0.87.1-12-g002fc8385`, clean tracked worktree. TSUNAMI runs generated `@earendil-works/pi-coding-agent` RPC through `src/runtime/pi-adapter.ts`; packaged `resources/upstream/pi-coding-agent` is preferred and `PI_PACKAGE_DIR` is set.
- **Vault**: revision `051a5ee8bffc6cb45295cc258a4cfc48182f9df5`, `v0.1.0`, clean tracked worktree. TSUNAMI builds an isolated `vault-bundle.cjs`, injects `VAULT_*` data paths, exports `closeDb`, and prefers the installer-owned bundle before checkout paths.
- **Generated artifacts**: Pi model data/coding-agent dist and Vault dist were produced by their existing build commands. They are ignored generated output; no pi/Vault source or lockfile was edited.
- **Packaging evidence**: final14 includes Pi coding-agent/AI, Vault, and required external dependencies. The installed vertical test completed a Pi tool loop and Vault session lifecycle while the workspace native module was intentionally on Node ABI 137.

## Final15 runtime evidence

- No pi/Vault tracked source changes were made after the previous snapshot.
- TSUNAMI-side changes added Pi protocol fixtures, packaged-resource lookup, Vault/Host skill IPC, and renderer event replay from Host snapshots. Final15 revalidated the generated upstream artifacts without changing their revisions.
- Final19 also stages Playwright Chromium during the existing local build and packages the runtime under `resources/upstream/playwright`; no pi or Vault source changes were made.
