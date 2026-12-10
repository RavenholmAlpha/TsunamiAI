# 独立验收第二轮

2026-10-26，Asia/Shanghai。t21 attempt a035686e-9226-4d05-afe7-5ba648d54247。**needs_revision，独立完整产品回归未通过。** 根typecheck/lint/build通过不抵消7个失败；无reported unhandled不等于full通过。

## 证据与保全

原 [t4报告](verification.md) failed不改，原t20 attempt1 failed不改。本轮依据 [需求](REQUIREMENTS.zh-CN.md)、[验证矩阵](VERIFICATION.zh-CN.md)、t15/t16及 [t20新交接](../../output/quality-repair-round2/t20-retry-handoff.md)，独立复验最新source/dist，不复用作者通过计数作本轮结论。

必须同时引用 [t22审计](../../output/evidence-integrity-audit/REPORT.md) 及其终态时间补充：**18份旧输出原字节已被覆盖且未找到精确原件**；原manifest、report、关键失败日志仍匹配，9份同hash旧源码恢复不是18份输出恢复。作者后续转发pwsh-431原始毫秒1793008737104–1793008770853，换算17:58:57.104–17:59:30.853+08，与原FSmtime相容，修正此前误报18:08/18:09；本会话仍无跨session直接读取job权限，不能称旧运行时点已独立取得。新attempt通过也不表示旧证据完整。**本报告不把旧目录现有18个文件当t4原证据引用。**

新主目录：[t21运行记录](../../output/maturity-retest/t21-a035686e-20261026T1046Z/baseline/identities.json)。先旁存5份t4原test/fixture及6份当前路由版，再维护活动QA测试。所有内部证据使用随机、exclusive的独立module目录，8个实际目录及文件在 [目录索引](../../output/maturity-retest/t21-a035686e-20261026T1046Z/module-output-directories.json)。每个定向/完整进程目录不同，没有复用t4目录。原冻结路径当前hash前后 [全部未变](../../output/maturity-retest/t21-a035686e-20261026T1046Z/frozen-guard-after.json)，t22保护的58项字节 [全部匹配](../../output/maturity-retest/t21-a035686e-20261026T1046Z/audit-baseline-guard.json)。

仅维护QA拥有的3个独立测试，不改产品、作者断言、系统策略、native依赖或原证据。差异分开保存：[runtime](../../output/maturity-retest/t21-a035686e-20261026T1046Z/runtime-qa.diff)、[desktop](../../output/maturity-retest/t21-a035686e-20261026T1046Z/desktop-qa.diff)、[UI](../../output/maturity-retest/t21-a035686e-20261026T1046Z/ui-qa.diff)。runtime缓存同一个prepare Promise，仍保留exclusive目录创建、不吞EEXIST、不复用别的run；历史场景升级为修复后严格正对照；取消拆预取消与确认准入后的barrier；UI定位真实可见主摘要，并另键盘展开原始技术详情验证数据保留，不仅缩selector掩盖问题。

## 正式发现

### R2-01：真实多段正文API与渲染器长度语义冲突（高）

