# TSUNAMI 前端界面设计审计

> **实施状态（2026-10-31 晚）**：本文档中的 P0 与大部分 P1 已实施，见 [改进实施记录](UI-IMPROVEMENTS-2026-10-31.md)；未完成项与原因在实施记录第三节。


审计日期：2026-10-31（Asia/Shanghai）　审计对象：`src/renderer/`（47 个 tsx / 29 个 ts，`styles.css` 13,286 行，`App.tsx` 8,119 行 / 294 KB）

审计方式：真实 renderer 源码 + 仿真 Host 渲染测量（Playwright，21 个界面状态、1440×900 / 1024×768 / 150% 缩放、明暗 × 中英）× 6 名审计员的分模块源码审计（共 115 条发现）。所有结论均可回溯到 `文件:行` 或实测 JSON。截图与测量数据见文末附录。

---

## 一、总体判断

**结论：这个界面的"主体"已经是一个认真设计过的产品，"壳层和外围面板"还停在功能原型阶段。** 两者处在同一窗口里，所以用户感受到的不是"功能少"，而是**细节完成度忽高忽低**：Goal 质量区会认真区分"执行成功 / 验证通过 / 人工接受"，而旁边的记忆面板有一个点了没有任何效果的「保存当前内容」；执行策略条把隔离能力、policyHash、探测时间全都诚实地摆出来，而模型管理卡片把 `2026/08/13 14:53` 这样的硬编码日期当作"最近更新"。

问题不是零散瑕疵，而是**五套体系各自为政**：

| 维度 | 现状 | 结论 |
| --- | --- | --- |
| 视觉基础（色彩/明暗/对比度） | 有完整 token 与暗色主题，但 `:root` 分散在 6 处互相覆盖；语法色 2.88–3.9:1、状态字符 1.87:1 | 有设计，没守住 |
| 设计系统落地 | `EmptyState`/`StatusBadge`/`PanelHeader`/`ListRow`/`IconButton` 全仓 **0** 引用；334 个按钮只有 2 个用 primitive | 建了不用 |
| 主流程完成度（对话/审批/Goal） | 状态机、恢复语义、证据链相当严谨 | 主体合格 |
| 外围面板完成度（模型/外观/MCP/维护/记忆/调度） | 死控件、占位日期、空转设置项、原始 JSON 直出 | 未完成 |
| 国际化 | 4 套机制并存；Appearance 211 行含中文、仅 1 处语言分支；1315 个中文字面量 | 系统性欠账 |
| 可访问性 | `--soft` 小字 2.64:1；输入框焦点环 ≈1.2:1；42 个图标按钮 30 个只有 `title`；12 处 div 点击不可键盘操作 | 补丁式 |

按用户提的三个问题，问题分布为：**"还没设计完善"约 30 项、"细节与整体不符"约 50 项、"设计不合理"约 35 项**（去重后见下文第二、三、四节）。最该先处理的是第七节「第一批」的 9 个 P0，以及第四节前 3 条布局/信息架构问题。

---

## 二、还没有设计完善的元素（半成品 / 死控件 / 占位）

> 判定标准：控件存在但点了没用、数据是编的、流程走不完、状态缺失。

### 2.1 死控件与错位动作

