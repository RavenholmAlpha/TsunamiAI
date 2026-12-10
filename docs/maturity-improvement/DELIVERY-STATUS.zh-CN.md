# TSUNAMI 成熟度改进阶段交付状态

日期：2026-10-27（Asia/Shanghai）。任务 t35，attempt d4333ea2-6c9b-40d4-8e24-d869ca6e73ea。版本：阶段快照 v1。

## 交付结论

**可以交付已有明确证据支持的局部改进，但整体成熟度、当前完整回归、OS 隔离及发布均不通过或尚未验收。** BR-01 只在授权分支工作流范围独立审查通过。最新运行时独立审查 t5 为 needs_revision，RT-01/02/03 三项高优先级阻断未关闭；captain 通知 t33 正在修复、t34 独立审查待完成。本快照不读写并行运行时源码、测试或 dist，不把尚未完成的工作算通过，也不启动新的自动修复循环。

基准为 [行为合同](<../../docs/maturity-improvement/REQUIREMENTS.zh-CN.md>) 与 [验证矩阵](<../../docs/maturity-improvement/VERIFICATION.zh-CN.md>)。本文件是既有证据整理，不是新测试、独立代码复审或发布批准。下文“已验证”仅指引用版本及具体已测路径，不承诺并行修改后的当前树保持相同身份。

## 已交付的具体改进

- 审批从权威快照/水位恢复，保留项目、会话、运行及主/子代理身份；来源与当前会话分开，unknown 保留查询而不盲目重放。正常规模真实桌面重载与重连已有独立证据。
- 主聊天和 Dock 使用有字节预算的会话分页，超页正文以 UTF-8 分段和 SHA 完整校验；595018 字节正文能完整读取、复制。握手不再依赖全量正文，4MiB 传输上限没有提高，metadata 超限仍显式报错。
- 页面域监听 AbortSignal，bridge 传可序列化请求身份；期限、取消等待、槽释放、迟到响应隔离与变更操作 unknown 对账经真实 Electron 链路测试。停止与 Store 关闭之间的 writer join 已在历史独立回归测过，但不能代替崩溃后副作用识别。
- Goal 有可配置预算、持久账本、主/子/重试预留与实时终止；文字总结不能直接验收，人工未验证接受另有标签；blocked 审计解除后回 paused 再 resume。不过权限上界和自动 verified 的执行证据绑定被最新 t5 发现可绕过，不能作为可靠完整质量门禁交付。
- UI 将主安全提示与可展开技术详情分开，当前执行策略与下次设置分层；任务导航、问答/历史真实 pointer 和局部键盘路径已有验证。大草稿使用完整 Monaco 模型，原始发送 payload 不裁切。
- BR-01 将固定 operationId、源身份、完整原文/SHA 和已知目标持久化；未知结果只对账，明确 not_started 才允许用户显式同 ID 重试，草稿恢复失败不创建第二个 fork。详见专项证据链。

## F01–F12 / U01–U05 矩阵

状态口径：“已验证”只关闭明确已测路径；“部分”表示基础路径有证据但合同仍有缺项；“未通过”表示已有阻断或失败；“未测”用于明确缺乏实测的子项。历史完整 suite 绿不覆盖新审查发现。

