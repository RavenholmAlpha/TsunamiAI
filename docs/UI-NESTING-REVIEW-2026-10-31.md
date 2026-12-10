# TSUNAMI 界面「嵌套逻辑」评审

> **实施状态（2026-10-31 晚）**：第一/二批中的可定点项已实施（非法嵌套、协作面板可见性、策略条去重与限高、弹窗层级、焦点环等），见 [改进实施记录](UI-IMPROVEMENTS-2026-10-31.md)；ttention-layer / OverlayHost / 导航收口等结构重构尚未进行。


日期：2026-10-31　配合报告：[前端界面设计审计](UI-DESIGN-AUDIT-2026-10-31.md)

评审对象：`src/renderer/` 主壳层与全部面板的容器结构。方法 = 真实渲染拓扑测量（[nesting.ts](../output/ui-audit/nesting.ts)、[nesting2.ts](../output/ui-audit/nesting2.ts)，输出 [nesting/](../output/ui-audit/nesting/)）+ 源码结构阅读（[nesting-code.md](../output/ui-audit/nesting-code.md)，15 条）+ 导航可达性分析（[nesting-ia.md](../output/ui-audit/nesting-ia.md)，14 条）。

---

## 摘要（先看这一页）

**诊断：不是"嵌套太深"，而是"层与层之间没有契约"。**

界面里同时混着五种本该分开的嵌套职责，却被写进同一个父容器：

| 职责 | 本该由谁管 | 现状 |
| --- | --- | --- |
| **高度分配** | 布局容器（flex/grid） | 注意力层（审批/协作/队列）和内容层是 flex 兄弟，一起抢高度 |
| **滚动** | 每个区域恰好一个滚动口 | 同一视口有 2–5 个裁剪/滚动容器嵌套 |
| **层叠** | 统一的浮层宿主 + z 阶梯 | `createPortal` 全库 **0** 次；15 处就地挂载；z-index 20 档、`.modal-backdrop` 只有 20 |
| **寻址** | 一棵导航树 | 4 套互不认识的寻址系统；10 个 View 里 5 个没有一级入口 |
| **状态归属** | 每个区域自己的数据源 | App 是 god component；内联 `request` 让子面板 effect 反复重建 |

结果就是上一轮报告里的那些"局部坏了"：对话视口只剩 31%、阻塞式提问被滚到视口上方 5,113px、弹窗盖不住 Dock、点「详情」得到 49px 宽的窄柱、满屏 5 层卡片框。它们其实是同一个结构病的不同症状。

**最该先动的 4 个嵌套结构：**

1. 主区：把「注意力层」（审批 / 协作提问 / 计划审阅 / 未确认提交 / 消息队列）从 flex 高度流里拿出来，做成覆盖层 + 摘要条。
2. 浮层：建一个 `OverlayHost`（portal 到 body）+ 5 档 z token + 统一的 `OverlayStack`（Escape/Tab/inert 唯一权威），废掉面板内 `.modal-backdrop` 与自建焦点陷阱。
3. 导航：一级 rail 覆盖全部目的地（主题降为设置项），顶栏收成"真位置"（面包屑）+ 徽章（待处理），删掉 4 个假层级项；设置中心三层导航收成两级 + 搜索。
4. 数据：`HostProvider` + 引用恒定的 `request` + 单一 `useSessionTranscript` 管线 + Dock 面板注册表；App 只做组合。

---

## 一、实测基线

### 1.1 主壳 DOM（我的测量，1440×900，运行中 + 待审批）

