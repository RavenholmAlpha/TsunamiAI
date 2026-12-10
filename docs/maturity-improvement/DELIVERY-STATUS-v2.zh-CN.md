# TSUNAMI 成熟度改进阶段交付 v2

日期：2026-10-27（Asia/Shanghai）。任务t36，attempt 2c0418a0-c25d-44aa-8bda-60c11214644e。只新增版本，不修改[t35 v1](<../../docs/maturity-improvement/DELIVERY-STATUS.zh-CN.md>)及其原索引。v1是当时t33/t34待审的真实快照；本v2消费t34终态后证据，不倒写旧判。

## 阶段结论

**RT-01/02/03已由t34在明确限定场景独立关闭；BR-01由t29限定关闭。整体成熟度、最新source/dist完整集成门禁、真实OS隔离及发布仍未验收通过。** [t7 失败前置检查](<../../output/maturity-improvement/t7-preflight-8b79884b.md>)此前因评审前置不足failed，未运行root full/build；t34后来pass并不自动改写t7为通过。其它t6/t10/t12/t18/t19审查仍各自pending/in_progress，不能由本文件代替。

[t26 历史全量](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)的213文件/1175pass/3原skip/exit0属于历史snapshot，不是最新t33运行时source。t33作者仅typecheck和3文件18项定向，无build/full；t34仅源码审查加独立3文件18项，未独立typecheck/full/build。**最新源码与dist没有同版本完整全量/构建/Electron GUI集成验收，当前整体未验收。** 本任务仅整理文档、字节哈希与链接，不运行测试/构建/服务，不自行开启修复循环。

基准：[行为合同](<../../docs/maturity-improvement/REQUIREMENTS.zh-CN.md>)、[验证矩阵](<../../docs/maturity-improvement/VERIFICATION.zh-CN.md>)。已验证仅限引用版本/场景；部分表示完整合同仍有缺项；未通过表示实测失败/门禁不满足；未测不计通过。

## F01–F12 / U01–U05

