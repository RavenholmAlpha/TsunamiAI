# 独立成熟度验收报告

日期：2026-10-26，Asia/Shanghai。任务 t4，当前 attempt：5b421151-0c8e-471c-8a62-f15eae11a318。**结论：needs_revision，集成验收未通过，不得宣称全量修复完成。** 本报告完成的是独立验证，不代表产品、隔离或发布通过。

基准为 [需求合同](REQUIREMENTS.zh-CN.md) 与 [验证矩阵](VERIFICATION.zh-CN.md)。已消费 t2/t3/t11 交接；t9失败交接和t13生命周期诊断作为待核实材料。未修改产品实现、既有测试、原生隔离报告、系统DPI/ACL/防火墙/注册表、用户数据或凭据；未安装/重建依赖、调用付费模型、部署或发布。新增仅为独立测试/fixture与本专属证据。标准build正常更新dist/vault生成物，不等于改产品源代码。

## 高优先级问题

### IV01 桌面请求取消不能跨 contextBridge 使用

位置：[preload:11](../../src/desktop/preload.ts#L11)。真实路径：构建后的 main → sandboxed preload/contextBridge → HostClient → 本轮临时 RuntimeHost → SQLite。不是浏览器mock或DSH GUI。

[独立桌面测试](../../tests/independent-maturity-desktop.test.ts) 从renderer调用 request(runtimeStats, {}, {signal:new AbortController().signal})，期望REQUEST_CANCELLED；实际为 Error: options.signal?.addEventListener is not a function。独立同配置bridge探针显示输入在另一world变为 Object、keys=[]、add/removeEventListener 均undefined；[原始结果](../../output/maturity-independent/desktop-cancel.json)。失败发生在main接到该请求之前，后端received=0/completed=0，随后10次hostStatus均成功：本例未观察到槽泄漏或晚到重复副作用，但**不证明真正取消后的槽释放**，因为取消请求根本没走到HostClient。无signal的40ms超时/迟到结果对账经真实链路成功，副作用计数1，见 [未知结果](../../output/maturity-independent/desktop-unknown.json)。

修复要求：在renderer所属world监听signal，跨bridge传可序列化requestId和显式取消消息，或提供同等真实可用API；保留本回归，补真正送达后取消、释放槽、迟到响应无误匹配和变更操作unknown对账。不能把异常文案改成REQUEST_CANCELLED伪装实现。

### IV02 历史页与连接握手都可能超过4MiB，用户无恢复入口

[独立运行时测试](../../tests/independent-maturity-runtime.test.ts) 生成50条各100000字节加短前缀的合法消息，无单条超过4MiB。分为两个实例：

- 已连接时，默认limit50页失败，明确抛出 Host response exceeds the 4 MiB IPC response limit；同一连接limit1能完整读回100k以上文本，证明数据存在且单条合法。[页正负对照](../../output/maturity-independent/history-byte-recovery.json)。
- 新HostClient即使请求limit1，也必须先 [snapshot握手](../../src/desktop/host-client.ts#L201)。全局messages/events使snapshot超限，连续两次均约28ms内明确失败；socket已清理、pending=0，不是无限启动中，但每次重连都会再失败，limit1无法绕过前置握手。[握手证据](../../output/maturity-independent/handshake-byte-recovery.json)。插入大消息前同客户端初始小snapshot握手成功，是连接正对照。

[useSessionHistory:39](../../src/renderer/useSessionHistory.ts#L39) 初始与retry/reload均固定limit50，没有用户可达的降页大小/分块内容路径；主聊天和Dock共用此hook。显示错误而非空会话是进步，但用户无法恢复读历史，新连接可能连工作台基础状态也拿不到。

修复要求：让握手/列表快照独立于大消息正文，按字节预算分页并提供内容补载/可恢复游标，维护消息完整性；不能只提高上限、静默截断或要求用户改数据库。

### IV03 取消终态不等于后台写入完全结束，关闭后晚写SQLite

本轮 [补充日志:68](../../output/maturity-independent/supplement-final.log#L68) 独立捕获 unhandled rejection：database connection is not open，Store.updateRun:1128 ← agent-engine:296。15个断言13通过/2失败之外另有1个unhandled，exit1。时间线：真实Engine持续流首响应约0.8s；5s预算后发布cancelled并终止Engine进程（process.kill(pid,0)确认不存活）；测试cleanup await host.stop；后续异步链仍调用Store，runner在下一测试期间报告拒绝。**runner所列“最后测试名称”不是根因证明**；实际堆栈/关闭顺序与 [t13诊断](../../output/runtime-lifecycle-diagnosis/diagnosis.md) 相符。

本轮完整全量没有捕获此竞态，不能抹去本补充运行及t9两次exit1证据。独立 [真实取消测量](../../output/maturity-independent/real-cancellation.json) 显示5s预算约5.1s结束、超出小于2s，证明单次进程终止时间满足门槛，不证明Host.stop已join所有finalizer。需由正式repair实现生命周期所有权/结算屏障，覆盖并发abort、主/子/恢复run、budget回调和proxy写账；不能捕获并吞掉DB错误或增加sleep伪造通过。

### IV04 用户摘要仍暴露协议错误、内部策略枚举与JSON

[独立UI测试](../../tests/independent-maturity-ui.test.ts) 确认unknown审批会禁用再次批准并提供可键盘聚焦的查询，查询后不重放；但主alert直接含 Error:[TSUNAMI_REQUEST:{...}]，见 [1024截图](../../output/maturity-independent/ui-protocol-1024.png) 和 [DOM文本](../../output/maturity-independent/ui-protocol-summary.json)。来源detail可以展开，但错误协议本身未放在折叠技术详情。

[ExecutionPolicyBar:51](../../src/renderer/ExecutionPolicyBar.tsx#L51) 主摘要直出ask/trusted_local/project及预算JSON；长路径在1440、1024、800 CSS视口中占据主区并与下次设置同层，缺中英可读标签和稳定的信息层级。见 [1440布局](../../output/maturity-independent/layout-1440.png)、[1024布局](../../output/maturity-independent/layout-1024.png)、[800压力布局](../../output/maturity-independent/layout-800.png) 及对应JSON。实测document.scrollWidth未超视口、顶部停止和审批关键动作在屏内，**不声称按钮横向溢出**；800×600长路径压力场景的Composer不在首屏，是额外可用性风险。实际策略栏为13px，本轮不凭截图断言对比度失败。

修复要求：保留完整技术数据到可展开详情；主摘要用双语状态、模型、明确权限/环境名称及数值预算，路径可截显但完整可达；当前运行与下次配置应分层可扫描。unknown/错误仍须准确，不能隐藏重要风险来让截图干净。

## F01–F12、U01–U05 逐项判定

“局部通过/未通过”均不是该整项完成；下列不遗漏审查项。完整命令包含已有功能回归，独立新增测试对关键行为另行实测。

| 项 | 本轮判定 | 实际证据与剩余边界 |
| --- | --- | --- |
| F01 | 正常规模恢复通过，规模边界未通过 | HostClient真实重连恢复两个项目pending、独立于事件窗口；真实桌面reload恢复后拒绝正确来源，见[桌面截图](../../output/maturity-independent/desktop-approval-recovered.png)。大snapshot握手失败IV02使全范围恢复不能关闭。 |
| F02 | 已测身份路径通过 | 两项目同名会话并发审批、数据库项目/会话/run一致，UI来源可展开；全量含approval-event-identity子代理身份测试通过。不把缺失legacy身份猜成当前项目。 |
| F03 | 已测继承/配置合同局部通过 | 全量execution-config、schedule/子代理权限回归通过；t11上下文准入独立正负验证通过。未另独立执行全套真实batch/调度/嵌套子代理任务质量评估，不能把配置数据存在当实际全部工具闭环。 |
| F04 | 文字证据拒绝/人工未验证接受通过；独立审查有信任边界 | 独立completeGoal文字证据拒绝，显式人工接受标accepted_unverified；运行时事件/digest门禁的既有用例全量通过。review.independent是可信桌面调用者声明，不是证明真实不同作者；不得自动把自报独立当外部评估完成。 |
| F05 | 局部通过，整体未完成 | 128k/200k默认100000拒绝且无上游请求；显式增加到足够tokens后真实Engine各成功一次。5s连续流进程退出超额<2s；main/child/retry实际代理请求共账且无重复。摘要Smooth/OAuth仍unsupported、金额cap unsupported，保守context+output记账不等于实际token退款/精确成本；未独立证明所有真实子代理/重试/摘要全链路。另生命周期IV03未通过。 |
| F06 | 正常历史通过，字节边界未通过 | 旧会话123条在他项目521条噪声后分29页完整读取，110终态未挤出活跃运行；IV02两实例明确未通过。 |
| F07 | B拒绝路径通过；A/C未完成 | 实际Engine isolated返回unavailable、agentDir未准备，无目标执行；未运行争用profile探针。只读核验t9原始日志/哈希：Node WSA10107、WinSock catalog访问5、合法后代启动5，网络not_run，不能算网络拒绝成功；详见下节。 |
| F08 | 请求反馈/未知对账功能通过；用户错误摘要未通过 | 独立UI重载+未知锁+查询后一次resolve，真实桌面commit后超时再getOperation返回成功、计数1。错误协议直出违反U03/U04，见IV04。 |
| F09 | 停止入口及单次实时终止通过，完整收尾未通过 | 审批期间当前和来源停止入口均存在，跨项目runId断言、真实Engine取消与进程退出通过；Host.stop quiescence仍有IV03。 |
| F10 | 已测blocked恢复通过 | blocked不能start，resolveBlockers有actor/reason转paused，再resume，未清预算；全量Goal状态/配置约束回归通过。 |
| F11 | 问答/计划版本基础通过；完整协作合同未完成 | 独立multiselect校验、一次回答、计划编辑旧版本失效/从Store重建通过；原测试未知方法明确取消通过。当前PlanVersion主要是text+digest，没有执行配置revision/结构化步骤与验收；AgentTaskSpec/normalizeTaskSpecs未交付objective/inScope/acceptance/verify质量门禁。计划准备失败需重新提案批准，安全上不复用但尚非完善恢复体验。 |
| F12 | 期限/未知对账通过，桌面取消未通过 | 真实Electron40ms超时成功对账、槽未阻塞后续health；AbortSignal跨bridge失败IV01，不能用Node-only取消测试替代桌面。 |
| U01 | 局部通过 | native/smooth从主说明卡收敛、模型/权限/模式主区可见；真实桌面已有项目时空态仍提示“选择项目”，不是完全按缺项提示；长策略栏仍抢主区。 |
| U02 | 基础工作流通过，完整任务路径未全部验收 | Task/Pending/Changes/Verification/Delivery导航出现、来源跳转/工具区可达；独立截图保留上下文。全套用户任务质量流程与所有重复入口消歧未证实，不以按钮名称证明完整工作路径。 |
| U03 | 未通过完整状态合同 | waiting已限定来源，停止不消失；[App:4888](../../src/renderer/App.tsx#L4888) queued仍映射running，主状态栏未完整区分生成/工具/重试等及稳定剩余额度。IV04协议摘要未通过。 |
| U04 | 未通过完整双语/可访问性验收 | 双语截图与查询按钮键盘焦点通过；关键动作几何可达。内部枚举/JSON未映射，OS125/150%与读屏未实测，自定义主题对比度未全测；不能由局部默认主题或浏览器DPR代替。 |
| U05 | 局部组件化通过，整体质量门禁未通过 | 审批、策略、工作流、历史hook已拆组件；关键分散状态仍有IV01/IV04，全部lint未通过。没有无目的重构，也不以大文件行数作为失败理由。 |

## 原生隔离独立核实与边界

只读解析 [native-run.jsonl](../../output/maturity-improvement/isolation/native-run.jsonl)、[metadata](../../output/maturity-improvement/isolation/native-run-metadata.json)、[handoff](isolation-handoff.md) 和 [manifest](../../output/maturity-improvement/isolation/artifact-manifest.json)。本轮没有执行原生helper、创建profile或改变测试ACL，不把文件解析冒充独立OS重跑。[本轮分类结果](../../output/maturity-independent/native-evidence-independent.json)。

日志中真实合法文件读/工作目录写、哨兵未变、外部假秘密/IPC拒绝有局部正负对照；Node stderr十六进制可解为WSAStartup:(10107)，catalog KEY_READ错误5，TCP/UDP4/6均not_run；合法后代explicit LPAC create错误5(expected0)。Job终止记录liveDescendant=false且descendant.cancel.not-tested，不能证明合法子孙树可用和取消。metadata exit1。helper最终SHA-256=3ADA1AD30491607CBA5EE8687CA8AC903F239A72997F47554F05AFB2DD4AE927，本轮只验证工件身份不运行它。

F07-A：部分原型，不是产品后端，Engine/broker/导出缺失。F07-B：产品启动前拒绝的独立负向测试通过。F07-C：真实Node/网络/合法后代/Engine全链未通过。没有新增registryRead、系统ACL或宽授权换取通过；不得以fail-closed/风险文案关闭A/C。

## 桌面、视口与测试边界

[桌面fixture](../../tests/independent-maturity-desktop.fixture.cjs) 只设置本次临时userData/sessionData，import实际构建main；真实preload、HostClient、SQLite均执行，RuntimeHost在测试进程中运行，仅在发起审批和commit后延迟响应位置注入。审批动作不执行真实shell。独立 [bridge探针](../../tests/independent-maturity-bridge-probe.fixture.cjs) 用于解释值形状，不替代产品preload路径的失败结果。

独立浏览器截图：1440×900/DPR1、1024×768/DPR1.25、800×600/DPR1.5，覆盖中英文和长路径。这里是CSS viewport+deviceScaleFactor，**不是系统125%/150%DPI**；800压力图物理像素为1200×900。真实Electron [当前DPI](../../output/maturity-independent/desktop-dpi.json)：显示器2560×1440，scaleFactor1，窗口1440×900/DPR1。未改变Windows系统缩放。实际读屏、物理IME、全部自定义主题、净机安装、真实多窗口断网/重启组合未完成。桌面reload与HostClient重连已覆盖，不声称所有故障注入全覆盖。

旧schema由独立临时DB移除新增列构造；在DDL迁移中途注入异常，再重试并重新打开Store，旧消息/项目关联、foreign_key_check和integrity_check通过。DDL确有部分先提交，但本例可幂等恢复，**没有证据证明数据丢失，不仅因未包单一transaction判缺陷**；真实历史用户DB备份/磁盘断电故障未测试。operation首次返回对象、重复返回operation wrapper已记录，getOperation.result保持原对象、实际UI查询正确且无副作用重复；本轮不因shape不同单独定为产品缺陷，原调用者若盲重试仍需明确API文档/消费者规范。

## 命令与实际结果

所有计算窗口先交由t9、再t13，得到释放确认后本轮串行执行；没有同时改native产物或package/scripts。全部后台job已收集，无遗留进程任务。完整结果不可由通过计数替代exit。

| 命令/阶段 | exit | 通过/失败/跳过与证据 |
| --- | --- | --- |
| npm run typecheck（最终） | 0 | [日志](../../output/maturity-independent/typecheck-final.log)。初次仅我方env类型错误exit2，修正自有测试后通过，不算产品缺陷。 |
| npm run lint | 1 | 首次378文件/53错误；完整明细最终379文件/52错误、0warning、无未打印诊断。见[归属与逐文件规则](../../output/maturity-independent/lint-attribution.md)、[完整JSON](../../output/maturity-independent/lint-details.json)、[原始日志](../../output/maturity-independent/lint.log)。两次文件数/错误数差额未保存逐诊断对照，不能仅凭数量归因；最终52项无t4独立文件诊断。 |
| npm run verify:product（独立全量） | 1 | [完整日志](../../output/maturity-independent/product-full.log)：204files，201pass/3fail；1114pass/6fail/3原跳过，1123总；155.86s；无该次unhandled。6fail=桌面取消1、UI摘要4、历史1。 |
| 独立首次定向3文件 | 1 | [首次日志](../../output/maturity-independent/focused-first.log)：20条12pass/8fail；其中2fail为我方mkdir次序及其后继错误。修正夹具后真实desktop为3pass/1fail，见[桌面最终](../../output/maturity-independent/desktop-final.log)，未归责产品。 |
| 补充runtime+desktop定向 | 1 | [补充最终](../../output/maturity-independent/supplement-final.log)：15条13pass/2fail，另1unhandled database-closed；加入bridge形状/10次health证据，未改产品。 |
| 历史边界精确正负对照 -t default history page | 1 | [最终日志](../../output/maturity-independent/history-final.log)：1fail/10因选择器跳过（不是平台pass）；limit1成功与新握手失败分别记录。全量后仅补强此独立测试证据，不改产品行为。 |
| npm run build | 0 | [日志](../../output/maturity-independent/build.log)，标准构建，未package/安装/重建native依赖。 |
| npm run verify:built-host | 0 | [日志](../../output/maturity-independent/built-host.log)，编译Host重启恢复通过。 |
| node node_modules/tsx/dist/cli.mjs tests/compiled-host-smoke.ts | 0 | [日志](../../output/maturity-independent/compiled-host.log)，真实编译Electron Host/IPC/合成凭据OS存储通过，不是发布验收。 |

lint逐文件/规则已完整分类；可确定本轮新增项按交接标记，任务开始就dirty的文件不把全部既有修改归责t2/t3/t11；未保存逐提交lint基线的差额标未知。未全目录格式化任何产品或他人测试。最初一次cmd捕获路径转义生成的空临时文件已核对绝对路径并只删除本次文件；UTF16生成日志机械转UTF8便于读取，不改测试结果。

## 验收与后续

本轮完成了逐项证据登记，但产品门禁失败。需独立审查后正式分配repair：IV01跨bridge取消、IV02字节有界握手/历史恢复、IV03生命周期join、IV04摘要双语/层级与U03阶段，并修复可归属lint。保留现有失败测试，不通过改预期、吞异常、削弱权限/上限或删用例换绿。F11/F05不完整合同及F07-A/C另列未完成，不由其它测试通过抵消。

真实模型任务成功率/误成功率、人工介入和费用、净机安装、签名发布、更新与回滚、本轮未验证OS隔离均未完成；本地合成模型/夹具测试不代表产品成熟。稳定窗口已释放，供正式审查/修复安排；本任务未自行修改任何产品实现。