```
div.window-frame [1440x900]                        overflow:hidden
├─ header.custom-titlebar [1440x36]                 z-index:1000（但无 position → 实际无效）
└─ div.app-shell [1440x864] relative overflow:hidden
   ├─ aside.sidebar [300x864] relative
   │   ├─ div.activity-bar [46x864]                 ← 一级导航，7 个按钮
   │   └─ div.sidebar-pane [254x864] → .project-section
   └─ main.main-area [1140x864] relative            ← flex column：高度分配器
      ├─ header.topbar [1140x52]                    [流内]
      ├─ div.run-status-bar [1140x34]               [流内]
      ├─ section.approval-center [1140x97] scrollY  [流内 + 自身滚动] ★
      └─ div.workspace-body [1140x682]
         ├─ div.conversation-column [1092x682] clip
         │   ├─ section.conversation-header [1092x56]
         │   ├─ section.execution-policy [1092x170] scrollY  [流内 + 自身滚动] ★
         │   ├─ div.conversation-scroll-wrapper [1092x280] relative clip
         │   │   └─ section.conversation-scroll [1092x280] scrollY（内容 5853）
         │   │       └─ div.conversation-content [760x5853]
         │   │           ├─ section.collaboration-panel [760x326]  ★ 阻塞 UI 在滚动流里
         │   │           └─ 消息 …
         │   └─ div.composer [760x126] → .composer-row → .composer-wrap → .composer（4 层包裹）
         └─ aside.right-dock [48x682] clip
```

### 1.2 各视图的"嵌套病"计量（实测）

| 视图 | 最深 DOM | 滚动容器 | 浮层挂载 | 容器/卡片嵌套命中* | 非法交互嵌套 | 折叠套折叠 |
| --- | --- | --- | --- | --- | --- | --- |
| workspace | 16 | 1（thread） | 0 | 4 | 0 | 1 |
| settings | 14 | 1（aux-view） | 0 | 9/10 | 0 | 1 |
| changes | 16 | 1 | 0 | 4 | 0 | 1 |
| memory | 13 | 1 | 0 | 39/40 | 0 | 1 |
| browser（终端+浏览器+PR 三面板同列） | 13 | 1 | 0 | 5/6 | **2** | 1 |
| command palette | 16 | 1 | **1（就地挂载）** | 4 | 0 | 1 |
| 确认框 | — | — | 1（挂在 `main.main-area` 内） | — | 0 | 0 |

\* 命中数含 `.settings-grid` / `.memdash-grid` / `.aux-view` 等**布局容器**，不等于"卡片套卡片"层数；真实卡片嵌套层数见 N5。memory 的 39/40 主要来自 `aux-view > memdash > memdash-grid > memdash-card` 这条链路被判为容器。

### 1.3 关键坐标（1440×900）

| 元素 | 数值 |
| --- | --- |
| 内容区起点 | y = 36(标题栏) + 52(顶栏) + 34(运行条) + 97(审批) = **219**；非 workspace 页同理（58 顶栏 → 225） |
| 对话可视区 | **280px / 900px = 31%** |
| 协作审阅面板 | y = **-5,113**（滚动流 5,853px 的第 1 个孩子） |
| 执行策略条 | 170px，`max-height:22vh/30vh + overflow-y:auto` |
| 策略「详情」浮层 | 实测 **49×1434**（被 `:has()` 改成 `position:static`，再被父级滚动裁剪） |
| 右 Dock 展开 | `.right-dock [380x682] clip` → `.right-dock-content clip` → 面板 `clip` → 树/编辑器各一个 scrollY（**4 层裁剪 + 2 个滚动**） |
| 命令面板 | `.palette-backdrop` **fixed z1000，挂在 main-area 内**（不是 body） |
| 确认框 | `section.ui-dialog > .ui-dialog-backdrop > main.main-area`（**就地嵌套，非 portal**），而 `.modal-backdrop` z-index 只有 **20** |

---

## 二、七个结构性问题与目标结构

### N1 高度分配：注意力层被写成了内容层的兄弟 【最优先】