| 项目 | 阶段状态 | 独立证据与已交付范围 | 明确限制 |
| --- | --- | --- | --- |
| F01 审批恢复 | 部分；RT-03限定修复已独立关闭 | [t26 历史全量](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)：审批reload/重连与权威水位；[t34 独立复审](<../../output/runtime-independent-review/t34-b126fc2f/REPORT.md>)：未决工具按调用ID恢复 | 正常规模审批恢复属历史快照；metadata>3MiB显式too-large；新增恢复只涵盖所测历史/重启序列，非所有崩溃或外部副作用保证 |
| F02 身份/作用域 | 已验证（所引历史路径） | [t26 历史全量](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)：主/子身份与跨项目审批；[t34 独立复审](<../../output/runtime-independent-review/t34-b126fc2f/REPORT.md>)：parent归属和可信worktree lineage限定验证 | 审批路径未在t34重新GUI实测；不能据此承诺所有提供方/工具或OS隔离 |
| F03 权限/配置继承 | 部分；RT-01限定关闭 | [t34 独立复审](<../../output/runtime-independent-review/t34-b126fc2f/REPORT.md>)：当前项目/可信祖先/父策略最严交集；foreign parent副作用前拒绝；合法Git-worktree真实写后收紧至ask | t5原needs_revision不改；未知父策略ask、旧无可信lineage的跨项目worker不自动放行；所有真实模型调度/嵌套任务质量未测 |
| F04 验证/人工接受 | 部分；RT-02限定关闭 | [t34 独立复审](<../../output/runtime-independent-review/t34-b126fc2f/REPORT.md>)：真实echo exit0/7、immutable命令/args/时间/call/run/ref/tree绑定及拒绝重标；显式accepted_unverified保留 | 运行中源码改变即unverified，新稳定run才可验证；树探测非OS只读边界/任意瞬时改回证明；命令正确性和独立review仍单独判断，独立性为可信桌面归因 |
| F05 预算/归因 | 部分，完整项未完成 | [t26 历史全量](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)与[t35 v1](<../../docs/maturity-improvement/DELIVERY-STATUS.zh-CN.md>)所引历史128k/200k准入、预留/共账、持续流截止停止证据；t34未重跑预算全链 | 金额硬cap不支持；Goal Smooth/OAuth无受控broker拒绝而非支持；精确费用/退款/所有派生摘要归因及真实长任务未测 |
| F06 会话历史 | 已验证（历史有界路径） | [t26 历史全量](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)：50×100k完整分页/新连接；主/Dock 595018字节10段全文/Copy/分支编辑队列；[t29 BR-01审查](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>)：同目标恢复 | 旧source/dist路径证据非t33最新构建实测；metadata有界、正文hash线性成本；附件/mention/slash全面集成未测 |
| F07 真实隔离 | 未通过：A/C failed，B拒绝已验证 | [t35 v1](<../../docs/maturity-improvement/DELIVERY-STATUS.zh-CN.md>)所引t9/t14失败；[t34 独立复审](<../../output/runtime-independent-review/t34-b126fc2f/REPORT.md>)仍明确未交付可用隔离后端 | backend=none，isolated=false；Node/Winsock错误、网络not_run、合法后代失败；Engine/broker/导出未交付，不以B关闭A/C |
| F08 审批反馈/对账 | 已验证（历史审批/BR-01范围） | [t26 历史全量](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)：busy/unknown查询、来源、安全摘要；[t29 BR-01审查](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>)及t30/t32：单fork及持久ID | 不承诺任意外部操作幂等/撤销；RT-03由t34限定关闭不重验所有审批GUI/外部故障组合 |
| F09 等待停止/收尾 | 部分；历史生命周期与限定恢复已测 | [t26 历史全量](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)：真实PID终止/stop writer join/同卡窗后续取消；[t34 独立复审](<../../output/runtime-independent-review/t34-b126fc2f/REPORT.md>)：不确定工具不自动续行 | 非OS隔离全子孙树；非任意崩溃/取消组合保证；最新source/dist总体未验收 |
| F10 Goal恢复 | 已验证（历史blocked路径） | [t26 历史全量](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)：审计解除→paused→resume及账本保留；[t34 独立复审](<../../output/runtime-independent-review/t34-b126fc2f/REPORT.md>)：unknown拒绝自动续行/全settled真实Host一次续行 | 后者是runtime worker恢复非全部Goal状态穷举的新验证；全产品仍未验收 |
| F11 问答/计划/质量协作 | 部分，完整合同未完成 | [t26 历史全量](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)及[t35 v1](<../../docs/maturity-improvement/DELIVERY-STATUS.zh-CN.md>)所引问答一次回答/计划版本、pointer/键盘；[t34 独立复审](<../../output/runtime-independent-review/t34-b126fc2f/REPORT.md>)明确未外推F11 | 结构化子任务objective/inScope/acceptance/verify、独立依赖质量门禁、Plan执行配置revision绑定未完整交付 |
| F12 请求可靠性 | 部分；IPC/BR-01历史通过，RT-03限定关闭 | [t26 历史全量](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)：真实桌面取消/槽再用/迟到隔离；[t29 BR-01审查](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>)：BR-01；[t34 独立复审](<../../output/runtime-independent-review/t34-b126fc2f/REPORT.md>)：真实Host/SQLite未知工具恢复 | 取消等待不等于撤销后端；自然网络超时非not_started；t34不是最新Electron GUI/打包产物测试 |
| U01 任务主区 | 部分 | [t26 历史全量](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)、[t29 BR-01审查](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>)：策略分层、模型/权限可读、历史与大分支可操作 | 空态全部缺项准确性未独立全覆盖；原生缩放/大编辑器其它集成未测；t34不复测UI |
| U02 任务导航 | 部分 | [t26 历史全量](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)、[t29 BR-01审查](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>)：Task/Pending/Changes/Verification/Delivery与来源/分支编辑队列取消 | 所有入口消歧、真实模型任务到验收/交付成功率未全面独立验证 |
| U03 状态语义 | 部分 | [t26 历史全量](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)、[t29 BR-01审查](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>)：来源waiting/停止/unknown；[t34 独立复审](<../../output/runtime-independent-review/t34-b126fc2f/REPORT.md>)：调用ID/不完整历史保守unknown | queued/生成/工具/重试所有阶段与稳定剩余额度完整合同未关闭；恢复修复非全部GUI阶段覆盖 |
| U04 双语/可访问性 | 部分；原生重要维度未测 | [t26 历史全量](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)及[t35 v1](<../../docs/maturity-improvement/DELIVERY-STATUS.zh-CN.md>)所引中英技术详情、三视口pointer/局部键盘、默认主题局部对比度 | OS125%/150%DPI、读屏、硬件IME、全自定义主题未测；浏览器DPR和DOM composition不替代原生验收 |
| U05 组件/一致性 | 部分 | [t26 历史全量](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/REPORT.md>)历史lint397/真实交互；[t29 BR-01审查](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>)分支组件审查；[t34 独立复审](<../../output/runtime-independent-review/t34-b126fc2f/REPORT.md>)运行时限定review18项 | t31作者lint402/构建是旧版本；t33作者仅typecheck+定向，t34无独立typecheck/full/build；其它UI审查未全部通过 |