[RuntimeStore:1085](../../src/runtime/store.ts#L1085) 的readMessageContent按原t15合同返回utf8Bytes=整条消息长度；[MessageContentReader:30](../../src/renderer/MessageContentReader.tsx#L30) 却要求该字段等于nextByteOffset-byteOffset和本段TextEncoder字节数。作者浏览器mock把该字段设为本段长度，因此模拟通过而真实主/Dock都无法完成读取。

本轮实际输入595018 UTF-8字节，含汉字和emoji，超512KiB页限；保持大输入，未缩成单段。通过真实main/preload/HostClient/Host/SQLite读取API共10段，第一段offset0、next65533、textBytes65533、utf8Bytes595018；最后段589805→595018、textBytes5213、complete=true。每段总长度/sha都与page metadata一致；直接API拼接文本完全相等、全文SHA-256 **758c50d082a15b301066a4dc62b7db597539c5c35b8c54b8d659cc007b8a8b86** 匹配，是明确正对照。

用户主聊天和Dock分别点击真实“读取完整消息”，两者均停在“无法读取完整消息”，未出现完整正文。原始 [每段/metadata/alert证据](../../output/quality-repair-round2/independent-evidence/2026-10-26T10-56-57-531Z-62344-5b8a91d2-0873-4675-bd55-116b0f253cbf/desktop-long-message-round2.json)、[真实Electron截图](../../output/quality-repair-round2/independent-evidence/2026-10-26T10-56-57-531Z-62344-5b8a91d2-0873-4675-bd55-116b0f253cbf/desktop-long-message-round2.png)。marker在完整校验前的复制/分支禁用断言通过，但全文完成后的复制/分支及真实切会话/内容变更最终恢复不能据此算通过，因真实读取本身失败。

修复要求：utf8Bytes总长度必须与metadata比较；分段长度用next-offset及实际UTF8编码长度核对；保留连续offset、字段身份、EOF、全文SHA与内容变更失效。统一真实API/mock语义，使用真实多段正对照，不能删长度校验或只测单段。QA测试失败保留。

### R2-02：历史加载和结构化问答被Composer/策略区遮挡（高）

完整回归中历史“加载更早记录”和问答“仅当前项目”分别click/check超时。独立另起浏览器source-rendered探针（不是IPC/桌面通过证明），不用force、不改DOM，1440×900复现两次actionSucceeded=false。历史目标rect x466/y709.5625/w760/h20.84375；radio x484.75/y713.953125/w13/h13；目标中心elementFromPoint均命中composer-wrap，而非目标。document scrollX/Y均0，conversation-column scrollTop301/clientHeight633/scrollHeight934。完整scroll/rect/命中证据 [JSON](../../output/maturity-retest/t21-a035686e-20261026T1046Z/overlap-run2/overlap-evidence.json)，[历史截图](../../output/maturity-retest/t21-a035686e-20261026T1046Z/overlap-run2/overlap-history.png)、[问答截图](../../output/maturity-retest/t21-a035686e-20261026T1046Z/overlap-run2/overlap-question.png)。

可读策略分组已经改善，但占据更大高度后，真实任务内容与固定Composer的滚动/堆叠失配。修复应使待答与历史入口可见、可指针/键盘访问，校验不同视口及长策略；不能force click、删除功能或仅调测试等待时间。

### R2-03：Store直接snapshot的非有限eventLimit回归（中）

未改作者 [snapshot-replay-budget:52](../../tests/snapshot-replay-budget.test.ts#L52)，store.snapshot(host,0,NaN)原期待安全默认500，当前 [snapshotEvents](../../src/runtime/store.ts#L2848) SQL LIMIT收到非法值后抛SQLite datatype mismatch。直接Store入口的兼容/输入校验退化，不是资源上限有意拒绝。Host IPC验证层拒绝不合法序列/limit的测试仍通过；不据此宣称外部NaN一定可达。正式修复应明确内部入口允许值：保留默认或返回清晰参数错误，并核对调用者；不将数据库内部异常当合法验证。

### R2-04：三条旧测试合同需要同步（不等同产品功能失败）

完整回归另外3项失败来自：maturity-workspace-ui期望主摘要包含ask、renderer-release-flows期望主alert直接含Fixture Host is unavailable、host-response-limit期望大消息snapshot必然reject。原U04要求双语映射/技术详情，原F06要求历史可恢复；现在主摘要本应为“逐次审批”，错误详情本应展开可达，snapshot本应有界返回partial/paged，故不能回退产品让旧原始文本/大snapshot拒绝重现以造绿。

这些作者测试本轮未改，完整gate仍真实exit1。正式维护应保留原目的：运行配置固定且原值在详情、错误原因展开可达且草稿不丢、响应真正超过4MiB时明确拒绝且连接仍健康；改成当前契约的输入/断言，而非删除/skip/xfail。R2-01、R2-02、R2-03与这3条维护项必须分开。

## 已修复路径的独立证据

[活动历史场景](../../tests/independent-maturity-runtime.test.ts) 执行原50×100k输入并令时间戳相同，按实际字节页完整遍历10页，50条不漏重、顺序与插入一致、游标进度/hasMore正确；每页500956–501150字节，均<=512KiB；limit1原正文逐字相等。两次真正新建HostClient成功，snapshot4612字节、sequence3、同epoch，pending审批与active run保留、pending请求为0。见 [full阶段历史证据](../../output/quality-repair-round2/independent-evidence/2026-10-26T10-57-59-658Z-64616-31b099ee-b767-4b22-8d2e-6b8a3351adc5/history-byte-recovery.json)。不是仅把errors长度改0，未删/skip原场景。

[活动桌面取消](../../tests/independent-maturity-desktop.test.ts)：pre-aborted明确REQUEST_CANCELLED/not_started且无backend准入；barrier确认准入后取消本地等待=REQUEST_CANCELLED/cancelled，后台被允许在release后settle；10个后续health可用，晚响应不混到新的runtimeStats、Promise只settle一次。已提交createSession取消返回unknown和operationId，对账为succeeded且只有一个session，不盲重放。最终backend received/completed2/2是查询+变更正常结算，不再错误要求准入后0。原始 [full阶段取消证据](../../output/quality-repair-round2/independent-evidence/2026-10-26T10-56-57-531Z-62344-5b8a91d2-0873-4675-bd55-116b0f253cbf/desktop-cancel-round2.json)。没有人为延迟生产发送；只在测试backend使用显式barrier。

完整回归中runtime-shutdown-ownership5项通过，覆盖晚dispose与立即/幂等stop、coordinator/subagent准备中的writer drain、晚finalization失败仍向调用者可见；continuous real Engine单独计时：5s限额约5.171s、首响应约849ms、实际Engine PID退出已核实，超额171ms<2s，ledger结算未重复，cleanup await stop。该次full及本轮定向均无reported unhandled；这是已测路径通过，不保证所有未覆盖race不存在。

UI独立5项通过：中英1440/1024/800、长路径，主alert无序列化协议；键盘展开技术详情可见REQUEST_TIMEOUT/operationId；主policy-summary无trusted_local/预算JSON且“无系统隔离”保留，展开持久配置原始值仍在。读者不能据这些局部通过忽略R2-02内容区无法点击。

## 全项矩阵

| 项 | 第二轮状态 | 证据/未满足范围 |
| --- | --- | --- |
| F01 | 已测恢复通过、有限规模声明 | 真实桌面reload审批及HostClient新连接通过；权威metadata>3MiB仍显式too-large，不能宣称无限规模恢复 |
| F02 | 已测通过 | 两项目并发身份、来源/作用域与操作ID；完整原身份回归通过 |
| F03 | 局部通过 | 权限/配置继承与t11预算准入回归通过；真实全部batch/无人值守质量未评估 |
| F04 | 局部门禁通过 | 文字证据不能verified、人工accepted_unverified分离；独立性仍是可信调用者声明，不等于外部作者证明 |
| F05 | 部分通过，未完整完成 | 128k/200k真实合成模型成功+不足拒绝、共账main/child/retry、实时停止/收尾通过；Smooth/OAuth摘要/金额cap unsupported，精确实际费用与全派生质量未证明 |
| F06 | 分页修复通过，超页单条UI失败 | 50条完整10页及两次连接正对照；直接API10段全文SHA正确；主/Dock读取失败R2-01 |
| F07 | B已测拒绝通过，A/C未完成 | 不运行profile探针；产品仍backend none/isolated=false；真实Node10107、network not_run、后代5等原限制不因其它修复关闭 |
| F08 | 已测对账/可读反馈通过 | 请求锁/未知/查询无重放、主摘要与技术详情分离，源对象不混用 |
| F09 | 已测取消与生命周期通过 | 等待审批停止、真实PID终止、关闭writer join/异常仍可见；不等于OS隔离进程树验收 |
| F10 | 已测blocked恢复通过 | blocked不能start，审计解除→paused→resume，预算不清零 |
| F11 | 未完成完整协作闭环 | 运行时问答/版本基础通过，但当前标准UI问答被遮挡R2-02；计划配置revision/结构化子任务质量门禁仍未补全 |
| F12 | 真实桌面取消/期限/unknown已测通过 | 前述确定性分支、槽再用、迟到不串、变更对账；无无限规模/所有外部副作用撤销承诺 |
| U01 | 局部改善 | 模型/权限/环境可读分层，但高度占用/内容遮挡使完整可用性未过 |
| U02 | 局部工作流通过 | 稳定Task/Pending/Changes/Verification/Delivery；历史/问答路径阻断未过 |
| U03 | 局部摘要通过 | 技术详情保留且不混主摘要；完整queued/生成/工具/重试阶段、持续剩余额度等原未完成项不自动关闭 |
| U04 | 未通过完整可访问性 | 双语/摘要/局部键盘通过，1440指针遮挡失败；原生125/150%DPI、读屏、全自定义主题仍未验证 |
| U05 | 静态门禁通过，交互未全过 | 根lint零错误、组件分层存在；真实接口/mock不一致与布局回归仍需修复 |

## 命令与版本

唯一独立完整full，没有重复full。最终source/test/dist身份及日志/8个module目录内容纳入 [manifest](../../output/maturity-retest/t21-a035686e-20261026T1046Z/artifact-manifest.json)；完整执行后再标准build，重建的dist另绑定hash。测试运行时使用t20冻结build，根build后的产物不冒充已经跑过另一轮完整桌面验收。

| 命令 | exit | 实测 |
| --- | --- | --- |
| npm run typecheck | 0 | [静态日志](../../output/maturity-retest/t21-a035686e-20261026T1046Z/typecheck-final.log)；build内再次typecheck0 |
| npm run lint | 0 | [最终日志](../../output/maturity-retest/t21-a035686e-20261026T1046Z/lint-final.log)，root392文件零诊断 |
| npm run verify:product | 1 | [完整stdout/stderr](../../output/maturity-retest/t21-a035686e-20261026T1046Z/product-full.log)：210files，205pass/5fail；1150pass/7fail/3原skip；164.11s；0reported unhandled |
| npm run build | 0 | [完整日志](../../output/maturity-retest/t21-a035686e-20261026T1046Z/build.log)，未package、安装或native依赖rebuild |
| 五文件定向准备 | 1 | [日志](../../output/maturity-retest/t21-a035686e-20261026T1046Z/focused-1.log)：28pass/1fail；新增长消息初次未选对会话的fixture问题，后明确standalone来源再验证；不算产品缺陷 |
| 桌面诊断2/3 | 1 | [2](../../output/maturity-retest/t21-a035686e-20261026T1046Z/desktop-2.log)、[3](../../output/maturity-retest/t21-a035686e-20261026T1046Z/desktop-3.log)：正确来源后仍无法真实读取；最终full改为双路径保存alert后严格失败，不用timeout代替行为结论 |
| pointer/scroll探针 | 0 | [日志](../../output/maturity-retest/t21-a035686e-20261026T1046Z/overlap-run2.log)，0仅表示诊断脚本完成；两动作均失败，未记功能通过。初次standalone脚本函数序列化setup错误另存日志，不归责产品 |
| output guard探针 | 0 | [日志](../../output/maturity-retest/t21-a035686e-20261026T1046Z/routing-guard.log)：冻结根、子路径、遍历路径、audit baseline均被拒；安全路径import正对照成功且未写冻结路径 |

三条原skip仍是平台/ABI原限制，不当pass；选择性定向的任何skip不当产品覆盖。全量其它5文件失败的7项均如上列，无删除或改作者用例来造绿。没有把full内部没有reported unhandled改写为“full通过”。

## 视口、边界与保留缺口

本轮独立截图含1440×900/DPR1、1024×768/DPR1.25、800×600/DPR1.5，中英与长路径；这些是浏览器deviceScaleFactor，不是Windows系统DPI。真实Electron在当前系统scaleFactor1运行，读取时Dock开窗自动增长到1820×900，截图为实际尺寸，不假称1440。原生125/150%、读屏、物理IME、净机、签名发布/更新回滚、真实付费模型任务成功率均未做，未使用真实用户凭据或部署。

F07-A/C、F05未支持传输与金额cap、F11完整质量门禁和上述可访问性/发布边界保持未完成。新运行与t4/t20旧failed并存，不撤销证据保全事故；18原件缺失不得算任何一轮原始验证通过。本轮维持产品冻结直到测量结束，已释放计算窗口，等待正式自动repair/verification闭环，不自行修改产品或创建重复任务。