| 项目 | 阶段状态 | 最近独立证据及已交付范围 | 明确限制 / 未关闭边界 |
| --- | --- | --- | --- |
| F01 审批恢复 | 部分：审批已测，广义崩溃恢复未通过 | [t24](<../../docs/maturity-improvement/verification-round3.md>)、[t26](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)：权威 pending/水位、跨项目 reload、HostClient 重连；[t5](<../../output/runtime-independent-review/t5-ca9598aa/REPORT.md>) 确认审批对象/事务检查存在 | metadata >3MiB 显式 too-large，非无限规模；RT-03 未决工具可能错误归 interrupted，不能由审批恢复通过外推所有崩溃恢复安全 |
| F02 身份/作用域 | 已验证（引用快照范围） | [t24](<../../docs/maturity-improvement/verification-round3.md>)、[t26](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)、[t5](<../../output/runtime-independent-review/t5-ca9598aa/REPORT.md>)：主/子代理身份、项目/session/run/cwd、并发/切换来源、缺失 legacy 身份不授权 | 只限已测路径；不证明所有真实工具及并行 t33 后版本；不以显示身份代替 OS 安全 |
| F03 权限/配置继承 | 未通过 | [t5](<../../output/runtime-independent-review/t5-ca9598aa/REPORT.md>) RT-01：历史 parent yolo 覆盖当前项目 ask；任意无关 parentSessionId 缺所属/合法 lineage 校验 | 历史调度/批量/预算继承回归为正，但不足以证明所有当前权威上界相交；t33 修复 pending、t34 审查 pending；真实模型调度/子代理质量未测 |
| F04 验证/人工接受 | 未通过 | [t5](<../../output/runtime-independent-review/t5-ca9598aa/REPORT.md>) RT-02：旧成功工具事件可重新声明新命令/新 worktree/time 并进入 verified；[t24](<../../docs/maturity-improvement/verification-round3.md>)、[t26](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>) 的文字拒绝和 accepted_unverified 路径为局部正证据 | 必须绑定不可变实际命令、时间、输出及执行时树身份；review.independent 仍是可信调用者声明，不是外部作者身份保证；t33/t34 pending |
| F05 预算/归因 | 部分 | [t24](<../../docs/maturity-improvement/verification-round3.md>)、[t26](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)、[t5](<../../output/runtime-independent-review/t5-ca9598aa/REPORT.md>)：128k/200k 合成 Engine 准入正负对照、共账/预留、5s 连续流停止及收尾 | 金额硬 cap 不支持；Goal Smooth/OAuth 无受控 broker 明确拒绝，不能当支持；保守 context+output 不等于精确实际 token 退款/费用；全派生摘要/真实模型长任务质量未测 |
| F06 会话历史 | 已验证（有界数据及专项分支范围） | [t24](<../../docs/maturity-improvement/verification-round3.md>)：50×100k 完整字节分页/新连接；主/Dock 595018 字节 10 段全文与复制；[t26](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)：分支→完整可见编辑→真实持久队列/取消；[t29](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>)：BR-01恢复 | 有界 metadata，正文哈希 O(message-size)；非无限数据量；大编辑器附件/mention/slash 全面集成未测；队列正对照用合成 active run 防止 provider 执行 |
| F07 真实隔离 | 未通过：A/C failed，B 拒绝已验证 | [t9](<../../docs/maturity-improvement/isolation-handoff.md>)、[t14](<../../output/isolation-policy-assessment/assessment.md>)、[t24](<../../docs/maturity-improvement/verification-round3.md>)、[t5](<../../output/runtime-independent-review/t5-ca9598aa/REPORT.md>)：backend none，isolated=false；无可用后端时启动前拒绝，不能静默降级 | Node/Winsock 初始化失败、网络 not_run、合法后代失败；Engine/broker/导出未实现和未验收；B 不等于 A/C |
| F08 审批反馈/对账 | 已验证（审批及 BR-01 限定路径） | [t24](<../../docs/maturity-improvement/verification-round3.md>)、[t26](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)：busy/unknown 锁、来源准确、safe 主提示与技术详情；[t30](<../../output/branch-operation-independent/REPORT.md>)+[t32](<../../output/branch-operation-independent/REPORT-t32.md>)+[t29](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>)：分支持久 ID 与未知结果恢复 | 不承诺任意外部工具幂等或撤销副作用；RT-03 是独立崩溃恢复缺陷，仍未通过 |
| F09 等待停止/收尾 | 部分：已测生命周期通过 | [t21](<../../docs/maturity-improvement/verification-round2.md>)、[t24](<../../docs/maturity-improvement/verification-round3.md>)、[t26](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)、[t5](<../../output/runtime-independent-review/t5-ca9598aa/REPORT.md>)：审批期间停止、真实 PID 退出、幂等 stop/writer join、清理异常可见，同卡窗后续取消在 t26 实际完成 | 并非 OS 隔离全子孙树证明；不覆盖所有崩溃序列，RT-03 保留；t33 后需另绑定版本 |
| F10 Goal 恢复 | 已验证（blocked 状态路径） | [t24](<../../docs/maturity-improvement/verification-round3.md>)、[t26](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)、[t5](<../../output/runtime-independent-review/t5-ca9598aa/REPORT.md>)：blocked 不能 start；actor/reason 解除→paused→resume，账本不清零 | 不代表所有权限/执行证据/崩溃恢复安全，F03/F04/RT-03 仍阻断广义完成 |
| F11 问答/计划/子任务质量 | 部分，完整合同未完成 | [t24](<../../docs/maturity-improvement/verification-round3.md>)、[t26](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)、[t5](<../../output/runtime-independent-review/t5-ca9598aa/REPORT.md>)：持久问答校验、一次回答、旧计划内容批准失效、重建与正常 pointer/键盘 | Plan 结构化步骤/acceptance/verify、执行配置 revision 绑定、子任务独立质量/依赖阻断门禁尚未完整交付；不由 BR-01 或 suite 绿关闭 |
| F12 请求可靠性 | 部分：桌面 IPC/BR-01 已测，崩溃恢复未通过 | [t26](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)：pre-aborted/准入后取消、槽再用、迟到不串、unknown；[t30](<../../output/branch-operation-independent/REPORT.md>)、[t32](<../../output/branch-operation-independent/REPORT-t32.md>)、[t29](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>)：真实分支恢复 | 取消等待不等于取消服务端；自然网络超时不能推断 not_started；[t5](<../../output/runtime-independent-review/t5-ca9598aa/REPORT.md>) RT-03 未决工具有不安全续行风险，t33/t34 pending |
| U01 任务主区 | 部分 | [t24](<../../docs/maturity-improvement/verification-round3.md>)、[t26](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)、[t29](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>)：策略渐进披露、模型/权限/环境可读，历史遮挡修复，大消息分支可操作 | 早期空态缺项提示准确性未被独立全覆盖关闭；原生缩放/大编辑器其它集成仍未测，不等于整项通过 |
| U02 任务导航 | 部分 | [t24](<../../docs/maturity-improvement/verification-round3.md>)、[t26](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)、[t29](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>)：Task/Pending/Changes/Verification/Delivery、来源跳转、分支编辑排队/取消及同目标恢复 | 真实模型完整任务→独立验收→发布交付成功率未测；所有重复入口消歧与广泛工作流未全面验收 |
| U03 状态语义 | 部分 | [t24](<../../docs/maturity-improvement/verification-round3.md>)、[t26](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)、[t29](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>)：来源 waiting、停止、unknown 查询和可读错误；BR-01 不假报失败/盲重放 | queued/生成/工具/重试全阶段及稳定持续剩余额度的完整合同未独立关闭；RT-03 还影响 crash unknown 分类 |
| U04 双语/可访问性 | 部分；原生关键维度未测 | [t24](<../../docs/maturity-improvement/verification-round3.md>)、[t26](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)：中英 safe 摘要、技术详情、三视口 pointer/局部键盘、默认主题局部对比度；真实 Electron scaleFactor1 | OS 125%/150% DPI、读屏、硬件 IME、全自定义主题未测；浏览器 DPR1.25/1.5 不等于系统 DPI；DOM composition 不等于原生 IME 认证 |
| U05 组件与一致性 | 部分 | [t26](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)：历史根 lint397零诊断与实际交互；[t29](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>)：分支职责/校验独立审查；[t31](<../../output/branch-operation-repair/t31-final-f0e83713-fe9f-4560-b78d-97145f5d9336/handoff.md>) 作者 lint402零诊断 | 最新门禁是作者定向/静态，不是当前全量或所有组件独立审查；运行时 t5 仍 needs_revision，不能宣称整体质量门禁通过 |