## 运行时修复的最终证据

[t33 作者交接](<../../output/runtime-review-repair/t33-c47e89bb/HANDOFF.md>)是作者实现证据；[t34 独立复审](<../../output/runtime-independent-review/t34-b126fc2f/REPORT.md>)是正式独立review pass，AgentTeams终态completed/verdict=pass已在写本快照前确认，attempt b126fc2f-0df1-4f38-b5cf-7b2f67b80899。原t5 needs_revision不改写。

| 项目 | t34实际独立结论 | 不能外推的边界 |
| --- | --- | --- |
| RT-01 | 当前目标/可信worker祖先/有效父策略取最严；历史yolo不覆盖当前ask；foreign parent在owner/group副作用前拒绝；真实合法Git-worktree worker写正例，祖先收紧后ask | 不信任路径前缀，旧跨项目无lineage不祖传放行；不是OS隔离或全部真实模型任务验证 |
| RT-02 | 原Engine完成时绑定真实命令/规范args/时间/身份/exit/tree；insert-only证据重开可读且不能覆盖；旧echo重标命令/新树/时间/ref等拒绝，真实exit0/7及ask-denied无写副作用 | pre-Engine稳定baseline及start/end探测一致才known；运行中改source即unverified，单run edit-then-test需另开稳定验证run；不防任意瞬时edit/revert，不证明命令满足标准 |
| RT-03 | SQLite真实close/reopen完整按toolCallId重建，A-start/B-start/B-end+无关尾仍unknown；匿名/乱序/删史/缺marker/截断unknown；全settled可续行；真实Host restart负例不新run，正例一次attempt/一次本地模型请求成功 | 动态随机SQLite由测试清理，未留存逐DB/schema-byte hash；不是全部崩溃/外部系统状态形式证明 |

作者t33：typecheck exit0；精确3文件18pass/0fail/0skip/0reportedUnhandled/exit0，2026-10-27 16:04:56+08开始，12.21s。独立t34亲自另跑同3完整文件：18pass/0fail/0skip/no reported unhandled/exit0，16:10:48+08开始，11.72s。不是复用作者12.21s结果，不是另一次full。t34没有独立typecheck、build或打包产物测试。

独立运行使用Electron Node ABI及子进程合成凭据fallback；实际RuntimeHost/HostClient/SQLite/Git worktree/Engine执行，本地合成SSE提供方发出工具请求。不是纯源码或t5内存SQL适配器复现；也**不是Electron GUI工作流、真实付费模型/所有提供方或生产凭据验证**。旧t5源码/合成边界和新t34真实Host/SQLite边界须分开。

**yolo正例是policy-admitted执行，不是逐命令人工批准。** 其合成模型选择run_command、项目和请求都选yolo；独立ask-denial另证一次approval且无shell写。仅三处既有compatibility从ctx.exec改engine.exec，不新增shell权限/工具；真实code/killed保留。注册verification不是complete：same-digest/current-criteria独立review pass、无findings/blockers/active/pending门禁仍在；review独立性仍是可信桌面归因。

### 最新版本与哈希

[作者9项source/test身份](<../../output/runtime-review-repair/t33-c47e89bb/source-identity.json>)观察时点2026-10-27T08:08:30.280Z；t34运行后复算9项零错配。不包含当前dist全量身份。最新证据索引以该身份及独立日志绑定，不重复读取产品source/test/dist。关键source SHA摘自该identity：

