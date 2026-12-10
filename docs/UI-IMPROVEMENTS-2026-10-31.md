# TSUNAMI 前端改进实施记录

日期：2026-10-31　依据：[整体审计](UI-DESIGN-AUDIT-2026-10-31.md) + [嵌套逻辑评审](UI-NESTING-REVIEW-2026-10-31.md)

本次实施按"文件互斥"拆 5 条并行线（Lead 负责 `App.tsx`，其余 4 条分别负责 CSS、面板/对话框、设置行为、策略条/外观），完成后由 Lead 统一验证并复测渲染。**没有重写架构**：全部是定点修复，改动面 15 个源文件 + 6 个测试文件。

---

## 一、修复清单

### 1. 诚实性 / 死控件（9 个 P0 全部处理）

| # | 位置 | 改动 |
| --- | --- | --- |
| 1 | `SourceControlView.tsx:167-170` / `App.tsx:4230` | 「放弃更改」的确认文案改为按真实后果表述（未跟踪文件会被 **永久删除**）；DiffViewer 里的放弃入口此前**无任何确认**，现补 `ConfirmDialog` 并复用同一文案。*注：`host.ts` 的 `git clean -fd` 降级行为未改（属 runtime 语义设计），本轮只保证用户被告知后果。* |
| 2 | `App.tsx` ProviderDialog | 整屏接入 `t.*` 文案（清除 14 处硬编码中文）；移除写死的 `ravenhash` / `ai.ravenhash.org` / `gpt-6-*` 默认值与模型列表；**新增 baseUrl 必填校验**，无模型/无地址不可保存 |
| 3 | `App.tsx:7715/8039` | 删除「Responses WebSocket」死开关与其 state（保存后回弹的控件） |
| 4 | `ModelManagement.tsx` | 删除无 onClick 的「控制台 / Tag」；「导出/复制」改为真实的「复制基础地址」；4 个同义图标收敛为 1 个编辑；删除无批量动作的勾选框 |
| 5 | `ModelManagement.tsx:439/1258` | 删除硬编码假日期（`2026/08/13`、`2026/09/25`），无数据时显示 `—` 并补 `<time dateTime>` |
| 6 | `MemoryPanel.tsx` | 新增真实编辑态（行内输入 + 保存/取消 + dirty 守卫 + Enter/Esc），替换"保存当前内容"空转按钮；顺带修 `confidence undefined` 文案 |
| 7 | `SchedulePanel.tsx:197` | 编辑保存不再硬编码 `enabled:false`，改为沿用当前 enabled（不再静默停用自动化） |
| 8 | `AppearanceSettings.tsx` | Theme Studio 预览改为按当前编辑模式注入整套 token（`data-theme-preview` + 内联变量），预览代码块语法色可见；**其 133 处中文未全部本地化——见第三节剩余项** |
| 9 | `GoalPanel.tsx:126` | `verified` 改为透传 `payload.verified === true`；同步修正 `multi-agent-batch-view.test.ts` 断言 |

### 2. 设计系统 / 可读性

| 位置 | 改动 |
| --- | --- |
| `styles.css` `:root` / `[data-theme=dark]` | `--soft`：浅色 `#8fa3a6→#5a7073`（bg 2.47→4.92）、暗色 `#587174→#7d9497`（3.63→5.90）；暗色 `--muted #86a0a2→#90abab` |
| `AppearanceSettings.tsx:1164` | 派生 muted/soft 的对比度修复表面清单补入 `surface3`（附件/卡片背景），并把 `surface3` 提为常量复用 |
| `AppearanceSettings.tsx` 默认色 | 浅色语法/差异/状态 11 个默认值上调到 AA（如 syntaxKeyword 3.90→6.90、diffAdded 2.88→6.22）；加入旧值迁移；暗色实测全达标 |
| `AppearanceSettings.tsx` token 注入 | 补 `--success` / `--info`（此前只注入 `--status-*`）；补 `--radius` 映射（修 7 处恒为 8px） |
| `styles.css` | 新增 `--z-float/popover/dialog/toast` 阶梯；`.modal-backdrop` z-index **20→1200**；`.custom-titlebar` / `.right-dock` 补 `position:relative` 让 z-index 真正生效 |
| `styles.css` | 浏览器面板 `#fff`→`var(--surface)`（暗色白块消失）；新增 `.primary-btn/.secondary-btn`（此前类名不存在→裸按钮） |
| `styles.css` | 删除全局 `:focus-visible` 修改 border-radius；表单焦点由 `outline:0`+22% glow 改为 2px 实心轮廓（对比度 3.90–4.69 明 / 7.65–10.20 暗） |
| `styles.css` | `.sc-status-*` 状态字母、`.session-pin` 改达标色；源码管理文件图标六色整体加深（1.87–3.96 → 4.93–6.98） |
| `ExecutionPolicyBar.tsx` | 同一能力详情三份→一份；删除 `policy-more` 弹层；策略条 `max-height` 30vh→18vh（修 1024×768 下消息区被压到 0 的问题） |
| `App.tsx` / `styles.css` | 统计页增加 loading/error/重试与「—」未知态；Welcome 状态点改为跟随 Host 状态；辅助页副标题按页面给真实描述（删除恒等三元） |