**现状**：`main-area` 是 `flex-direction: column` 的高度分配器，但 5 个"覆盖在内容上"的状态层（运行条、两个 error-banner、审批中心、就地浮层）都写成它的流内子节点。审批中心还带 `max-height:34vh; overflow:auto`（[styles.css:11598-11604](../src/renderer/styles.css#L11598-L11604)）→ **阻塞 UI 嵌在 97px 的受限高度里再滚动**。`collaboration-panel` 更糟：它是消息流内容的第一个孩子（[App.tsx:4196](../src/renderer/App.tsx#L4196)），父容器是 5,853px 高的滚动内容。

**目标**（[nesting-code.md](../output/ui-audit/nesting-code.md) F1 的同款方案）：

```
main.main-area                     flex column
├─ header.topbar                   [fixed] 视图切换
├─ div.status-slot                 [fixed] 单行 28px：RunStatusBar + 最新 banner（其余进 popover）
├─ div.content-region              flex:1; min-height:0  ← 唯一高度分配容器
│   └─ workspace-view | auxiliary-view
└─ div.attention-layer             [overlay] position:absolute; inset:auto 0 0 0; pointer-events:none
    ├─ AttentionBar               32px：「⚠3 待处理 ▾」pointer-events:auto
    └─ ApprovalCenter / CollaborationPanel / Unconfirmed / Queue  ← 统一 AttentionItem[] 排序
```

**配套**：把四类"待处理"从四个不同容器收进同一个 `AttentionItem[]`（审批在 main 层、协作在滚动层、未确认在 composer 上方、队列在另一处）——这是层级问题，不是样式问题。

### N2 滚动：同一视口里 2–5 个滚动/裁剪容器

**现状**（实测）：

- 对话列：`conversation-column{overflow:hidden}` → `scroll-wrapper{overflow:hidden}` → `conversation-scroll{overflow-y:auto}`（**3 层裁剪，1 个滚动**）；
- 策略条：`max-height:22/30vh + overflow-y:auto`（**chrome 里的第 2 个滚动**），且没有持久策略时又会 `overflow:visible` 变成不滚动——同一容器两种行为；
- 审批中心：`max-height:34vh + overflow:auto`（**chrome 里的第 3 个滚动**）；
- Dock：`.right-dock{overflow:hidden}` → `.right-dock-content{overflow:hidden}` → 面板 → 文件树 + 编辑器**两个并列 scrollY**；
- 原生滚动条被 `display:none`，换成 54px 覆盖层 `TickScrollbar`（z45），再叠 tooltip z55、锚点弹层 z60。

**目标**：每个区域**恰好一个**滚动口；chrome（标题栏/顶栏/状态条/策略摘要）不滚动；列表虚拟化只在长列表内部；`TickScrollbar` 要么回归原生滚动条，要么作为 thread 的唯一 overlay（不进 z 序列）。

### N3 浮层：0 个 portal、15 处就地挂载、20 档 z-index

**现状**：
- `createPortal` 全库 **0** 次；对话框、命令面板、右键菜单、主题预览弹层、验证登记、确认框全部就地渲染（App 内 9 处 + 面板内 6 处），最深挂在 `goal-quality` 内部第 6 层；
- z-index 实测 **28 处声明 / 20 个不同值**（1,2,10,12,20,30,40,45,55,60,90,99,100,105,110,115,120,1000,1200,2000）；
- `.modal-backdrop` 只有 **20**，而 `.custom-titlebar` 是 1000、`.right-dock` 是 90、`TickScrollbar` 45、tooltip 99、`.ui-dialog-backdrop` 1200、`.ctx-menu` 2000 —— **同一应用里手写弹窗与确认框两个相反答案**；命令面板（z1000）可以在弹窗（z20）之上再叠一层；
- 焦点陷阱"每个对话框一份"，同容器内可同时存在两个 `aria-modal`；
- tooltip 直接嵌在触发按钮里（composer `button.context-strip-trigger > div.context-strip-tooltip`，DOM 深度 16 的来源）；策略「详情」浮层嵌在 49px 的 `details` 里、又被滚动容器裁剪。

**目标**：

```
<OverlayHost>  createPortal(document.body)
├─ layer="popover"  z:30   ctx-menu / model-picker / policy-details / color-picker / tooltip
├─ layer="dialog"   z:40   scrim + card（手写弹窗全部迁入；ConfirmDialog / palette 同层）
└─ layer="toast"    z:50
```

**规则**：浮层只允许这 5 档 token（base/sticky/float/popover/dialog/toast/drag）；任何面板内禁止 `.modal-backdrop`；`OverlayStack` 独占 Escape/Tab/inert；截图里"遮罩没盖住标题栏和 Dock"就是这条规则缺失的直接后果。

### N4 导航：4 套互不认识的寻址系统

**现状**（[nesting-ia.md](../output/ui-audit/nesting-ia.md) 实测与源码核对）：

| 寻址系统 | 项数 | 问题 |
| --- | --- | --- |
| 活动栏 | 7 | 用 `space-between` 撕成两簇（按钮 y=86 → y=690，中间空 604px）；第 7 个"主题"是**动作**不是目的地，永不高亮 |
| 顶栏工作流 | 5 | **4 个是假层级**（只关 dock / 展 details / 换侧栏 tab / 开 dock 面板）；高亮由 `rightPanel`/`sidebarTab` 反推——打开 Dock「附件」，顶栏会自己亮「交付」 |
| 右 Dock rail | 9 | 唯一做对的一处（`aria-pressed` + 清晰 active 态），但它把"聊天/终端/浏览器/变更/PR/运行/子代理/附件"与主区页面语义混在一起 |
| 设置「系统管理」 | 8 | 从设置页跳出到一级页面，单向、无历史栈、跳出去回不来 |
| 命令面板 / 斜杠命令 | 7 / 7 | 第三、第四套入口，与上面不共享"目的地清单" |

后果：**10 个 View 里 5 个没有一级入口**（goals / skills / mcp / stats / plugins 只能走「设置→常规→系统管理」或 `/stats`）；同一目的地 2–5 条路且深度不一致（模型 4 入口、权限 5 入口，1–3 层）；「查看某次运行的 diff」**没有任何路径**（三处入口只给文件名）。

**目标**：

```
一级（activity rail，7→6）：工作区 · 变更 · 自动化 · 记忆 · 工具(MCP/技能/插件) · 设置
     主题 → 移入设置；统计 → 设置或工作区角标
二级（topbar，一个上下文头）：面包屑（真位置，≤3 段） + 当前视图动作 + 「待处理」徽章
三级（workspace 内）：右 Dock（rail 保留，但只承载"工作区工具"：终端/文件/浏览器/变更/PR/运行/子代理/附件）
设置内部：pill（≤4）+ 页内锚点；删除"系统管理"卡片层
```

一句话：**工作流导航里只放真目的地，任务级状态（待处理/运行中）改成徽章**。

### N5 视觉容器：层级没有上限

**现状实测/源码**：

| 位置 | 容器层数 | 说明 |
| --- | --- | --- |
| Goal 行 → 验收证据 | **5 层** | renderer 卡片 > goal-quality > details > 行 > 证据项；左缩进实测 ≈152px |
| 记忆页展开 | **6 层** | aux-view > memdash > memdash-grid > memdash-card > memdash-full > 面板 |
| 设置页 | 4 层 | aux-view > settings-grid > settings-card > 卡片内行 |
| 策略条内部 | 5 层 | section ×3 + div ×2 |
| Dock 面板 | 4 层裁剪 | dock clip > content clip > 面板 clip > 面板内滚动 |
| Composer | 4 层包裹 | composer-row > composer-wrap > composer > toolbar（126px 高区域） |
| 主题选择 | 卡片套卡 | `button.theme-card > div.theme-card-preview`（按钮里再放一张卡） |

**目标**：主内容区 ≤2 层（页面 + 一个内容卡）；卡片不再套卡片；`aux-item` / `empty-card` / `settings-card` 三种语义拆成三个样式钩子（现在共用一条 CSS）。

### N6 交互元素嵌套：3 类非法/危险

| 问题 | 位置 | 后果 |
| --- | --- | --- |
| `span[role="button"]` 嵌在 `button[role="tab"]` 里（实测 2 处） | [TerminalPanel.tsx:348-371](../src/renderer/TerminalPanel.tsx#L348-L371) | 关闭标签无键盘路径；点关闭会冒泡成"切换标签" |
| `<label>` 包住一整组按钮 | [dialogs.tsx:147-163](../src/renderer/dialogs.tsx#L147-L163) | 点任意按钮都会被 label 再触发一次隐式控件 |
| `details` 套 `details`（审批「完整操作与参数」在 `.approval-content` 内） | [ApprovalCenter.tsx:177](../src/renderer/ApprovalCenter.tsx#L177) + [ApprovalArguments.tsx:29](../src/renderer/ApprovalArguments.tsx#L29) | 内层折叠被外层折叠吞；风险/参数默认不可见 |

### N7 状态与数据：嵌套的"所有者"错位

**现状**：`App.tsx` 全文 38 处 `useState` / 31 处 `useEffect`；`AuxiliaryView` 一次收 36 个 props；RightDock 还有 3 个从未被传入的死注入点；`request` 以 `(m,p)=>window.tsunami.request(m,p)` 内联传给 4 个面板（[App.tsx:7351-7373](../src/renderer/App.tsx#L7351-L7373)），而这些面板的 effect 依赖 `request` → 流式 delta 每次事件都重发 IPC（记忆视图每次 delta +4 次请求）；消息渲染有**三条管线**（主列 / split-pane / dock chat），行为不一致（dock chat 纯文本无 Markdown）；diff 视图用三元整体卸载对话列（滚动位置、TickScrollbar、composer 一起消失）。

**目标**：

```
<HostProvider value={{ snapshot, request /* 单例 */, subscribe }}>
  useHostRequest() / useSnapshot(selector) / useRuns(selector)
useSessionTranscript(sessionId)          ← 主列 / split / dock chat 共用一条管线
<DockPanels registry={Record<DockPanelId, ComponentType>}>
```

规则：**effect 依赖里不许出现函数**；面板不得自建轮询；一条消息管线。

---

## 三、目标嵌套结构（四棵树）

```
① 主壳
window-frame
├─ titlebar
└─ app-shell
   ├─ sidebar (activity rail + pane)
   └─ main-area
      ├─ topbar            [fixed]
      ├─ status-slot       [fixed, 28]
      ├─ content-region    [flex:1] → view
      └─ attention-layer   [overlay] → bar + panels

② 浮层（portal 到 body）
#overlay-root
├─ popover z30 · dialog z40 · toast z50
└─ OverlayStack（唯一 Escape/Tab/inert 权威）

③ 导航
一级 rail（全部目的地，≤6） → 二级上下文头（面包屑 + 动作 + 待处理徽章） → 右 Dock（工作区工具）
设置：pill（≤4）+ 页内锚点 + 搜索（接入 Ctrl+K）

④ 数据
HostProvider(request 单例) → useSnapshot/useRuns/useSessionTranscript → 视图只做组合
```

---

## 四、嵌套预算（建议直接写进 review checklist）

| 维度 | 预算 | 现状超预算处 |
| --- | --- | --- |
| 主内容区容器层数 | ≤2 | Goal 5、记忆 6、设置 4、策略条 5、Dock 4 |
| 每个区域滚动容器 | =1 | 对话列 3 层裁剪、Dock 2 个滚动、chrome 里 2 个滚动 |
| 浮层挂载点 | =1（OverlayHost） | 15 处就地挂载 |
| z-index 档位 | ≤7 token | 20 个不同值 / 28 处声明 |
| 导航层级 | ≤2（rail + 上下文） | 4 套寻址系统、设置三层 |
| 模态栈深度 | ≤1（confirm 复用同层） | 可同时 2 个 `aria-modal`；Ctrl+K 可叠在弹窗上 |
| 非法交互嵌套 | =0 | 3 类、实测 2 处 |
| 折叠层级 | 默认只展开 1 层，禁止 details 套 details | 审批参数、`turn-activity > tool-step` |
| 卡片嵌套 | ≤1 | 主题卡 > 预览卡 |
| 同一设置可写入口 | =1，其余只读 | 模型 4、权限 5、深度 1–3 |

---

## 五、改造顺序（与上一轮报告路线合并）

### 第一批 · 半天级（单点、无架构风险）

1. **删掉 `.execution-policy:has(.persisted-policy-group) .policy-more-panel{position:static}`**（[styles.css:12124-12129](../src/renderer/styles.css#L12124-L12129)），「详情」改走 portal——直接消掉 49×1434 的窄柱（**可当天验证**）。
2. `span[role=button]` → 真 `<button>`（终端标签关闭）；`<label>` 包按钮组 → `<fieldset>`/`<div role="group">`；审批 `details` 拉平一层。
3. diff / split 不再用三元卸载整段对话列（改列布局或 `hidden` 保留实例），避免滚动位置与 composer 状态丢失。
4. 4 个面板的 `request` 改传模块级单例（[App.tsx:1036](../src/renderer/App.tsx#L1036)），消除流式期间的 IPC 放大。
5. 删掉 RightDock 3 个死注入点、`connectHint` 恒等三元。

### 第二批 · 2–3 天（一次收口浮层）

6. 建 `#overlay-root` + `OverlayHost` + `OverlayStack` + 5 档 z token；15 处浮层全部迁入；`<dialog>`/`modal-backdrop` 双基底合并。
7. `.modal` 的 `max-height` 扣除标题栏与 status-slot；确认框与命令面板同层互斥（Ctrl+K 在弹窗打开时不开新层）。
8. 统一"待处理"的 AttentionItem 模型与 `attention-layer`（审批 + 协作 + 未确认 + 队列）。

### 第三批 · 1–2 周（结构重构，需视觉回归）

9. 主区重排为 `topbar / status-slot / content-region / attention-layer`；策略条收成 32px 摘要；对话视口目标 ≥55%。
10. 导航收口：活动栏覆盖全部目的地、主题降为设置项；工作流导航只留真目的地 + 待处理徽章；设置中心三级 → 两级 + 搜索。
11. `HostProvider` + 稳定 `request` + 单一 `useSessionTranscript` + Dock 面板注册表；`AuxiliaryView` 的 36 props 收敛为"页面描述对象"。
12. 容器层级压到预算内（Goal/记忆/设置/策略条），`aux-item`/`empty-card`/`settings-card` 拆钩子。

### 验收（可自动化）

- **滚动测试**：断言每个区域滚动容器数 = 1；chrome 元素 `scrollHeight === clientHeight`。
- **浮层测试**：断言所有 `[role=dialog]`/`[role=menu]` 的直接父节点是 `#overlay-root`；打开任意弹窗时 `document.body` 下只有 3 个 overlay 子层。
- **z-index 测试**：扫描 `styles.css`，z-index 取值 ⊆ token 白名单。
- **交互嵌套测试**：`button button`、`button [role=button]`、`a button`、`label button` 命中数 = 0（本次已有脚本可直接搬）。
- **层级预算测试**：对指定视图断言"卡片祖先 ≤2"、"details 嵌套 = 0"。
- **数据测试**：mock `request`，断言在流式 delta 期间面板请求次数不随 delta 增长。

---

## 六、附录

### 6.1 证据文件

| 文件 | 内容 |
| --- | --- |
| [nesting-code.md](../output/ui-audit/nesting-code.md) | 代码层嵌套 15 条（F1–F15），每条含"现状树 → 目标结构" |
| [nesting-ia.md](../output/ui-audit/nesting-ia.md) | 信息架构嵌套 14 条（F1–F14）、导航可达树、6 个任务路径深度、嵌套预算 |
| [nesting/](../output/ui-audit/nesting/) | 本报告的实测 JSON（各视图 scroll/浮层/容器/非法嵌套统计、主壳 outline） |
| [nesting.ts](../output/ui-audit/nesting.ts) / [nesting2.ts](../output/ui-audit/nesting2.ts) | 测量脚本（可复跑） |
| [UI-DESIGN-AUDIT-2026-10-31.md](UI-DESIGN-AUDIT-2026-10-31.md) | 上一轮整体审计（布局/视觉/可访问性证据，本报告与之去重） |

### 6.2 复现

```powershell
npx tsx output/ui-audit/nesting.ts    # 10 个视图的嵌套统计 → output/ui-audit/nesting/*.json
npx tsx output/ui-audit/nesting2.ts   # 主壳 outline、对话框挂载链、固定浮层 → nesting/_shell.json
```

### 6.3 局限

1. 主要测量在 1440×900、单会话（运行中 + 待审批 + 计划/提问）；1024×768 与分屏、Dock 展开的组合只做了结构推导。
2. 审计模型无图像输入：所有结论来自 DOM 拓扑/计算样式/源码，"遮罩看起来没盖住"这类需要目测的项已在分报告标注 C（需人工复核）。
3. 交互嵌套的 `label` 双触发、`span[role=button]` 的浏览器实际行为与规范有差异，最终修复前建议各点一次确认。
4. 未覆盖 Electron 主进程窗口层级（多窗口、模态子窗口）与原生菜单，这部分不属于 renderer 的嵌套。