| 模块 | SHA-256（t33身份，t34复核） |
| --- | --- |
| execution-config | bd6d8b54e25374ab27c0e19a298e022f3c5651a54b01e56060fc143b90d0c184 |
| store | 6246b8d0f3c0b660a6375510e3cc17c6cf48ed689cd1b3838ee4653c674a33f0 |
| host | 4f25d91cf5668d3566d04a64303c328b509377c0210b5acb2df0aacffca05a85 |
| agent-engine | 287b3bd304c32b2cfa9c65fb74c395c9440385cc11ba6379f2eebb06c51d3e98 |
| multi-agent | 12e4b9542c35df3da27392f338eded3b9ff8408118e2750c0fc1db04cfe683db |
| engine-adapter | 49d2c3974126147a9b26fd67a8c2a1c1f112a5f5b3bfd90de23678bb72e35790 |

[独立原始stdout/stderr](<../../output/runtime-independent-review/t34-b126fc2f/focused-raw.log>)：3020字节，SHA-256 3A4DD72B3D206A252D2360720DA9D455348AFDA3C48648A887EA9B967D886D3E，本任务对该证据字节哈希与报告一致。产品9项哈希是按t34复核归因，非本任务重新检查源码。所有新旧文档证据的本次前后字节保护见[阶段v2索引](<../../output/final-status/t35-v2/evidence-index.json>)。

## BR-01 专项证据链

1. [t28 作者实现交接](<../../output/branch-operation-repair/final-30a25975-88ac-4632-b096-5482adca1e54/handoff.md>)：副作用前持久固定 ID/源 project/session/message、原文/SHA/keepUserTurns；unknown/pending 不新 fork；已知 target 优先恢复；版本 probe 和选择守卫。20/20 作者 recovery、原 responsiveness 10/10。后者是 4 个真实工作流加 6 个原生性能诊断记录，不是 10 个性能成功。
2. [t30 独立故障验证](<../../output/branch-operation-independent/REPORT.md>)：普通/standalone 双模式，真实 Electron main/preload/HostClient/RuntimeHost/SQLite commit 后丢 ACK，真实持久 succeeded 结果在 barrier 暂扣；重复/重载/迟到及已知目标草稿 quota 失败均单 fork、原 target、595018 字节原文/SHA、源/其它草稿不变。2/2，0 skip，exit0；**原 verdict 为 NOT VERIFIED IN FULL**，因为当轮未实际证明 not_started 重提，不改写原判。
3. [t31 作者窄补证](<../../output/branch-operation-repair/t31-final-f0e83713-fe9f-4560-b78d-97145f5d9336/handoff.md>)：只改作者测试注入，首次实际 Host admission 过期，原 dispatch 在 claim 前拒绝 REQUEST_EXPIRED/not_started；child0/session2/operation null；用户同 ID 重试一 fork。最终整个作者文件 20 pass/0 skip，根 typecheck/lint/build exit0；初步过滤运行 2 pass/18 filtered skip 不能冒充最终 20 项。
4. [t32 独立补充验证](<../../output/branch-operation-independent/REPORT-t32.md>)：独立 expired-deadline 注入到真实 Host，原 socket response 为 REQUEST_EXPIRED/REQUEST_FAILED/not_started；首次 claim=0、fork dispatch=0、child=0、session=2、operation=null。第二次显式点击先查询真实 absent→not_started，再同 ID admission，仅一 claim/dispatch/child 并恢复完整目标。普通/standalone 2/2、0 skip、exit0，另 typecheck0。**不是自然网络超时无副作用证明。**
5. [t29 独立代码审查](<../../output/branch-responsiveness-review/t29-49f8145d/REPORT.md>)：限定 BR-01/授权分支工作流 pass，专项关闭；不改 t27 needs_revision 或 t30 原判，不将作者补证重命名为独立运行，不代表 F07/F05/F11 或全产品成熟。

正文原文 SHA-256：758c50d082a15b301066a4dc62b7db597539c5c35b8c54b8d659cc007b8a8b86，595018 UTF-8 字节。t26 独立实际编辑稿为595038字节，作者 t25 后缀不同为595035字节，不能混用。localStorage 恢复不是 OS 隔离或跨进程 broker 持久保证；无法对账或源版本改变的操作保留阻塞，不猜结果。

## 历史门禁与版本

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
| [t5](<../../output/runtime-independent-review/t5-ca9598aa/REPORT.md>) | 历史needs_revision，RT-01/02/03（high） | 原判保留；后由t33修复和t34限定独立pass关闭所述场景，不等于整体通过 |