## BR-01 专项证据链

1. [t28 作者实现交接](<../../output/branch-operation-repair/final-30a25975-88ac-4632-b096-5482adca1e54/handoff.md>)：副作用前持久固定 ID/源 project/session/message、原文/SHA/keepUserTurns；unknown/pending 不新 fork；已知 target 优先恢复；版本 probe 和选择守卫。20/20 作者 recovery、原 responsiveness 10/10。后者是 4 个真实工作流加 6 个原生性能诊断记录，不是 10 个性能成功。
2. [t30 独立故障验证](<../../output/branch-operation-independent/REPORT.md>)：普通/standalone 双模式，真实 Electron main/preload/HostClient/RuntimeHost/SQLite commit 后丢 ACK，真实持久 succeeded 结果在 barrier 暂扣；重复/重载/迟到及已知目标草稿 quota 失败均单 fork、原 target、595018 字节原文/SHA、源/其它草稿不变。2/2，0 skip，exit0；**原 verdict 为 NOT VERIFIED IN FULL**，因为当轮未实际证明 not_started 重提，不改写原判。
3. [t31 作者窄补证](<../../output/branch-operation-repair/t31-final-f0e83713-fe9f-4560-b78d-97145f5d9336/handoff.md>)：只改作者测试注入，首次实际 Host admission 过期，原 dispatch 在 claim 前拒绝 REQUEST_EXPIRED/not_started；child0/session2/operation null；用户同 ID 重试一 fork。最终整个作者文件 20 pass/0 skip，根 typecheck/lint/build exit0；初步过滤运行 2 pass/18 filtered skip 不能冒充最终 20 项。
4. [t32 独立补充验证](<../../output/branch-operation-independent/REPORT-t32.md>)：独立 expired-deadline 注入到真实 Host，原 socket response 为 REQUEST_EXPIRED/REQUEST_FAILED/not_started；首次 claim=0、fork dispatch=0、child=0、session=2、operation=null。第二次显式点击先查询真实 absent→not_started，再同 ID admission，仅一 claim/dispatch/child 并恢复完整目标。普通/standalone 2/2、0 skip、exit0，另 typecheck0。**不是自然网络超时无副作用证明。**
5. [t29 独立代码审查](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>)：限定 BR-01/授权分支工作流 pass，专项关闭；不改 t27 needs_revision 或 t30 原判，不将作者补证重命名为独立运行，不代表 F07/F05/F11 或全产品成熟。

