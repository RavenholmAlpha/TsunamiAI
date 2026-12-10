# TSUNAMI 成熟度改进行为合同

日期：2026-10-26。版本：1。状态：实现与独立验收基准，不是产品通过证明。

## 范围与证据

保留工作区全部既有修改；本任务只新增本目录需求文档。不得使用真实用户凭据、付费模型、真实推送、安装发布或改变系统功能。本文中的“必须”是目标合同，不代表当前已经实现。F07 没有操作系统边界的实测证据就仍是未完成，即使禁用入口与风险告知均已实现。

已重新读取 [成熟度审查](../../output/maturity-audit-2026-10-26/REPORT.zh-CN.md)、[package.json](../../package.json)、[产品验证说明](../PRODUCT_VERIFICATION.md)、[验证脚本](../../scripts/verify-product.mjs) 和以下源码。原报告针对 TSUNAMI，不是 DSH GUI。历史测试计数不作为本轮结果。

| 复核项 | 当前源码事实与纠正 | 仍需交付 |
| --- | --- | --- |
| F01/F02 | [Host](../../src/runtime/host.ts#L829) 已有 hostStatus.pendingApprovals；[审批创建](../../src/runtime/host.ts#L3532) 已保存项目/会话/运行，事件带子代理身份。不是后台完全没有审批数据。 | [快照](../../src/runtime/store.ts#L2305) 与 [AppSnapshot](../../src/shared/contracts.ts#L412) 缺权威审批集合/水位；[页面刷新](../../src/renderer/App.tsx#L1277) 没有重建队列。 |
| F03 | [计划启动](../../src/runtime/host.ts#L3445) 与 [批量入口](../../src/renderer/GoalPanel.tsx#L455) 仍固定 auto；[ScheduleSummary](../../src/shared/contracts.ts#L323) 未保存配置。 | 统一有效执行配置与继承。 |
| F04/F05/F10 | [GoalController](../../src/runtime/goal-controller.ts#L145) 仍仅要求非空证据；[Host](../../src/runtime/host.ts#L1608) 把最终文字记为证据并于终态记账；已有重启恢复、去重和预算检查，不能说完全无预算。start/resume 仍拒绝 blocked。 | 质量门禁、实时限额、显式解除阻塞。 |
| F06 | [Store](../../src/runtime/store.ts#L872) 已支持会话过滤但不分页，全局路径限 500 条；getRun(id) 已能越过最近 100 条窗口。 | 产品可调用的会话分页、完整活跃集合及页面补载，不是简单新增 Store 过滤。 |
| F07 | [Engine 启动](../../src/runtime/engine-adapter.ts#L657) 为本机 spawn + cwd/env；未见 OS 受限令牌/容器启动边界。 | 真实隔离后端及验证；机器调查见 [验证矩阵](VERIFICATION.zh-CN.md)。 |
| F08/F09 | [审批提交](../../src/renderer/App.tsx#L2415) 无局部忙碌/错误处理；[状态条](../../src/renderer/App.tsx#L4857) 任意审批触发 waiting 并隐藏停止。 | 结果对账、来源独立状态和停止。 |
| F11 | [扩展 UI](../../src/runtime/engine-adapter.ts#L1179) 只处理 confirm/notify，其他请求 return。 | 持久化问答、版本化计划与质量门禁。 |
| F12 | [HostClient](../../src/desktop/host-client.ts#L228) 已有帧限制、并发预算、连接/握手超时，但普通 pending 无逐请求期限。 | 期限、取消、变更操作的结果未知与对账。 |
| U01–U05 | [Composer](../../src/renderer/App.tsx#L5511) 权限/模型仍在高级区；[RightDock](../../src/renderer/RightDock.tsx#L69) 有多个工具入口；[GoalPanel](../../src/renderer/GoalPanel.tsx#L524) 直接显示状态码；[基础组件](../../src/renderer/ui/primitives.tsx) 已存在。 | 不以文件行数或未量测的对比度断言失败；以用户路径、可读性与状态一致性验收。 |

## 层间交付

R = runtime（含 Store、Host、Engine、调度/子代理）；S = shared；D = desktop（HostClient、main、preload）；V = renderer。

S 先交付版本化类型与错误码，R 提供权威查询/命令/持久化事件，D 同步方法 allowlist、IPC 暴露、超时/取消与类型，V 只消费权威状态，不凭当前选中项目猜身份或凭 Promise 拒绝猜后端失败。接口名可依现有模式调整，语义与字段不得静默缩水；偏离须更新合同并复审。旧 Host 不支持新能力时显示 unsupported，不能把缺字段解释为空列表、已验证或已隔离。

| 合同 | R/S 最小交付 | D/V 最小交付 |
| --- | --- | --- |
| 恢复 | snapshotV2：schemaVersion、hostEpoch、snapshotSequence、pendingApprovals、activeRuns；订阅 afterSequence 与 replayGap | 先注册监听再取一致性快照，缓冲事件、安装 S 水位集合后仅应用 >S 事件；epoch 改变清旧游标，gap 强制重取 |
| 审批 | Approval：id、revision、projectId、sessionId、runId、agentId/parentSessionId、cwd、tool、规范化参数/摘要、risk、scope、status；getApproval、resolveApproval(id,expectedRevision,decision,operationId) | 来源卡、跳转、授权范围、pending/submitting/unknown/error；批准与停止始终携带显示对象的 ID |
| 执行配置 | EffectiveExecutionConfig：revision、projectRoot、providerId/model、providerConfigRevision、permissionMode、executionMode、limits、parentConfigRevision、来源 | 主会话/计划/批量/子代理显示最终生效值；禁止 renderer 独自计算权限 |
| 历史 | listSessionMessages(projectId,sessionId,beforeCursor,limit) -> items,nextCursor,hasMore；getSession；listActiveRuns(scope),getRun | 主聊天和 Dock 共享分页模型；loading/error/empty/partial 分开，切换会话取消旧响应 |
| Goal | criterionId、criteriaRevision、VerificationRecord、ReviewRecord、AcceptanceDecision；预算 ledger 与 allowedActions；恢复命令 | 按标准显示证据、失败/缺失原因、人工接受标签；基于 allowedActions 渲染动作 |
| 人工协作 | InteractionRequest/Answer、PlanVersion/Decision、operation status 查询、能力协商 | 持久化问答/计划审阅、重新连接重建、键盘可操作 |
| 请求 | requestId、operationId、deadline、errorCode、outcome（not_started/pending/succeeded/failed/unknown/cancelled） | request options、取消等待、查询真实结果；连接丢失不会盲重放变更 |
| 隔离 | capability/backend/version/policyHash/probe evidence、effective executionMode；创建受限进程前强制检查 | 显式模式选择与 unavailable 原因；不支持时拒绝 isolated，不能自动降级 |

## F01 审批快照与订阅一致性

负责：R/S/D/V。待审批是数据库权威状态，不依赖有限历史事件重播。快照集合和 S 水位必须来自一致视图，事件单调序号、approvalId+revision 幂等，安装快照不能复活 S 之后已解决的项。重复/乱序/重连不重复执行工具。Host 重启后没有可恢复执行上下文的审批转 expired/interrupted，绝不让陈旧批准触发新运行。

可观察结果：刷新、窗口重开、事件窗口截断、审批创建/解决恰跨快照时，待办准确且可操作。回归：T01，含 epoch/gap 和 resolve 与 snapshot 竞态。

## F02 跨项目身份与作用域

负责：R/S/V。每项审批持久化并展示项目名及唯一身份、会话、代理（主/子及父会话）、cwd、命令/参数、风险和授权范围；删除/重命名项目不能把请求归给当前项目。缺失身份时阻止批准并提供诊断/拒绝，不默认当前会话。跳转来源不改变批准对象；记住规则严格绑定来源 session + 规范化操作键，不污染另一项目/子会话。

可观察结果：A 会话可看到明确标记的 B 待办；A 的模型/运行栏不混入 B 状态。回归：T02，两个项目同名会话、多个子代理并发审批与切换中提交。

## F03 权限、模型与预算继承

负责：R/S/V/D。统一入口解析有效配置，子代理/批量/定时任务默认继承父/项目约束；ask 不得被默认参数变成 auto。父限制为上界，扩大权限、网络、路径或额度必须有对应用户确认/策略许可，子任务自报权限不能提权。Provider 配置记录稳定 ID 与 revision，凭据只引用受保护 ref，不复制进计划/事件。

计划任务持久化配置快照及继承来源。执行前校验版本；模型删除或限制变更时暂停/要求确认，不静默选其他模型。无人在场的 ask 请求可以等待/到期拒绝，不能自动批准。已有缺配置的计划标 needs_configuration 并暂停，不把历史 auto 当作用户选择。

可观察结果：所有入口显示同一套最终配置和来源，重启后仍一致。回归：T03，项目 ask + 定时/批量/嵌套子代理、配置修改/删除、预算耗尽。

## F04 执行结束、验证与人工接受

负责：R/S/V。run.succeeded 只表示执行协议成功；assistant.final 只能作为 narrative，不能自动通过验收。每条标准有稳定 criterionId 和 criteriaRevision。VerificationRecord 至少包含 criterionId、result(pass/fail/not_run)、runId、命令/工具、exitCode、开始/结束时间、输出/工件引用及摘要、代码版本或 worktree digest、证据来源。ReviewRecord 包含 reviewer、独立性、verdict、findings 及相同版本绑定。

自动 verified completion 必须所有必需标准 pass、要求的独立审查 pass、无活动运行/待审批、无未解决 blocker；失败命令、未运行、过期版本或自然语言“测试通过”均不满足。证据是可追溯记录，不承诺任意命令能证明所有质量属性；不执行不可信证据中嵌入的命令。标准或代码变更使相关证据 stale。

人工可显式 accept_unverified，必须记录 actor、reason、timestamp、缺失/失败标准，UI 与导出始终显示“人工接受（未验证）”，不得标 verified。保留原有 completed 兼容字段时另设 completionKind，所有消费者以该字段区分，旧数据为 legacy_unverified。子代理质量门禁失败不得自动合并或解锁依赖。

可观察结果：提交“Tests and review have not been run.”不能得到验证完成。回归：T04，空/伪文字证据、失败退出码、审查失败、旧版本证据、强制接受审计。

## F05 实时预算与归因

负责：R/S/D/V。Goal budget 明确 steps、tokens、active wall-clock timeMs、concurrency；金额 cap 可选但必须明确币种/价目版本/估算与实结区别，无法可靠计费不能承诺硬金额上限。时间按 active 段经过时长计，不重复相加并发子代理时长；paused/等待人工不计 active 时间但另有交互到期时间。重启不得重置已耗额度。

每次主/子代理、重试、摘要调用在发送前原子预留 token 上界和并发槽，传入剩余 max output 与绝对 deadline，实时 usage 记入 ledger。键含 goalId/runId/agentId/callId/attemptId/kind(main,subagent,retry,summary)，累计/增量语义明确，以 callId+revision 去重，失败重试已消费量不退还，释放未使用预留；子代理费用不能既在父总量又再累加。usage 不可见时使用保守预留；不能估计上界的 provider 拒绝“硬限额”模式，不能事后账单伪装硬约束。

remaining = cap - committed - reserved。到达 cap/deadline 时停止整个 Goal 进程树、摘要与派生，进入 budget_exceeded，不因持续输出延长。测试门槛：deadline 到终止确认 <=2s（在测试机器测量）；token 不允许新调用突破可用额度，已在途调用的最坏预留上界必须可见，若 provider 违反上界须报告 overshoot 而非宣称零超额。UI 每次 usage 更新显示消耗/剩余/预留及估算标志。

可观察结果：持续输出任务亦停止，重启/重复终态不重复记账。回归：T05，假时钟 + 持续流、并发争抢、嵌套代理/摘要/失败重试、缺 usage、恢复 ledger。

## F06 会话分页与活跃运行

负责：R/S/D/V。会话必须验证属于 project；分页 limit 默认 50、上限 200，游标不透明且绑定 session，以稳定创建序号或(createdAt,id)排序，重复/同时间戳不漏不重。首屏取本会话最近页并按时间正序显示，向前加载保持滚动锚点。新消息与历史按 messageId 合并；活动流更新不得让已读历史消失。

activeRuns 独立于最近终态窗口，包含所有 queued/running/waiting（或分组分页直到完整）；响应明确完整性/水位。UI 不用最近100条判断“无运行”。消息 loading/error/unloaded 不能显示从无消息，Dock 不能另取全局 slice 当完整会话。

可观察结果：其他项目 >500 消息、>100 运行后旧会话仍可见且可停止活跃运行。回归：T06，同时间戳、翻页中插入/删除、错误 cursor、跨项目 cursor、快速切换会话。

## F07 真实受限执行

负责：R/S/D（OS 后端），V（选择与状态）。可信本机 trusted_local 与受限 isolated 是独立于 ask/auto/full 的执行维度；审批决定应用策略，不创造 OS 隔离。完整威胁模型、机器探测和通过门槛见 [验证矩阵](VERIFICATION.zh-CN.md)。

isolated 必须由经验证后端强制文件/网络/进程边界，覆盖 shell、解释器、子进程及工具代理；无法证明或探测失败时在进程启动前拒绝，返回 ISOLATION_UNAVAILABLE 并保留未完成记录。用户另行显式选择 trusted_local 才可继续；不静默降级，不把 warning、cwd、环境过滤、正则或插件 VM 当成该项完成。

可观察结果：能力报告有 backend/policy/probe 版本和时间；缺能力时不产生目标进程。回归：T07，真实 OS 拒绝与后代继承、不可用 fail-closed、重启/后端崩溃不降级。

## F08 审批提交反馈与对账

负责：R/S/D/V。审批状态 pending -> submitting（页面）-> approved/denied/expired（权威）；网络超时/丢确认则 outcome_unknown，不立即删除或自动重新批准。operationId 幂等，expectedRevision 防止过期决定，重复批准返回原决定，不重放副作用。冲突给出权威结果。未发送失败可安全重试；已发送未知必须先 getApproval/getOperation 对账。

可观察结果：双击只提交一次；就地错误和可访问状态播报，未知时提供“查询状态”，不会仅关闭卡片。回归：T08，发送前失败、提交后丢响应、并发批准/拒绝、过期、断连重载。

## F09 等待期间停止

负责：R/S/V/D。当前运行停止在 queued/running/waiting/retrying 均存在，按 runId；全局他会话待办不改变当前运行阶段。审批“拒绝本次”只影响此工具，“终止来源任务”终止明确来源运行及后代；所有取消同时撤销该运行 pending 审批，晚到批准不可执行。断连时显示停止未确认，重连对账，不虚报已停止。

可观察结果：等待审批也可停止，当前 A 与来源 B 的动作不互换。回归：T09，三类等待（当前审批/外会话审批/人工问答）、取消与批准竞态、进程树残留。

## F10 Goal 状态转换

负责：R/S/V。权威返回 allowedActions、revision、blockers（id/reason/resolution）；UI 使用同一规则，错误就地显示。

| 来源 | 动作 | 目标与条件 |
| --- | --- | --- |
| draft | start | active；配置合法且预算可预留 |
| active | pause / wait / block | paused / awaiting_approval / blocked；暂停派生并停止或挂起现有执行，记录实际处置 |
| awaiting_approval | answer/resolve | active；仅相关交互全部解决且仍有预算；不能恢复已取消运行 |
| paused | resume | active；重验配置/预算；重复 resume active 幂等 |
| blocked | resolveBlockers | paused；必须提交具体解决记录并无 unresolved blocker，不直接 start |
| budget_exceeded | reviseBudget | paused；仅显式用户增加限额并留审计，旧消耗保留 |
| failed | retry | 新关联尝试或 paused（显式确认）；原失败证据不可覆盖 |
| active/awaiting_approval | complete | completed；符合 F04 的 verified 或显式人工接受分支，不能绕过活动运行 |
| 非终态 | cancel | cancelled；终止后代、撤销交互，重复 cancel 幂等 |
| completed/cancelled | start/resume/block | 拒绝；另建目标而不悄悄重开 |

blocked 不重置 continuation/noProgress/usage；解决后 resume 再检查预算。回归 T10 必须穷举状态×动作，非法动作不改数据且有可读错误，UI 不提供后台拒绝的 start。

## F11 结构化澄清、计划与质量门禁

负责：R/S/D/V。InteractionRequest 有 id/revision/project/session/run/agent、kind(confirm,select,multiselect,input)、prompt、稳定 optionId、required/校验、createdAt/expiresAt、状态；回答有 answerId/expectedRevision/actor、选项或文本。问答必须先持久化再通知，重启重建，同一问题只能有效回答一次。可选题允许明确跳过；必答取消向 Engine 回传 cancelled 并暂停/阻塞，不假装同意；未知方法立即 unsupported 回应而非静默挂起。文本/选择按 schema 校验且保护敏感答案不进普通日志。

PlanVersion 有 planId/version/contentDigest、任务范围、步骤/依赖、验收与验证命令、执行配置revision、状态 draft/submitted/approved/rejected/superseded。批准绑定精确版本/digest/actor/time；编辑或权限/范围改变生成新版本使旧批准失效，执行端核验再启动。plan 模式不是批准记录，按钮切换不允许绕过批准。子任务合同包含 objective/inScope/acceptance/verify，review verdict needs_revision/reject 阻断下游及自动合并；只有独立审查 pass 才能满足独立门禁。

可观察结果：重载可回答未决问题；旧计划批准不能授权新内容。回归：T11，选择/输入/取消/到期/未知方法、双窗口竞答、修改后批准、依赖门禁与重启。

## F12 普通请求期限、取消与未知结果

负责：D/S/R/V。连接与握手各沿用10s。普通查询默认15s、变更确认默认30s；长操作返回持久 operationId + 进度，不靠无限 pending，允许显式有上限的方法覆盖（必须文档化并测试）。每个 pending 有定时清理，超时/取消/关闭均释放并发槽，晚到响应不会影响新请求。

取消等待不等于取消服务端操作。查询可标 cancelled；变更发出后超时/断连为 unknown，保留 operationId，提供 getOperation；仅收到后端 cancelled/not_started 才能断言无副作用。取消执行须显式 cancelOperation 并返回 acknowledged/too_late/unsupported，不能取消底层操作时仍可退出等待与对账。变更重试使用同一 operationId，Host 持久幂等结果并校验参数摘要；不支持幂等的外部操作不自动重试。安全停止/健康检查保留独立槽，某方法挂起不阻塞全页。

可观察结果：活连接下永不返回的方法仍按期释放 UI busy，其它页面可用。回归：T12，超时、取消、迟到、未知最终成功、槽耗尽、重连和 Host 重启。

## U01–U05 UI 合同

| 项 | 负责层与行为要求 | 可观察结果 | 回归 |
| --- | --- | --- | --- |
| U01 | V；沿用现有视觉语言，上下文策略默认且渐进披露；项目/cwd、模型、有效权限/执行模式、发送/停止为稳定任务栏；空态只提示真实缺项 | 已配置项目/模型不再提示重复设置；不先要求理解 native/smooth | T13：初始/已配/缺模型/无项目/窄窗与键盘 |
| U02 | V；左侧项目/会话，稳定任务区显示当前任务/待我处理/变更/验证/交付，上下文工具区放文件/终端/浏览器；可保留快捷入口但一个功能只一个主目的地 | 用户沿任务到交付不丢会话上下文；全局待办标明全局，导航不会开出互相不同步的副本 | T14：全路径、多项目来回与工具区收放 |
| U03 | R/S 提供阶段/来源/时间/额度/连接与验证状态，V 显示 queued、generating、tool、waiting_human、retrying、disconnected、recovery_required、终态；各状态有可执行动作 | 无 queued=running、B审批=A等待；重要安全/恢复提示不只藏 title 或颜色中 | T15：全阶段截图+断连恢复+动作行为 |
| U04 | V；中英状态/动作/错误与 accessible name 全覆盖，不裁方法名；重要文字至少12 CSS px，常规正文/输入14px，普通文字4.5:1、大字3:1、控件/焦点3:1 | 125%/150% DPI、长中文项目名/英文错误不遮挡；焦点可见、图标有名称；自动测量不能由截图代替 | T16：双语、亮暗主题、DPI、键盘/读屏语义与实测对比度 |
| U05 | V；按审批中心、任务状态、Composer、会话壳提取有行为边界组件，统一 Button/IconButton/状态/错误/风险，不作无目标重写 | 同种 busy/error/unknown/disabled/focus 行为一致；重构前后状态测试不退化 | T17：共享组件状态与集成回归，diff 无非目标样式重写 |

UI 测试的视口、键盘、DPI 和质量/发布边界详见 [验证矩阵](VERIFICATION.zh-CN.md)。

## 存量数据与兼容策略

1. Store 迁移必须可重复、事务化、保留原记录；新 schemaVersion/能力协商允许旧记录只读展示，不偷偷丢历史。迁移前后行数/关键身份、关联与完整性检查，损坏数据报错并保留恢复线索，不用默认值伪造同意。
2. 旧审批保留可确定的项目/会话/运行，无法恢复的 agent/cwd/作用域标 unknown；运行不存活即 expire，禁止复活。旧事件没有新字段时由权威查询补齐，不能合成批准。
3. 旧计划任务暂停并要求配置确认；旧 Goal completed 保留历史但标签 legacy_unverified，文字 evidence 不自动升级成结构化 pass。旧预算账目不清零，归因未知单列 legacy_unknown；无法重建安全额度则暂停。
4. 旧会话消息不迁移截断，新增索引/游标不改变消息内容。旧计划无批准版本视为 unapproved；未知交互不自动回答。旧 Host 缺关键能力时禁相关动作、显示升级/不支持，不能假成功。
5. 新增 enum 字段在读端有 unknown 可读降级；对权限/隔离/批准这类安全决策必须拒绝未知。禁止回滚旧二进制继续写入它不认识的新 schema，除非有专门兼容证明。