**source/dist 身份只在证据记录时点成立，不宣称当前工作区仍冻结。** t26 full前后17个关键 source/dist/test 身份不变（报告更正了早期“36”的笔误）。t29独立复核：t28 identity 114项仅作者 recovery test 因t31授权修改而不同，产品 source/dist 当时仍匹配；t31 identity 52项全匹配；t30 manifest 12项仅报告1错配；t32 manifest+report 9项全匹配。对应原索引：

- [t26 full前身份](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/source-and-dist-actual-full.json>)、[full后身份](<../../output/branch-responsiveness-independent/t26-d3be1543-20261027T0309Z/source-and-dist-after-full.json>)。
- [t28 identity](<../../output/branch-operation-repair/final-30a25975-88ac-4632-b096-5482adca1e54/identity.json>)、[t31 identity](<../../output/branch-operation-repair/t31-final-f0e83713-fe9f-4560-b78d-97145f5d9336/identity.json>)。
- [t30 manifest](<../../output/branch-operation-independent/manifest-t30.json>)、[t32 manifest](<../../output/branch-operation-independent/manifest-t32.json>)。

t33已修改运行时source，t34已在9项最终source/test身份上完成限定独立验证。t33/t34均未build/full，因此旧t31的52项source/dist绑定不能套到最新运行时，当前最新source与dist尚无同身份完整集成门禁。t26的1175通过仍仅属于其历史snapshot。


| 新增门禁 | 结果 | 使用边界 |
| --- | --- | --- |
| [t33 作者交接](<../../output/runtime-review-repair/t33-c47e89bb/HANDOFF.md>) | 作者typecheck0、3文件18/18、0skip，未build/full | 非自批独立通过 |
| [t34 独立复审](<../../output/runtime-independent-review/t34-b126fc2f/REPORT.md>) | 独立限定pass，亲跑3文件18/18、0skip，9项身份零漂移 | 不等于全树full/Electron GUI/发布 |
| [t7 失败前置检查](<../../output/maturity-improvement/t7-preflight-8b79884b.md>) | 历史failed，前置独立review不足 | 后来t34 pass不重写t7；其它review未全通过，当前最终集成未验收 |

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

## 仍未完成的门禁

| 门禁 | v2状态 | 边界 |
| --- | --- | --- |
| RT-01/02/03 | t34限定pass，所述缺陷关闭 | 不外推F03/F04/全部崩溃场景整体成熟；上述保守source/权限/证据边界保留 |
| 当前完整集成 | 未验收，t7仍failed | t26仅历史snapshot full；最新t33/t34无build/full/最新GUI闭环；其它t6/t10/t12/t18/t19未全部通过 |
| F07-A/C | failed/未交付，isolated=false | Winsock/Node/合法后代失败、网络not_run；B仅fail-closed，不建议扩权/系统ACL变更 |
| F05预算/传输 | 部分未完成 | 金额硬cap、受控Smooth/OAuth/精确费用退款及全派生调用归因未交付或未证实 |
| F11协作 | 部分未完成 | 完整结构化子任务/独立质量依赖、Plan配置revision绑定 |
| 原生可访问性 | 未测 | OS125/150%DPI、读屏、硬件IME、全主题；浏览器DPR不能替代 |
| 模型质量/成本 | 未测 | 真模型成功率/误成功率/费用和广泛提供方差异；合成SSE不替代 |
| 发布/部署 | 未测/未批准 | 净机、签名、生产凭据、真实资产信任根、升级/回滚与数据保留仍需单独授权验证 |
| 旧证据完整性 | 18份t4旧输出字节不可恢复 | 后续通过不恢复原字节，不能用当前同名输出重构、修manifest或回写旧判 |

## 本次范围与保全

只新增本文件及[阶段v2证据索引](<../../output/final-status/t35-v2/evidence-index.json>)。对28份既有文档/manifest/原日志做精确原字节SHA-256前后核对，包含t35原文与索引、t4/t21/t22/t24、t30报告/manifest及t33/t34；本次不修改旧记录。此保护只证明本任务前后所选记录不变，不把已存在的t30追加错配当新篡改，也不证明18份旧输出完整。

产品source/test/dist未读取或改写；无shell命令、测试、typecheck、lint、构建、服务、部署、系统配置或真实凭据操作，commandsRun为空。索引不属于产品冻结manifest，源文件哈希均归因于引用时点，不声称最新全树绿。