### 3. 嵌套 / 交互 / 可访问性

| 位置 | 改动 |
| --- | --- |
| `TerminalPanel.tsx:346-382` | `span[role=button]` 嵌 `button[role=tab]` → 合法结构 + 真按钮关闭（键盘可达、stopPropagation），实测非法嵌套 **2→0** |
| `dialogs.tsx:147-174` | `<label>` 包按钮组 → `div[role=group][aria-labelledby]`，消除点击双触发 |
| `ApprovalCenter.tsx` | 风险等级/授权范围/来源从折叠改为一级可见（删外层 details）；来源/会话/代理/运行/目录合并为一行；参数区成唯一折叠层，`details` 嵌套 **1→0** |
| `CollaborationPanel.tsx` | 有内容才渲染（空面板不占位）；出现待决策时**自动滚动到可视区**（实测从视口上方 −5,113px → y=541 可见）；修协作面板在消息流里被滚走的问题 |
| `RightDock.tsx` / `ArtifactPanel.tsx` | 附件面板整块英文 → 中英双语（沿用 App 里已有中文）；删除永久 disabled 的 Remove；删 3 个从未传入的死注入 prop；Runs/子代理状态枚举本地化 |
| `TickScrollbar.tsx` | 新增 `language` 入参（默认 zh-CN 兼容），3 处硬编码中文双语化；命中区 54px→16px（hover 扩回，几何不变） |
| `MessageContentReader.tsx` | 删除 `loading && offset` 在 offset=0 时渲染的字面量 `0` |
| `McpSettings.tsx` | 删除 MCP 前接入 `useConfirm` 确认 |
| `ModelPicker.tsx` | 空态区分「尚未配置可用模型」与「没有匹配的模型」 |
| `App.tsx` | 「停止运行」对话底部入口补 `.catch` 与刷新（此前失败无任何提示）；「待处理」跳转改为聚焦审批条（不再对已删除的 details 赋值）；4 个面板改传模块级 `requestDockHost`，消除流式期间的 IPC 放大 |

### 4. 测试

- 新增/更新断言：`appearance-contrast.test.ts`（12 色 × 明暗 5 表面 ≥4.5，含 surface3）、`appearance-validation.test.ts`（`--success/--info` 注入 + `--radius` 映射）、`multi-agent-batch-view.test.ts`（verified 透传 + 缺省用例）、`goal-schedule-dialogs.test.ts`（enabled 期望）、`panel-localization.test.tsx`、`right-dock.test.tsx`（附件中文 + 无重复标题 + 状态本地化）、`maturity-workspace-ui.test.ts`（删掉已不存在的 approval details 点击）。

---