正文原文 SHA-256：758c50d082a15b301066a4dc62b7db597539c5c35b8c54b8d659cc007b8a8b86，595018 UTF-8 字节。t26 独立实际编辑稿为595038字节，作者 t25 后缀不同为595035字节，不能混用。localStorage 恢复不是 OS 隔离或跨进程 broker 持久保证；无法对账或源版本改变的操作保留阻塞，不猜结果。

## 历史门禁与当前身份

| 任务 / 版本 | 原始结果 | 本次如何使用 |
| --- | --- | --- |
| [t4](<../../docs/maturity-improvement/verification.md>) | needs_revision；full exit1，204 files：201 pass/3 fail；1114 pass/6 fail/3 skip；补充另有 closed-db unhandled；lint 最终379文件52错误 | 原失败不可撤销；18项输出旧字节缺失，不能引用同名新文件当旧原件 |
| [t20 attempt1](<../../output/quality-repair-round2/t20-handoff.md>) | failed；虽最终修订6文件39/39、根门禁0，但旧输出保全验收失败 | 原 failed 保留；不得只摘通过计数 |
| [t20 attempt2](<../../output/quality-repair-round2/t20-retry-handoff.md>) | amended 合同完成：新交接/identity、披露18缺失、复用同 source 的39/39；未full | 不恢复原输出、不推翻 attempt1；独立验收留t21 |
| [t21](<../../docs/maturity-improvement/verification-round2.md>) | needs_revision；full exit1，210 files：205 pass/5 fail；1150 pass/7 fail/3 skip；0 reported unhandled | R2-01–04正式问题及失败原样保留 |
| [t22](<../../output/evidence-integrity-audit/REPORT.md>) | 审计完成；40份冻结输出22匹配/18错配，路径 missing=0 不等于原字节仍在；原报告/manifest保留 | 完整性事故，不是产品通过；不得修旧manifest |
| [t24](<../../docs/maturity-improvement/verification-round3.md>) | needs_revision；full exit1，211 files：210 pass/1 fail；1158 pass/3 fail/3 skip，0 reported unhandled | R2问题已测修复；R3-01卡窗导致3失败，其中后2为级联，不算3个独立缺陷 |
| [t26](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>) | 历史限定R3-01和根门禁通过；唯一实际full 213 files，1175 pass/0 fail/3原skip，exit0，0 reported unhandled，412.56s | 属于t25后冻结快照；原串行参数冲突exit1为零文件执行，非第二个实际full；实际full用正式授权单worker运行 |
| [t28](<../../output/branch-operation-repair/final-30a25975-88ac-4632-b096-5482adca1e54/handoff.md>) / [t31](<../../output/branch-operation-repair/t31-final-f0e83713-fe9f-4560-b78d-97145f5d9336/handoff.md>) | 作者根 typecheck/lint/build 0；t28 recovery20+responsiveness10；t31完整 recovery20/0skip | 不是当前全量；t31后没有重新完整full；t32独立仅2项/typecheck；t29不跑full/build |
| [t5](<../../output/runtime-independent-review/t5-ca9598aa/REPORT.md>) | needs_revision，RT-01/02/03（high） | 新阻断优先于早期“已测继承/质量门禁”概括；t33实现pending、t34独立审查pending，尚不能关闭 |

