# 子代理能力设计

日期：2026-09-29

## 目标

让主代理（AgentEngine run）能在对话中自主派发、追问、等待、取消和合并子代理。工具面与 Claude Code / Codex / OpenCode 的心智保持一致，底层保留 MultiAgentCoordinator 已有的 DAG 调度、崩溃恢复、worktree 隔离和默认拒绝审批。

## 架构

```
主代理 run
  └─ MCP 工具通道 (startMcpToolEndpoint)
       ├─ 现有 MCP 工具
       └─ SubagentToolProvider      (新增 runtime/subagent-tools.ts)
            └─ SubagentService      (新增，封装 Coordinator)
                 └─ MultiAgentCoordinator (改造)
                      └─ 子 run（共享 cwd 或独立 worktree）
```

- AgentEngine 每次 run 向 SubagentToolProvider 注入当前 sessionId、permissionMode 和深度。plan 模式下不提供子代理工具。
- Host 组合现有 MCP provider 与 SubagentToolProvider 后传给 engine。

## 工具

| 工具 | 参数 | 行为 |
|---|---|---|
| `agent` | `description`, `prompt`, `subagent_type`, `run_in_background?`, `isolation?`, `depends_on?` | 同步：阻塞到子 run 结束，返回最终回答；worker 另附 `agentId`、分支、改动文件、diff 摘要。后台：立即返回 `agentId` |
| `send_message` | `to`, `message` | 在原子 session 上续跑一轮；子代理运行中则排队 |
| `wait_agents` | `ids`, `timeoutMs?` | 阻塞等待并返回结果 |
| `cancel_agent` | `id`, `discard?` | abort 子 run；`discard` 时删除 worktree 与分支 |
| `merge_agent` | `id` | 仅 worker：把分支合并到父工作区 |

## 角色

- 以 Markdown + frontmatter 定义：`name`、`description`、`tools`（白名单）、`model?`、`isolation?`（`shared` 或 `worktree`）。
- 查找顺序：`<project>/.tsunami/agents/*.md`，然后 `<dataDir>/agents/*.md`，最后是内置角色。同名时前者覆盖后者。frontmatter 非法时报错，不静默忽略。
- 内置角色：
  - `explore`：只读工具，共享 cwd，不能再派子代理。
  - `general-purpose`：可写，使用 worktree，可在深度限制内继续派子代理。

## 权限

- 实际权限取父代理 permissionMode 与角色 `tools` 白名单的交集；`agent` 调用只能进一步收窄，不能放宽。
- 写文件时，路径在子代理自己的 worktree 内就自动放行。shell、网络、MCP 工具以及 worktree 外的写操作照常走审批。
- 审批事件携带 `agentId`、角色和父会话，UI 标注为"来自子代理 X"。
- 父会话的"始终允许"规则，子代理不继承。

## 数据流

同步调用：

1. 解析角色。
2. 计算权限并检查深度。
3. 按隔离级别准备 cwd（worktree 基于父工作区 HEAD 创建）。
4. 创建子 session（带 `parentSessionId`）并启动子 run。
5. 等待终态后返回结果，diff 摘要上限 6000 字符。

后台调用：

- 子代理结束后，把完成摘要作为系统消息注入父会话下一次模型请求的开头。
- 父代理的 run 已经结束时，通知入队，在父会话下次运行时注入，同时推送到 UI。
- `depends_on` 复用 Coordinator 的 DAG 调度和前置上下文转发。

## 错误处理

- 超时（默认 15 分钟）：调用 `engine.abort`，返回部分回答，状态为 `timed_out`。
- 父代理被取消：级联取消所有子代理，保留 worktree。
- 进程崩溃：沿用 `recover()`；恢复后，后台子代理的完成通知照常送达。
- `merge_agent`：
  1. 父工作区不干净时拒绝；
  2. 发起审批；
  3. 执行 `git merge --no-ff <branch>`；
  4. 冲突时 `merge --abort` 并返回冲突文件列表；
  5. 成功后删除 worktree 与分支，发出 `multi_agent.merged`。
- 丢弃时发出 `multi_agent.discarded`。
- 每个父会话最多同时运行 3 个子代理，超出的排队。

## Coordinator 改造

- 拆出 `dispatchOne(spec, ctx)`，现有批处理 `run()` 基于它实现，UI 入口行为不变。
- worker 的 key 改为 `batchId:taskId`，worktree 路径改为 `worktrees/<projectId>/<batchId>/<taskId>`。
- 超时真正 abort；用 run 终态事件替代 50ms 轮询。
- 新增 `merge(id)`、`cleanup(id)`。

## 默认值

| 项 | 值 |
|---|---|
| 最大嵌套深度 | 2 |
| 每父会话并发 | 3 |
| 子 run 超时 | 15 分钟 |
| diff 摘要上限 | 6000 字符 |

## 测试

使用假 provider，沿用 `tests/*.test.ts` 与现有 fixture。

- 单元：角色解析与覆盖顺序、frontmatter 校验、权限求交、深度限制、key 与路径不跨批次冲突。
- 回归：`multi-agent-lifecycle`、`multi-agent-batch-view` 全部通过。
- 集成：
  - 同步返回结果；
  - 后台完成通知注入父会话；
  - `send_message` 续跑；
  - 超时 abort；
  - 父代理取消时级联取消；
  - 崩溃恢复后通知仍送达。
- `merge_agent`：合并成功、工作区脏时拒绝、冲突时 abort、成功后清理。
- 审批：worktree 内写文件自动放行，worktree 外写文件与 shell 需审批，审批事件带子代理标注。

## 交付阶段

1. Coordinator 底层修复与 `dispatchOne` 拆分（无新功能）。
2. 同步 `agent`、角色系统、权限求交、审批标注。
3. 后台模式、完成通知、`wait_agents`、`cancel_agent`、`send_message`、`depends_on`。
4. `merge_agent`、丢弃与清理、GoalPanel 合并/丢弃按钮。