| # | 位置 | 现象 | 为什么是问题 |
| --- | --- | --- | --- |
| A1 | [ModelManagement.tsx:1262-1282](../src/renderer/ModelManagement.tsx#L1262-L1282)、[:1284-1299](../src/renderer/ModelManagement.tsx#L1284-L1299) | 模型卡片工具栏「控制台」与「Tag」两个按钮**没有 `onClick`** | 生产界面上摆着两个纯装饰按钮，鼠标悬停还有 hover 态，用户会反复点 |
| A2 | [ModelManagement.tsx:772-794](../src/renderer/ModelManagement.tsx#L772-L794) | 标题写「导出 / 复制」，实际执行的是 `onAddToProvider`（添加为 API 服务） | 标签与动作不符，且不可撤销地改配置 |
| A3 | [ModelManagement.tsx:683-725](../src/renderer/ModelManagement.tsx#L683-L725)、[:985-1008](../src/renderer/ModelManagement.tsx#L985-L1008)、[:1301-1323](../src/renderer/ModelManagement.tsx#L1301-L1323) | 四个不同图标全部调用 `onEditProvider` | 四个入口一个行为，图标语义失效 |
| A4 | [ModelManagement.tsx:260-262](../src/renderer/ModelManagement.tsx#L260-L262)、[:450-457](../src/renderer/ModelManagement.tsx#L450-L457) | 卡片勾选框没有任何批量动作消费 | 能勾选，但勾了不知道干什么 |
| A5 | [App.tsx:7609](../src/renderer/App.tsx#L7609)、[:7930](../src/renderer/App.tsx#L7930) | ProviderDialog 的「Responses WebSocket」开关：`useWebSocket` 从未进入 `providerData()`（[:7715-7740](../src/renderer/App.tsx#L7715-L7740)），`ProviderConfig` 也没有该字段 | 保存后回弹，开关形同虚设（**已复验**） |
| A6 | [MemoryPanel.tsx:128-139](../src/renderer/MemoryPanel.tsx#L128-L139)、[:202-204](../src/renderer/MemoryPanel.tsx#L202-L204) | 「保存当前内容」提交的 body 是 `{content: entry.content}`，而组件里**根本没有可编辑 content 的输入框** | 按钮的语义是"保存我刚改的"，但没有任何地方能改（**已复验**） |
| A7 | [App.tsx:3885](../src/renderer/App.tsx#L3885)、[:3919](../src/renderer/App.tsx#L3919)、[:3924](../src/renderer/App.tsx#L3924) | 新建分组对话框用 `.primary-btn` / `.secondary-btn`，而这两个类**在 CSS 中不存在**（grep 命中 0） | 主操作按钮退化成纯文本，且该对话框是 9 个对话框里唯一没有焦点陷阱的 |
| A8 | [App.tsx:7420](../src/renderer/App.tsx#L7420) | `{view === "plugins" ? t.connectHint : t.connectHint}` | 恒等三元，自动化/插件页的副标题永远是"连接提示" |

### 2.2 占位数据与假状态

| # | 位置 | 现象 |
| --- | --- | --- |
| A9 | [ModelManagement.tsx:441](../src/renderer/ModelManagement.tsx#L441)、[:1258](../src/renderer/ModelManagement.tsx#L1258) | 无真实更新时间时回退到硬编码 `"2026/08/13 14:53"` 与 `"2026/09/25 19:40"`，并作为 `<time>` 展示；`<time>` 还没有 `dateTime`（**已复验**） |
| A10 | [App.tsx:4816](../src/renderer/App.tsx#L4816) | 首次引导页底部写死 `<span className="host-dot ready" />`，Host 未就绪也是绿色（主标题栏 [App.tsx:2979](../src/renderer/App.tsx#L2979) 是动态的，两处判断不一致，**已复验**） |
| A11 | [App.tsx:6878-6895](../src/renderer/App.tsx#L6878-L6895) | 统计页 `stats?.runs ?? 0`：请求失败/未加载时把"未知"显示成 0，且没有 loading/error 态（**已复验**） |
| A12 | [ModelManagement.tsx:550-578](../src/renderer/ModelManagement.tsx#L550-L578) | 卡片状态字段多为写死值，"OAuth 绑定：未绑定"恒为未绑定，并把原始英文与 HTTP 码展示给用户 |
| A13 | [RightDock.tsx:789-795](../src/renderer/RightDock.tsx#L789-L795)、[ArtifactPanel.tsx:25-33](../src/renderer/ArtifactPanel.tsx#L25-L33) | Dock「附件」面板整块英文（`Attachments / Refresh / No attachments. / Remove (unavailable)`），并永久挂一个 disabled 的 Remove；中文文案在 [App.tsx:719-727](../src/renderer/App.tsx#L719-L727) 早就写好，从未传进去（**已复验**：面板未收 `copy` 属性） |

### 2.3 缺失的状态（用空态冒充加载/失败）

- [VaultGraphPanel.tsx:69-77](../src/renderer/VaultGraphPanel.tsx#L69-L77)：首次加载会先闪一句「内嵌 VAULT 不可用」，随后才被数据覆盖。
- [WorkstationPanel.tsx:73-77](../src/renderer/WorkstationPanel.tsx#L73-L77)、[MemoryDashboard.tsx:221-227](../src/renderer/MemoryDashboard.tsx#L221-L227)、[GoalQualityDetails.tsx:107-120](../src/renderer/GoalQualityDetails.tsx#L107-L120)：加载中直接渲染空态，用户分不清"没有"和"还没来"；一次失败会让错误永久挂在面板上，只有刷新整页才能恢复。
- [PullRequestPanel.tsx:56-58](../src/renderer/PullRequestPanel.tsx#L56-L58)、[SourceControlView.tsx:1206-1211](../src/renderer/SourceControlView.tsx#L1206-L1211)：PR 面板与 Diff 视图没有 loading，切文件时先换标题后取内容。

### 2.4 流程走不完 / 设置不生效

| # | 位置 | 现象 |
| --- | --- | --- |
| A14 | [App.tsx:4719](../src/renderer/App.tsx#L4719) 起 | 首次引导 Welcome 用一次性内联样式实现，第三步永远停在 "next"，没有"完成"终态 |
| A15 | [AppearanceSettings.tsx:3178](../src/renderer/AppearanceSettings.tsx#L3178)、[:3192-3227](../src/renderer/AppearanceSettings.tsx#L3192-L3227) | 主题编辑器「实时预览」不跟随浅色/深色切换（注释声称有 `data-theme-preview`，实际没有）；预览代码块的 `hljs-*` 类没有对应样式，改语法高亮看不到效果 |
| A16 | [AppearanceSettings.tsx:1404-1423](../src/renderer/AppearanceSettings.tsx#L1404-L1423) + [styles.css:8065-8069](../src/renderer/styles.css#L8065-L8069) | 「界面密度」只写 `--space-*`，而 `[data-density]` 在 CSS 里零使用、间距 token 采用率 3.5% → 该设置几乎不改变布局；「圆角风格」漏写 `--radius` |
| A17 | [GoalPanel.tsx:113-132](../src/renderer/GoalPanel.tsx#L113-L132)、[:758-765](../src/renderer/GoalPanel.tsx#L758-L765) | 子代理任务 `verified: false` 无条件写死，Host 的 `verified: true` 被丢弃 → 「已验证」徽章是死分支，每个成功任务永久显示「待验证」（**已复验**；测试 [multi-agent-batch-view.test.ts:59,67](../tests/multi-agent-batch-view.test.ts#L59) 已把该行为固化） |
| A18 | [SchedulePanel.tsx:179-200](../src/renderer/SchedulePanel.tsx#L179-L200)（关键行 `:197`） | 编辑定时任务提交时硬编码 `enabled: false`：改个名字就把自动化静默停用，无任何提示（**已复验**） |
| A19 | [SchedulePanel.tsx:161-176](../src/renderer/SchedulePanel.tsx#L161-L176)、[App.tsx:7399](../src/renderer/App.tsx#L7399) | 定时任务的执行周期在整个界面里不可编辑，旁边还躺着一个死函数 |

---

## 三、细节完成度与整体完善度不符（体系断裂）

> 判定标准：同样的事有不同的做法；更精细的部分已经 token 化/状态齐全，这里仍是硬编码和一次性实现。

### 3.1 设计系统"建而不用"

- `ui/primitives.tsx` 里 `EmptyState` / `StatusBadge` / `PanelHeader` / `ListRow` / `IconButton` **全仓 0 引用**（只有 `ConfirmDialog` 被用了 11 处）；334 个 `<button>` 只有 2 个来自 `Button` primitive（**已复验**）。
- 按钮类名 60 个、三套命名法；`.primary-btn` / `.secondary-btn` 甚至不存在（见 A7）。
- 后果：空态有 6 种实现（`.panel-empty-text`、`.workstations-empty`、`.vault-graph-empty`、`.memdash-empty`、`.dock-empty-state`、裸文本），loading 有 7 种表达，危险操作有 3 套确认机制。

### 3.2 图标三套来源

| 来源 | 数量 | 特征 |
| --- | --- | --- |
| 自绘 `AppIcon`（[AppIcons.tsx](../src/renderer/AppIcons.tsx)） | 67 处 | 统一描边 |
| 手写 `<svg>`（主要在 ModelManagement / 部分面板） | 57 处 | stroke 1 / 2 / 2.2 / 2.5，viewBox 12 / 16 / 24 混用 |
| 字符画 + emoji | 14 种 | `⌕ ✓ ◇ ¶ ▸ ▣ ▢ ◎ ● › M↓ { } <> ⌃ ⇄ × ✕ Σ ⟲ ≈ !` 与一枚 📄 |

主壳层自己就在用字符画：任务工作流、侧栏置顶、分屏、事件行、上下文表（[App.tsx:5117](../src/renderer/App.tsx#L5117) 附近）。实测源码管理面板里 `M↓` 这个字符图标的对比度只有 **1.87:1**（见第五节）。

### 3.3 国际化四套机制并存

统计（横切审计口径）：**1315 个中文字面量**——373 个在 typed copy 字典（`t.xxx` 引用 243 次）、**769 个靠就地三元**、173 个完全没有语言守卫；另有 `localizedPanelCopy`（8 个面板）与 4 类临时翻译表（`titleZh/titleEn`、`[zh,en]` 元组、if 早返回 map）。我复核了量级：renderer 中 **1344 行含中文**，其中 `language === "zh-CN" ?` 出现 **108** 次，加上 `zh ?` / `isZh ?` 共 **458** 处就地双语三元——无论口径如何，"数百处的就地三元 + 字典外的中文"成立。

最重的一处：**Theme Studio / 外观设置整体未本地化**——[AppearanceSettings.tsx:1796](../src/renderer/AppearanceSettings.tsx#L1796) 的注释直接写着 "other settings keep their existing copy"。我复核该文件：**211 行含中文，只有 1 处 `language === "zh-CN"` 分支**（分报告口径为 133 个中文字面量、2 处在语言分支，量级一致）。英文界面下预设主题名、描述、按钮、aria-label 全是中文。

其他集中点：Provider 连接对话框整屏硬编码中文（[App.tsx:7781](../src/renderer/App.tsx#L7781) 起，唯一一个整体没走 i18n 的关键路径）；Dock 附件面板整块英文（A13）；`TickScrollbar` 硬编码中文且组件不接收 `language`（「拖拽或点击可快速滚动」「提问」「点击跳转至此提问」，[TickScrollbar.tsx:396](../src/renderer/TickScrollbar.tsx#L396)、[:485-491](../src/renderer/TickScrollbar.tsx#L485-L491)）；中文界面残留 `confidence` / `Tag` / `expired` / `deploy phase` 等。

### 3.4 CSS token 层自己和自己打架

| 问题 | 数据 | 后果 |
| --- | --- | --- |
| `:root` 块分散在多处 | 实测 `:root {` 出现 **6 次**（[styles.css:1](../src/renderer/styles.css#L1)、[:8054](../src/renderer/styles.css#L8054)、[:9603](../src/renderer/styles.css#L9603)、[:10358](../src/renderer/styles.css#L10358)、[:10408](../src/renderer/styles.css#L10408)（媒体查询内）、[:12503](../src/renderer/styles.css#L12503)） | 圆角 `--radius-*` 被声明 3 遍（4/6/10 → 6/8/12 → 6/8/12，**已复验**），后写的静默覆盖，最早一套全死；[:9603](../src/renderer/styles.css#L9603) 还多出第三个名字 `--radius`；读代码无法判断最终值 |
| 字号无阶梯 | 492 处 `font-size` 仅 58 处用 token（11.8%）；11px 出现 185 次（37.6%）；≤11px 占 41.9%；9 / 10 / 10.5 / 11.5 / 12.5 六种半像素档；同时存在三套并行尺度（`--font-size-ui/code`、`--font-size-caption/body/title`、`--text-xs..xl`） | 同一屏 8 种字号（实测见第五节） |
| 间距 token 空转 | `--space-*` 在 1,128 处 gap/padding/margin 里只用了 40 次（3.5%） | 密度设置不生效（A16） |
| 状态色只注入一半 | [AppearanceSettings.tsx:1293-1313](../src/renderer/AppearanceSettings.tsx#L1293-L1313) 只写 `--status-success` / `--status-info`，而 CSS 里 `var(--success)` 16 处、`var(--info)` 5 处 | 用户自定义成功/信息色只在一部分组件生效 |
| 级联靠补丁层 | 唯一选择器 1,742，**重复声明组 182**；`.conversation-header` 被定义 9 次；同一组件存在两代定义 | 改一处坏另一处 |
| 死样式 | 1,098 个 class 里 **117 个（10.7%）在 src 全库零引用**，抽查 ≈939 行 | 维护成本与误导 |
| 暗色漏网 | [styles.css:9452-9463](../src/renderer/styles.css#L9452-L9463)、[:9589-9600](../src/renderer/styles.css#L9589-L9600) 浏览器面板硬编码 `#fff` | 暗色下是一整块刺眼白（**已复验**） |
| 其他 | `border-radius` 352 处仅 23.6% 用 token、`box-shadow` 15.2%、`!important` 40、z-index 21 种值、媒体查询 28 条/13 种条件、`prefers-reduced-motion` 9 块却有 4 种减速值、`:focus-visible` 改 `border-radius` 导致控件获得焦点时形状跳变 | — |

### 3.5 反馈层强度不一致

同一面板、同类操作，反馈方式完全不同：

- stage / unstage / discard 忽略 `{success:false}`（失败静默，[SourceControlView.tsx:114-193](../src/renderer/SourceControlView.tsx#L114-L193)），而 commit / pull / push 都检查返回值；提交成功零提示。
- 错误提示是 11px、**4 秒自动消失**的原始 git stderr（[SourceControlView.tsx:83-88](../src/renderer/SourceControlView.tsx#L83-L88)）。
- 「停止运行」三个入口两套反馈：对话底部 working-row 的 `abortRun` 无 catch、无 `refresh()`（[App.tsx:4423](../src/renderer/App.tsx#L4423)），RunStatusBar 的有（[:3789-3806](../src/renderer/App.tsx#L3789-L3806)）。
- 危险操作确认三套机制并存：`ConfirmDialog`（删项目/会话）、`window.confirm`（删供应商 [ModelManagement.tsx:802](../src/renderer/ModelManagement.tsx#L802)、[:957](../src/renderer/ModelManagement.tsx#L957)、[:1392](../src/renderer/ModelManagement.tsx#L1392)；关闭未保存文件 [FileExplorer.tsx:426](../src/renderer/FileExplorer.tsx#L426)）、完全无确认（删 MCP [McpSettings.tsx:230-236](../src/renderer/McpSettings.tsx#L230-L236)、卸载技能 [App.tsx:7264](../src/renderer/App.tsx#L7264)、恢复默认外观 [AppearanceSettings.tsx:2727](../src/renderer/AppearanceSettings.tsx#L2727)、子代理「丢弃」[RightDock.tsx:583](../src/renderer/RightDock.tsx#L583)）。

### 3.6 状态语义与文案

- 子代理 diff 拿不到时 Host 回 `[Diff unavailable: …]`（[subagent-service.ts:934-942](../src/runtime/subagent-service.ts#L934-L942)），UI 渲染成「1 file, +0 −0」（[GoalPanel.tsx:44-56](../src/renderer/GoalPanel.tsx#L44-L56)）——**把错误显示成一个具体的错误结论**。
- 原始 JSON / 调试键值直接进界面 5 处：[SchedulePanel.tsx:222-229](../src/renderer/SchedulePanel.tsx#L222-L229)、[GoalPanel.tsx:695-702](../src/renderer/GoalPanel.tsx#L695-L702)、[GoalQualityDetails.tsx:280-288](../src/renderer/GoalQualityDetails.tsx#L280-L288)、[GoalVerificationDialog.tsx:406-421](../src/renderer/ui/GoalVerificationDialog.tsx#L406-L421)、[CollaborationPanel.tsx:345-347](../src/renderer/CollaborationPanel.tsx#L345-L347)。
- 同一概念多种叫法：运行/执行、工件/附件/附件与工件（[rightDockState.ts:67](../src/renderer/rightDockState.ts#L67) vs [App.tsx:181](../src/renderer/App.tsx#L181)、[:719-723](../src/renderer/App.tsx#L719-L723)）、目标三种叫法、记忆 vs 记忆库。
- 时间/数字/文件大小共 24 处 `toLocale*`，只有 1 处跟随界面语言（[App.tsx:6379](../src/renderer/App.tsx#L6379)）。

### 3.7 Dock 壳层三套标题栏

- Dock 头部（[RightDock.tsx:846-857](../src/renderer/RightDock.tsx#L846-L857)，36px / 12px）
- 面板自带 `product-panel` h2（20px，[ArtifactPanel.tsx:71-80](../src/renderer/ArtifactPanel.tsx#L71-L80)、[BrowserPanel.tsx:172-186](../src/renderer/BrowserPanel.tsx#L172-L186)）
- PR 面板直接借 `.terminal-header`（[PullRequestPanel.tsx:162-172](../src/renderer/PullRequestPanel.tsx#L162-L172)）

并且 Dock 里的「聊天」是主对话的**劣化复制**：纯文本无 Markdown、无时间、无工具卡（[RightDock.tsx:164-230](../src/renderer/RightDock.tsx#L164-L230)），「运行详情」裸枚举状态值。

---

## 四、设计不合理的元素（布局 / 信息架构 / 交互）

### 4.1【实测·最严重】垂直空间分配失衡：对话视口只占三成

1440×900，一个"正在运行 + 有待审批"的会话（这是 agent 应用的核心场景）：

| 区域 | 高度 |
| --- | --- |
| 自定义标题栏 | 36 |
| 顶栏 | 52 |
| 运行状态条 | 34 |
| 审批中心（内联在顶栏下方） | 97 |
| 会话头部 | 56 |
| **执行策略条（有当前运行时出现）** | **170** |
| **对话流可视区** | **280（占窗口 31%）** |
| 作曲家 | 126 |

1024×768 更糟：可视宽度 764，执行策略条仍固定 170px（占工作区高度 23%），对话流可视区约 194px。策略条本身还把同一组"隔离能力 / 可用原因 / policyHash / 探测时间"渲染了**两份**（[ExecutionPolicyBar.tsx:185](../src/renderer/ExecutionPolicyBar.tsx#L185) 与 [:288](../src/renderer/ExecutionPolicyBar.tsx#L288)），有持久策略时两块静态相邻。

> 建议：策略条默认折叠为一行摘要（权限 / 模式 / 模型），详情进 popover；审批条改为紧凑行 + 展开；对话视口应保证 ≥55% 窗口高度。

### 4.2【实测】阻塞式协作审阅被埋在滚动历史里

带 70 条历史的会话里，`.collaboration-panel` 位于 **y = -5,113px**（滚动区高 280px，`scrollTop` 5,572），「提交回答」「批准此版本」「终止任务」全部在视口上方 5,000+ px。这是一块**需要立即决策的阻塞 UI**，却放在了自动滚到底的消息流里（[App.tsx:4194-4223](../src/renderer/App.tsx#L4194-L4223)）。

对比：审批中心已经做对了——它固定在 y=122（顶栏下方），不随消息滚动。协作审阅应复用同一处理方式。

### 4.3 审批卡：6 个同级按钮、无主次、风险被折叠

[ApprovalCenter.tsx:176-226](../src/renderer/ApprovalCenter.tsx#L176-L226)、[:270-321](../src/renderer/ApprovalCenter.tsx#L270-L321)

同一行里并列：转到来源 / 查询状态 / 拒绝此操作 / 本会话允许相同操作 / 允许一次 / 终止来源任务，全部 28px 高、同一视觉权重；只有「允许一次」是 primary。「本会话允许相同操作」这种扩大授权范围的动作没有二次确认；风险等级被折叠进 `<details>`，且风险值是原始英文串；所有审批（不论风险高低）统一用 warning 边框。

> 建议：主操作 = 拒绝 / 允许一次（并列但颜色明确），其余进溢出菜单；「本会话允许」加二次确认；风险等级在一级信息里用颜色+图标表达。

### 4.4 源码管理：「放弃更改」= 不可恢复删除未跟踪文件

[SourceControlView.tsx:164-193](../src/renderer/SourceControlView.tsx#L164-L193) + [host.ts:3193](../src/runtime/host.ts#L3193)、[:3210](../src/runtime/host.ts#L3210)、[:3236](../src/runtime/host.ts#L3236)（**已复验**）

`gitDiscard` 的降级链最终执行 `git clean -fd -- <path>`（删除未跟踪文件）；而确认框只说「放弃更改」，DiffViewer 里的放弃按钮（[App.tsx:4175-4185](../src/renderer/App.tsx#L4175-L4185)）**连确认都没有**。AI agent 新建的文件默认就是 untracked，所以这是一个"一键删除 agent 刚写完的文件"的路径。

### 4.5 远端分支被当成本地分支 → detached HEAD

[SourceControlView.tsx:309-329](../src/renderer/SourceControlView.tsx#L309-L329)、[host.ts:3503-3520](../src/runtime/host.ts#L3503-L3520)。`isRemote` 与 checkout 前缀剥离只认 `origin|upstream`，而本仓库 remote 实测叫 `gh`：点 `gh/master` 会执行 `git checkout gh/master` 进 detached HEAD，随后头部显示分支名「HEAD」（**已复验** remote 名）。

### 4.6 Diff 视图两套渲染、可读性不足

- 统一模式无行号；回退模式用 **diff 文本行号冒充文件行号**（[SourceControlView.tsx:1311-1391](../src/renderer/SourceControlView.tsx#L1311-L1391)）。
- 渲染路径取决于是否传 `onApplyHunk`（[:1206-1211](../src/renderer/SourceControlView.tsx#L1206-L1211)）。
- 并排视图剥掉 `+`/`-`，仅靠色相区分增删（[diffModel.ts:68-69](../src/renderer/diffModel.ts#L68-L69)）——色盲不可用。
- 文件行的暂存/放弃按钮只在 hover 出现（[SourceControlView.tsx:909-947](../src/renderer/SourceControlView.tsx#L909-L947)），实测命中区 **23×23px**。

### 4.7 原生滚动条被 54px 自绘覆盖层取代

`conversation-scroll::-webkit-scrollbar { display: none }`（[styles.css:1323](../src/renderer/styles.css#L1323) 附近）+ `TickScrollbar` 覆盖层：54px 宽、mousedown 即跳转、300ms `setInterval` + `MutationObserver` 全量观察（[TickScrollbar.tsx:140-163](../src/renderer/TickScrollbar.tsx#L140-L163)）。鼠标一按就跳页（不是拖拽），且"滚动条"变成 54px 宽的点击热区，会吃掉右侧点击。

### 4.8 设置中心信息架构

- 无搜索；外观被拆成两个 tab；「常规」tab 是杂物间；内容宽度从 820px 跳到 1320px（[App.tsx:6945-7183](../src/renderer/App.tsx#L6945-L7183)）。
- 页头三层标题、副标题复用运行时状态文案 `connectHint`（[App.tsx:6908-6918](../src/renderer/App.tsx#L6908-L6918)）。
- 取色器完全不可键盘操作、hex 输入无标签且拒收不带 `#` 的颜色（[AppearanceSettings.tsx:1597-1655](../src/renderer/AppearanceSettings.tsx#L1597-L1655)）。
- 字体下拉不校验是否安装，选项里还有 macOS 专属字体（[:2423-2438](../src/renderer/AppearanceSettings.tsx#L2423-L2438)）。
- 「系统管理」是活动栏的重复入口且换了名字（[App.tsx:7140-7176](../src/renderer/App.tsx#L7140-L7176) vs [:3116-3160](../src/renderer/App.tsx#L3116-L3160)）。

### 4.9 导航与信息架构

- 活动栏「终端与浏览器」把 PR + 终端 + 浏览器三个不相干面板**纵向堆在一个滚动列**里（[App.tsx:7356-7376](../src/renderer/App.tsx#L7356-L7376)）。
- 「变更」有两个视图（左栏 SourceControlView vs Dock ChangesPanel）。
- Git 工作树被塞进「记忆」视图（[MemoryDashboard.tsx:397-404](../src/renderer/MemoryDashboard.tsx#L397-L404)），「移除」无确认。
- 顶部工作流导航的「验证」跳到「持久目标」页面（[App.tsx:2911-2945](../src/renderer/App.tsx#L2911-L2945)、[TaskWorkflowNav.tsx:15-26](../src/renderer/TaskWorkflowNav.tsx#L15-L26)）。
- 模型 / 模式 / 权限各有 2–3 个入口，且分段按钮 vs 原生 select 混用（[App.tsx:4084](../src/renderer/App.tsx#L4084) 附近）；`getComposerControlGroups` 声明的分组没有参与渲染。

### 4.10 其他交互不合理项

| 位置 | 问题 |
| --- | --- |
| [App.tsx:4932](../src/renderer/App.tsx#L4932)、[MessageContentReader.tsx:290-297](../src/renderer/MessageContentReader.tsx#L290-L297) | 超长消息在正文区不渲染（`largeVerifiedText ? null`），校验完成前正文空白；完成后以裸 `<pre>` 呈现，丢 Markdown 与复制入口 |
| [MessageContentReader.tsx:243](../src/renderer/MessageContentReader.tsx#L243) | `{state.status === "loading" && state.offset}` 在 offset=0 时会渲染出字面量 `0`——状态区里出现一个杂散数字（**已复验**） |
| [UnconfirmedSubmissionPanel.tsx:46](../src/renderer/UnconfirmedSubmissionPanel.tsx#L46) | 待确认面板泄露内部枚举（`execute` / `auto`），发送中整块消失，取消无确认无撤销 |
| [ExecutionPolicyBar.tsx:275](../src/renderer/ExecutionPolicyBar.tsx#L275) | **能力探测失败**被呈现成"隔离不可用"并禁用选项（失败 ≠ 不支持） |
| [CodeEditor.tsx:71-83](../src/renderer/CodeEditor.tsx#L71-L83)、[FileExplorer.tsx:599-629](../src/renderer/FileExplorer.tsx#L599-L629) | 编辑器默认开 minimap、没有可见的保存入口、关闭未保存文件用 `window.confirm` |
| [gitUtils.ts:31-62](../src/renderer/gitUtils.ts#L31-L62)、[:120-152](../src/renderer/gitUtils.ts#L120-L152) | `parseGitStatus` 把三种异常状态都解析成"正常"：空输出=干净仓库、`fatal:`=未初始化、冲突=已修改 |
| [ModelPicker.tsx:205-209](../src/renderer/ModelPicker.tsx#L205-L209) | 空态一律显示"没有匹配的模型"（连"没有配置模型"也这么说）；已停用供应商完全不可见 |
| [WorkstationPanel.tsx:235-241](../src/renderer/WorkstationPanel.tsx#L235-L241)、[:405-418](../src/renderer/WorkstationPanel.tsx#L405-L418) | 画布滚轮缩放不阻止默认行为（缩放同时滚动整页）；全程无键盘操作 |
| [VaultGraphPanel.tsx:240-248](../src/renderer/VaultGraphPanel.tsx#L240-L248)、[styles.css:2910-2919](../src/renderer/styles.css#L2910-L2919) | VAULT 图节点文字 10px，再被 SVG `viewBox` 缩小；只有鼠标悬停一条交互路径 |
| [App.tsx:6914-6918](../src/renderer/App.tsx#L6914-L6918) | 设置页 H1 + 副标题 + 卡片标题三层重复 |
| [MemoryDashboard.tsx:378-383](../src/renderer/MemoryDashboard.tsx#L378-L383)、[:414-438](../src/renderer/MemoryDashboard.tsx#L414-L438) | 「锁与冲突」和「协作图谱」两张卡指向同一个面板 |
| [GoalScheduleFormDialog.tsx:44](../src/renderer/GoalScheduleFormDialog.tsx#L44) | 表单字段全部必填、无行内校验、预算要输毫秒、提交按钮文案等于标题 |

---

## 五、实测数据（Playwright 渲染测量，非估算）

测量脚本：[output/ui-audit/audit.ts](../output/ui-audit/audit.ts)（21 个界面状态）、[output/ui-audit/collab.ts](../output/ui-audit/collab.ts)。原始 JSON：[output/ui-audit/reports/](../output/ui-audit/reports/)。

### 5.1 一屏 8 种字号（工作区主界面，zh-CN 浅色）

| 字号 | 元素数 |
| --- | --- |
| 15px | 3 |
| 13px | 30 |
| 12.5px | 21 |
| 12px | 77 |
| 11.5px | 1 |
| 11.4px | 4 |
| **11px** | **44** |
| 10px | 2 |

同一屏同时存在 10 / 11 / 11.4 / 11.5 / 12 / 12.5 / 13 / 15 八个档位，其中 11px 44 处。这与"排版无阶梯、88% 硬编码"（3.4 节）互为证据。

### 5.2 对比度实测失败（低于 WCAG AA 4.5:1，浅色主题）

| 比值 | 字号 | 元素 | 前景 / 背景 |
| --- | --- | --- | --- |
| **1.87** | 11px | `.sc-syntax-icon` 字符图标 `M↓` | `rgb(56,189,248)` / `rgb(237,240,240)` |
| **2.88** | 12.5px | 代码块 `hljs-attr`（字符串键名） | `rgb(22,163,74)` / `rgb(237,240,240)` |
| **3.02** | 11px | `.sc-badge-count` / `.sc-status-tag` | `rgb(31,157,99)` / `rgb(237,240,240)` |
| **3.11** | 12.5px | 代码块 `hljs-property` | `rgb(234,88,12)` / `rgb(237,240,240)` |
| **3.19** | 11px | `.sc-status-tag`（modified） | `rgb(177,123,44)` / `rgb(237,240,240)` |
| **3.3** | 13px | 外观设置主题预览 `syn-str` | `rgb(22,163,74)` / `#fff` |
| **3.56** | 13px | 外观设置主题预览 `syn-prop` | `rgb(234,88,12)` / `#fff` |
| **3.9** | 12.5px | 代码块 `hljs-keyword` | `rgb(99,102,241)` / `rgb(237,240,240)` |
| **4.01** | 11px | `.session-pin`（`⌃`） | `rgb(11,130,120)` / `rgb(237,237,237)` |

按页面统计：源码管理 18 条失败（最低 1.87）、外观设置 13 条（最低 3.3）、主工作区 9 条（最低 2.88）、暗色主题仅 1 条（最低 4.16）——**说明失败集中在"给浅色主题手写的语法色与状态色"，暗色反而是碰巧合格的**。

另有两条来自 token 值的计算（可直接复算）：`--soft` = `#8fa3a6`，在白色面为 **2.64:1**、在 `--bg` 上 2.47:1、暗色 3.63:1，却被引用 93 次、多为 9–12px 元数据与 placeholder（`[styles.css:2379-2384](../src/renderer/styles.css#L2379-L2384)` 的 `.panel-empty-text` 就是 `--soft` + 12px，即 6 个面板共用的空态文案）；输入框焦点是 `outline:0` + 22% alpha 光晕，实测 ≈1.2:1，几乎不可见（[styles.css:13039-13043](../src/renderer/styles.css#L13039-L13043)）。

### 5.3 命中区 < 24×24px（主工作区 13 处）

| 元素 | 尺寸 |
| --- | --- |
| 会话重命名 / 删除按钮 | 23×23、24×23（3 组） |
| 已归档折叠按钮 | 64×21 |
| 审批折叠 `summary`「待审批 · shell · …」 | 1080×20 |
| 折叠 `summary`「完整操作与参数」 | 1080×20 |
| 折叠 `summary`「当前运行持久策略原始详情」 | 145×16 |
| 折叠 `summary`「隔离能力与能力探测详情」 | 134×16 |
| 策略下拉 `select.policy-meta-select` | 148×22 |

### 5.4 可访问名与表单标签

- 图标按钮：横切审计口径为「42 个纯图标按钮中 30 个只有 `title`、没有 `aria-label`」；我复核 `App.tsx` 的纯图标按钮普遍带 `aria-label`，缺口集中在面板组件（如 `ModelManagement` 的 `title="Tag"`）。实测主工作区有 1 个交互元素完全无名。
- 表单：Dock「拉取请求」面板实测 4 个无标签输入（含 1 个 checkbox）、浏览器视图 3 个无标签输入。
- 12 处 div/span 点击不可键盘操作，其中 10 处在源码管理面板（[SourceControlView.tsx:592,865,883,909,957,975,1015,1082,1095,1099](../src/renderer/SourceControlView.tsx#L592)）。
- 9 个对话框里 8 个有焦点陷阱，新建分组对话框没有（[App.tsx:3885](../src/renderer/App.tsx#L3885)）。
- 实测一个被裁切成 1px 高的标题：空会话页 `h3 "下次请求设置"`（`scrollHeight 20 / clientHeight 1`），说明该处有隐藏/裁切样式串了。

### 5.5 布局几何（1440×900 / 1024×768）

| 区域 | 1440 | 1024 |
| --- | --- | --- |
| 侧栏 | 300 | **260（CSS `!important` 钉死，拖拽条变死控件）** |
| 主区 | 1140 | 764 |
| 对话列 | 1092 | 716 |
| 作曲家 | 760×126 | 688×126 |
| 执行策略条 | 1092×**170** | 716×**170** |
| 对话流可视区 | 1092×**280** | 716×**≈194** |
| Dock 图标栏（收起态） | 48 宽 / 9 个图标 | 48 宽 |

响应式方面：15 个 `max-width` 查询里 11 个（≤940px）在主窗（minWidth=1024，[main.ts:189-196](../src/desktop/main.ts#L189-L196)）**永远不可达**；真正会挤压的 1024–1180 区间没有任何专门规则。

---

## 六、根因（不是"没时间"，是五个缺口）

1. **设计系统只做了一半**：token 和 primitive 都写了，但没有 lint/CI 约束、没有迁移计划，于是老代码继续用一次性实现，新代码偶尔用 token，最终 88% 硬编码、primitives 0 引用。
2. **没有一个"状态与反馈"规范**：loading/empty/error/disabled/危险确认/错误提示各自实现，导致同类操作出现 3–7 种反馈。
3. **国际化后补**：先写中文，后面用三元表达式补英文，于是出现 4 套机制与一个整体未本地化的 Appearance 模块。
4. **巨型单文件与补丁层**：`App.tsx` 8,119 行 / 294KB、`styles.css` 13,286 行，改功能靠"文件末尾追加"，产生 182 组重复选择器与 117 个死 class；设计漂移是结构问题，不是态度问题。
5. **验收只覆盖"能不能用"，不覆盖"看起来对不对"**：现有 Playwright 测试校验了对比度（仅 JS 派生的 muted/soft）与几何可达性，但没有校验 `styles.css` 里的静态 token、没有校验字号白名单/命中区/aria 覆盖，所以上面这些问题全部能通过现有门禁。

---

## 七、建议的修复路线

### 第一批（P0，建议本周内）：9 项

1. `gitDiscard` 语义拆分：区分「还原修改」与「删除未跟踪文件」，文案与二次确认按实际后果写；DiffViewer 的放弃按钮补确认。
2. Provider 连接对话框接入 i18n，移除写死的 `ravenhash` / `ai.ravenhash.org` / `gpt-6-sol…` 默认值。
3. 删除或接通 Provider 的 WebSocket 开关（推荐删除，等后端字段落地再加）。
4. 模型管理卡片工具栏：删除「控制台」「Tag」或接线；把「导出/复制」改成真实动作；四个图标区分语义；勾选框接批量动作或移除。
5. 移除硬编码"更新时间"假日期，无数据时显示「未知」。
6. 记忆面板：给记忆条目加编辑入口，或删除「保存当前内容」。
7. 定时任务编辑不得隐式改 `enabled`；把"启用/停用"做成显式控件。
8. Theme Studio 整体本地化（该模块 211 行含中文，仅 1 处语言分支）。
9. 子代理 `verified` 透传（并修正 [multi-agent-batch-view.test.ts](../tests/multi-agent-batch-view.test.ts) 里固化错误行为的断言）。

### 第二批（P1，两周量级）：体系收口

- **token 收口**：把分散的 `:root`（实测 6 处）合并为一处；定 6 档字号阶梯并把 11px 收进 token；`--success`/`--info` 纳入运行时注入；浏览器面板 `#fff` 换 token；删除 117 个死 class（≈939 行）。
- **组件收口**：把 `EmptyState`/`StatusBadge`/`PanelHeader`/`ListRow`/`IconButton` 真正接进各面板（可从 6 种空态收敛出 1 种）；补 `.primary-btn`/`.secondary-btn` 或改用 primitive。
- **图标收口**：字符画全部换 `AppIcon`（至少 `⌕ ✓ ◇ ¶ Σ ⟲ ⇄ ⌃ M↓`），删除手写 svg 里的重复项，统一 stroke 1.75 / viewBox 24 / 尺寸 14|16|18。
- **i18n 收口**：把 769 处内联三元收敛进 copy 字典（可按文件分批）；`TickScrollbar` 接收 `language`；Dock 各面板统一传 `copy`。
- **状态与反馈规范**：一份 `ui-states.md`：loading（骨架/spinner 二选一）、empty（文案+主操作）、error（就地+重试+原文折叠）、危险操作（ConfirmDialog 必答 + 后果动词）、成功提示（toast ≤3s，错误不自动消失）。
- **布局**：执行策略条折叠；审批条紧凑化；协作审阅面板移出滚动区（复用审批中心的固定位）；侧栏 `!important` 钉子改回 grid 约束；补齐 1024–1180 断点。
- **可读性**：`--soft` 与 `hljs-*` 换达标色；输入框焦点环 ≥3:1；命中区 ≥28×28（移动端 ≥44）。
- **语义诚实**：`[Diff unavailable]` 不再渲染成 `1 file +0 −0`；统计页未知值显示「—」；探测失败 ≠ 不支持。

### 第三批（P2，随功能迭代清理）

- 设置中心加搜索、合并外观 tab、消除宽度跳变与三层标题；取色器键盘化、hex 校验、字体检测。
- 消息 >64KB 的降级渲染、`MessageContentReader` 杂散数字、待确认面板枚举泄露。
- 源码管理 diff 行号/并排视图色盲友好、失败反馈、hover-only 操作、历史分页。
- 调度/Git 工作树/图表键盘可达性；减少 300ms 轮询与 MutationObserver 全量观察。

### 验收建议（可自动化，防止回潮）

1. **字号白名单测试**：渲染各主界面，断言 `font-size` 集合 ⊆ token 集合。
2. **对比度门禁扩展**：把 `styles.css` 静态 token 与代码块/状态标签的实测色纳入 CI（现有 [appearance-contrast.test.ts](../tests/appearance-contrast.test.ts) 只覆盖 JS 派生的 muted/soft）。
3. **命中区与可访问名测试**：可见交互元素 ≥28×28；纯图标按钮必须有 `aria-label`；表单控件必须有 label/aria-label。
4. **布局预算测试**：1440×900 与 1024×768 下对话视口 ≥55% 窗口高度；无水平溢出；阻塞式面板必须在初始视口内。
5. **死代码测试**：`styles.css` 里未引用的 class 由脚本报告（本次已给出 117 个的清单方法）。

---

## 八、附录

### 8.1 分模块详细报告（共 115 条发现，每条含 `文件:行` / 现象 / 对照 / 建议 / 可信度）

| 报告 | 范围 | 条数 |
| --- | --- | --- |
| [css-system.md](../output/ui-audit/css-system.md) | CSS 设计系统、主题、响应式、死样式 | 20（P1×6 / P2×10 / P3×4） |
| [shell-conversation.md](../output/ui-audit/shell-conversation.md) | 主壳层、对话流、作曲家、Dock | 20（P0×2 / P1×9 / P2×9） |
| [code-panels.md](../output/ui-audit/code-panels.md) | 源码管理、文件、终端、浏览器、PR | 18（P0×2 / P1×11 / P2×5） |
| [ai-panels.md](../output/ui-audit/ai-panels.md) | Goal、记忆、Vault、看板、协作、调度 | 18（P0×2 / P1×10 / P2×6） |
| [settings.md](../output/ui-audit/settings.md) | 设置中心、审批中心、对话框族 | 20（P0×2 / P1×7 / P2×10 / P3×1） |
| [consistency-a11y.md](../output/ui-audit/consistency-a11y.md) | i18n、图标、交互模式、可访问性横切 | 19（P0×1 / P1×9 / P2×8 / P3×1） |

### 8.2 截图（25 张主截图，真实 renderer 源码 + 仿真 Host；1440×900 / 1024×768 / 150% 缩放、明暗 × 中英）

主界面：[workspace-light](../output/ui-audit/shots/workspace-light.png) · [workspace-dark](../output/ui-audit/shots/workspace-dark.png) · [workspace-en-dark](../output/ui-audit/shots/workspace-en-dark.png) · [workspace-1024](../output/ui-audit/shots/workspace-1024.png) · [workspace-zoom150](../output/ui-audit/shots/workspace-zoom150.png) · [empty-session](../output/ui-audit/shots/empty-session.png)
其它界面：[changes](../output/ui-audit/shots/changes.png) · [settings](../output/ui-audit/shots/settings.png) · [automations](../output/ui-audit/shots/automations.png) · [memory-view](../output/ui-audit/shots/memory-view.png) · [browser-view](../output/ui-audit/shots/browser-view.png) · [goals-view](../output/ui-audit/shots/goals-view.png) · [command-palette](../output/ui-audit/shots/command-palette.png) · [model-picker](../output/ui-audit/shots/model-picker.png)
Dock 九面板：[聊天](../output/ui-audit/shots/dock-聊天.png) · [终端](../output/ui-audit/shots/dock-终端.png) · [文件](../output/ui-audit/shots/dock-文件.png) · [浏览器](../output/ui-audit/shots/dock-浏览器.png) · [变更](../output/ui-audit/shots/dock-变更.png) · [拉取请求](../output/ui-audit/shots/dock-拉取请求.png) · [运行详情](../output/ui-audit/shots/dock-运行详情.png) · [子代理](../output/ui-audit/shots/dock-子代理.png) · [附件](../output/ui-audit/shots/dock-附件.png)
阻塞面板实测：[collab-1440](../output/ui-audit/shots/collab-1440.png) · [collab-1024](../output/ui-audit/shots/collab-1024.png)

审计过程中另有一组由分模块审计员生成的补充截图（760 / 1024 / 1440 宽、明暗、设置/记忆/自动化）：[760-light](../output/ui-audit/760-light.png) · [1024-light](../output/ui-audit/1024-light.png) · [1440-light](../output/ui-audit/1440-light.png) · [1440-dark](../output/ui-audit/1440-dark.png) · [light-设置](../output/ui-audit/light-设置.png) · [dark-设置](../output/ui-audit/dark-设置.png) · [light-记忆](../output/ui-audit/light-记忆.png) · [dark-记忆](../output/ui-audit/dark-记忆.png) · [light-自动化](../output/ui-audit/light-自动化.png) · [dark-自动化](../output/ui-audit/dark-自动化.png)

### 8.3 测量数据

- 每页 JSON（含几何、字号分布、对比度、命中区、可访问名）：[output/ui-audit/reports/](../output/ui-audit/reports/)
- 汇总：[summary.json](../output/ui-audit/reports/summary.json)
- 审计员补充测量（对比度扫描）：[report.json](../output/ui-audit/report.json)、[report2.json](../output/ui-audit/report2.json)

### 8.4 复现方式

```powershell
# 截图 + 渲染测量（脚本自带 vite dev server，21 个状态，输出到 output/ui-audit/shots 与 reports）
npx tsx output/ui-audit/audit.ts

# 阻塞面板（协作审阅）位置实测，输出到 output/ui-audit/shots/collab-*.png
npx tsx output/ui-audit/collab.ts

# 手动浏览界面（可选）：起 renderer dev server 后打开 http://127.0.0.1:5180
node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5180
```

### 8.5 局限声明（必须一起读）

1. 本次审计基于 **renderer 源码 + 仿真 Host** 渲染，不是打包后的 Electron 安装版；主进程/预加载/IPC 的真实时序、真实 DPI、真实 GPU 合成未覆盖。
2. 审计所用的模型**不具备图像输入能力**，没有"用眼睛看"截图；视觉结论来自 **DOM 渲染测量 + 计算样式 + CSS 源码**，截图是提供给人工复核的证据。少数"观感量级"判断（例如某个面板的视觉噪声程度）在分报告中标了"需人工确认"。
3. 时间是 2026-10-31 的快照；工作区有并行开发的未提交改动，结论按快照时刻的源码成立。
4. 分报告里 115 条发现不全是独立问题（横切项在多个模块重复出现），本报告已做去重合并；分报告保留原始证据粒度。分报告的对比度扫描（[report.json](../output/ui-audit/report.json)、[report2.json](../output/ui-audit/report2.json)）跑在一个**已载入自定义外观**的浏览器会话里（其测得的 `--soft` 解析为 `#b3b3b3`，默认 token 是 `#8fa3a6`），因此绝对值与本报告第五节的默认主题测量不同；**"默认安装下用户看到什么"以第五节为准**，两组数据共同指向的结论（`--soft` 系小字不达 AA）一致。