**source/dist 身份只在证据记录时点成立，不宣称当前工作区仍冻结。** t26 full前后17个关键 source/dist/test 身份不变（报告更正了早期“36”的笔误）。t29独立复核：t28 identity 114项仅作者 recovery test 因t31授权修改而不同，产品 source/dist 当时仍匹配；t31 identity 52项全匹配；t30 manifest 12项仅报告1错配；t32 manifest+report 9项全匹配。对应原索引：

- [t26 full前身份](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/source-and-dist-actual-full.json>)、[full后身份](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/source-and-dist-after-full.json>)。
- [t28 identity](<../../output/branch-operation-repair/final-30a25975-88ac-4632-b096-5482adca1e54/identity.json>)、[t31 identity](<../../output/branch-operation-repair/t31-final-f0e83713-fe9f-4560-b78d-97145f5d9336/identity.json>)。
- [t30 manifest](<../../output/branch-operation-independent/manifest-t30.json>)、[t32 manifest](<../../output/branch-operation-independent/manifest-t32.json>)。

captain 已通知运行时 t33 正在修改 Host/Store/Agent Engine 等；因此本交付不计算当前产品哈希、不碰 dist/source/test，也不把历史52项匹配表述为并行修改后的现状。需后续正式结果绑定新身份，不能把 t26 的1175通过或 t31 的20项当最新全树 full 绿。

## OS 隔离未通过

[t9 失败交接](<../../docs/maturity-improvement/isolation-handoff.md>) 的真实 opt-in native 命令 exit1。部分文件/IPC/哨兵正负对照和实际 token/Job 身份成立，但不构成可用产品后端：

| 维度 | 真实结果与边界 |
| --- | --- |
| 产品 | backend=none；isolated=false / isolated.available=false；F07-A未交付，F07-C未通过；B启动前拒绝有独立负向证据 |
| Winsock / 网络 | WSAStartup=10107；固定 catalog 键 KEY_READ 错误5；TCP4/UDP4/TCP6/UDP6 均 not_run，不是成功拒绝网络。宿主listener正对照成功也不能补齐受限网络实测 |
| Node / Engine | 签名Node拷贝启动退出0x80000003，无JS正向产物；Node/Engine兼容失败，Engine/broker/受控导出未交付 |
| 合法子孙 | 默认及显式同LPAC合法CreateProcess返回5，无孙进程ready；不是证明“安全继承且工具可用” |
| 取消 | Job关闭只证明返回句柄所覆盖fixture终止；liveDescendant=false，descendant.cancel.not-tested，不能声称合法全树取消通过 |
| 系统探测 | Win10Pro19045、Hypervisor存在、hns/vmcompute运行、SDK/API/编译器存在，不证明VM/容器可用；Sandbox标准启动器不存在不证明原生隔离不可做；DISM 740为权限不足，功能状态未知；WSL status exit1不是就绪 |

[t14 策略评估](<../../output/isolation-policy-assessment/assessment.md>) 只核对固定Winsock ACL元数据/公开capability派生，不枚举全机ACL、不读取真实键值；registryRead名称不是“任意注册表读取”的证据，也不是窄范围Node授权的证明。失败与Winsock相关，但未证明唯一依赖。**不建议或执行未经授权的registryRead扩权、系统/既有注册表ACL变更、提权、启用功能或安装镜像。** 另行准备隔离环境和实验须有明确授权与独立合同，VM名称本身也不是验收证据。

## 证据保全事件

[t22审计](<../../output/evidence-integrity-audit/REPORT.md>) 发现：t20早期原命令触发旧测试硬编码路由，18份t4冻结输出被后续运行覆盖，当前范围未找到精确旧字节。原40份output中22匹配、18错配；missing路径=0只是路径还在。9份由旧lint完整sourceCode提取且原SHA匹配的源码不是18份输出恢复；3张更早可信附件也不匹配这些输出原SHA。不得按日志摘要、截图相似度或当前结果重构原件。