## 二、验证结果

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck`（renderer + electron） | ✅ 通过 |
| `npm run lint`（biome, 417 文件） | ✅ 0 诊断 |
| 受影响定向测试（18 个文件） | ✅ 全部通过（appearance 60、面板/Dock/权限 77、maturity 18、composer-layout 3 等） |
| `npm run build:renderer` | ✅ 28s 构建成功（仅既有大 chunk 警告） |
| `npm test -- --maxWorkers=4` | ⚠️ 913 passed / 347 failed / 13 skipped——**347 个失败全部是原生模块 ABI 不匹配**（`better-sqlite3` 按 Electron Node 139 编译，当前 Node 24 需 137）；未改动的 `store-event-bounds` 等 DB 测试同样失败，属环境问题 |
| 渲染复测（Playwright，1440/1024/暗色/设置/变更） | ✅ 对比度失败 **9/1/9/18/13 → 0/0/0/0/0**；非法交互嵌套 **2→0**；`details` 嵌套 **1→0**；横向溢出 0 |

### 渲染指标前后对比

| 指标 | 改动前 | 改动后 |
| --- | --- | --- |
| 主工作区对比度失败（浅/暗） | 9 / 1 | **0 / 0** |
| 设置页对比度失败 | 13 | **0** |
| 源码管理对比度失败（最低） | 18（1.87:1） | **0** |
| `--soft` 对比度 | 2.47 / 3.63 | **4.92 / 5.90** |
| 非法交互嵌套（浏览器视图） | 2 | **0** |
| 折叠套折叠 | 1 处 | **0** |
| 协作审阅面板位置 | 视口上方 −5,113px | **y=541（可见）** |
| 策略条高度（1440 / 1024） | 170 / 170 | **162 / 138** |
| 消息区可用高度（1024×768 极端场景） | 0（composer-layout 测试无法点击） | 有值且测试通过 |

---

## 三、剩余项（未在本轮完成，附原因）

1. **结构性布局（N1/N3）**：`attention-layer`、`OverlayHost`（portal）、统一 z 阶梯只做了"弹窗层级修正"，没有做整体浮层宿主迁移；主区仍是 topbar/run-status/approval/content 的 flex 流。影响：审批可见后高度增长（97→193px），"运行中+待审批"场景消息区在 1440 下由 280 降到 202px。需要单独一轮布局重构 + 视觉回归。
2. **导航信息架构（N4）**：活动栏/工作流导航/设置系统管理三层没有合并；10 个 View 仍有 5 个无一级入口；"运行 diff 不可达"未动。属 IA 重构，需产品确认目的地清单。
3. **i18n 收口**：ProviderDialog 已全量本地化；`AppearanceSettings` 仍有约 200 行中文未接入语言分支；769 处内联三元未收敛。
4. **命中区**：仍剩 11–13 处 <24px（会话行 23×23 按钮、折叠 summary 16–21px、策略条 select 22px）。逐组件设计才能安全统一，未做全局 min-height。
5. **`verified` 徽章仍不会亮**：UI 已按契约透传，但 `src/runtime/multi-agent.ts:761` 仍写死 `verified=false`；需要改 runtime 契约，超出本轮前端范围。
6. **ModelManagement 剩余误导项**：3 处原生 `confirm()` 未换 ConfirmDialog；「绑定/Bind」「切换/Switch」两个 info-table 按钮仍调 onEditProvider。
7. **MemoryPanel 编辑用 `<input>`**：`.product-panel textarea` 缺样式，多行内容会横向滚动；补 CSS 后可换 textarea。
8. **diff 视图三元卸载整列、split-pane 双消息管线、300ms 轮询/MutationObserver、TickScrollbar 自绘替代原生滚动条**：属 N7 数据/结构问题，未动。
9. **大包**：主 bundle 872KB、Monaco 4MB 警告仍在（未做代码分割）。

---

## 四、复验方式

```powershell
npm run typecheck
npm run lint
npx vitest run --config vitest.config.ts --maxWorkers=1 tests/appearance-contrast.test.ts tests/maturity-workspace-ui.test.ts tests/maturity-composer-layout.test.ts
npm run build:renderer

# 渲染指标复测（自带 vite server，产出 shots/ 与 reports/）
npx tsx output/ui-audit/audit.ts
npx tsx output/ui-audit/nesting.ts
npx tsx output/ui-audit/collab.ts
```

> 落盘证据：本记录、[css-changes.md](../output/ui-audit/css-changes.md)、[code-panels-impl.md](../output/ui-audit/code-panels-impl.md)、`output/ui-audit/reports/*.json`（改动后实测）、`output/ui-audit/shots/*.png`（改动后截图）。