精确18项清单、原SHA/观察SHA及备份来源以 [审计逐项表](<../../output/evidence-integrity-audit/REPORT.md>) 为准。原t4报告/manifest及关键失败日志仍匹配，其失败有效；t20 attempt1、t21、t24失败亦保留，不改写。后续新证据只能证明对应新版本，不“补绿”旧版本。

t22终态时间补充经 [t20attempt2](<../../output/quality-repair-round2/t20-retry-handoff.md>)、[t21](<../../docs/maturity-improvement/verification-round2.md>)、[t24](<../../docs/maturity-improvement/verification-round3.md>) 转述：作者转发pwsh431毫秒1793008737104–1793008770853，正确换算2026-10-26 17:58:57.104–17:59:30.853+08，与FSmtime相容，修正早期18:08/18:09误报。QA无跨session直接job读取权，详细时点来源仍归作者转发，而非独立取得。此时间澄清不恢复18份旧字节。

### t30 报告追加说明的哈希历史

按 [t32](<../../output/branch-operation-independent/REPORT-t32.md>) 溯源及 [t29](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>) 独立字节复核：t30 manifest建于06:59:32.0869360Z，报告最后修改06:59:40.7077715Z，相差约8.62秒，均早于t31。quality-engineer在建manifest后追加125字节括号说明；当前报告3507字节，SHA-256 AF218722BAF61B709EBD4E01DC82248097054CD8F10E46E3D03F1B0F8E37ADB7。内存移除精确句子得到3382字节、BBD68E56D5A1CB116F2EB2E14946CA6888D69BE00FEE70482B92510EB8F345BF，恰匹配旧manifest。

这是已解释的报告后追加错配，不是t31修改，不是原始operation/IPC证据错配。t29复现字节关系，不声称独立取得跨session作者遥测；作者归因按t32操作历史。旧报告、旧manifest和t30 not_verified_in_full原判均未被修复或替换。

## 剩余门禁与使用边界

| 优先级 / 门禁 | 本快照状态 | 关闭所需边界 |
| --- | --- | --- |
| 高：RT-01 | 未通过；t33/t34 pending | 当前项目与合法父策略相交、lineage校验及真实Host/SQLite正负例，独立审查 |
| 高：RT-02 | 未通过；t33/t34 pending | 不可变真实执行证据绑定、拒绝旧事件重标新树/命令/时间，保留人工未验证接受 |
| 高：RT-03 | 未通过；t33/t34 pending | 按toolCallId还原未决集合，缺失/匿名/截断保守unknown，阻止自动续行；真实reopen/crash例 |
| F07-A/C | 未通过，isolated=false | 授权环境中的可用Engine及OS真实正负对照、合法后代/网络/IPC/取消、broker/export与独立安全审查 |
| F05 / F11 | 部分未完成 | 受控Smooth/OAuth与成本语义、结构化计划配置绑定/子任务独立质量门禁，不能用明确拒绝当支持 |
| 当前整体回归 | 未测 / 未验收 | 最新修复稳定身份后由正式独立集成安排；本文件不安排或启动循环 |
| OS DPI / 读屏 / 原生IME / 全主题 | 未测 | 真实环境独立验证，不用浏览器等效缩放或DOM事件替代 |
| 真模型质量 / 费用 | 未测 | 获授权冻结任务集和预算，报告成功率/误成功率及分母；合成Engine和预置active run不替代 |
| 发布 | 未测 / 未批准 | 净机安装、真实资产/信任根、签名、生产凭据保护、升级回滚和数据保留均另需授权与证据 |

## 本次变更与复核方式

本次仅新增本文件及 [阶段证据索引](<../../output/final-status/t35-d4333ea2-20261027/evidence-index.json>)；没有执行测试、typecheck、lint、构建、部署或系统探测，没有修改产品、测试、旧handoff、旧报告、冻结manifest或输出。本次不重算产品身份，身份结论均标明来自历史独立检查时点。证据链接和矩阵作文件级只读复核，commandsRun为空。不是作者自批产品通过，也不是t33/t34的提前验收。
