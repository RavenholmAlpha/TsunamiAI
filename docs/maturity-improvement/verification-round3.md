# 独立验收第三轮

日期2026-10-26，Asia/Shanghai。t24 attempt 4ae33e89-8c30-4152-a78d-16d4425faa5f。**needs_revision，完整产品回归未通过。** 本轮确认上一轮R2-01–04已测修复，但实际执行大消息“编辑为新分支”仍导致渲染器在测试时限内失去响应。不能退回只断言按钮enabled。

## 范围与版本

依 [需求合同](REQUIREMENTS.zh-CN.md)、[矩阵](VERIFICATION.zh-CN.md)、[上一轮失败](verification-round2.md) 和 [t23交接](../../output/quality-repair-round3/t23-retry-handoff.md) 独立执行。已读取正式amend后的四个Verify：typecheck、lint、build、完整verify:product。先独立build，再唯一完整full；不以作者9文件76pass代替本轮。

新root：[t24基线](../../output/maturity-retest/t24-4ae33e89-20261026T1224Z/baseline/identities.json)。已旁存原t4历史/desktop/UI字节及本轮开始的活动测试/路由版，原t21 failed/report/source身份和147项manifest保留。t24只增强自有 [desktop测试](../../tests/independent-maturity-desktop.test.ts) 的真实分支动作与有界诊断，不改产品、作者断言、mock、native依赖、系统隔离策略或DPI，不调用真实凭据/付费模型/部署。

[full之前的source/dist/test哈希](../../output/maturity-retest/t24-4ae33e89-20261026T1224Z/source-and-dist-before-full.json) 与 [诊断后身份](../../output/maturity-retest/t24-4ae33e89-20261026T1224Z/source-after-diagnostics.json) 分别绑定不同QA源码时点：产品source/dist无变化，只有QA desktop诊断观察与格式化变化；诊断后没有重复full，不冒充该源码又全量通过。所有新输出独占随机目录，含9个module路径，见 [目录清单](../../output/maturity-retest/t24-4ae33e89-20261026T1224Z/module-directories.json)。

## 新发现 R3-01（高）

### 实际分支动作不能完成用户闭环

在真实Electron、contextIsolation+sandbox preload、HostClient、RuntimeHost、SQLite、专用临时dataDir中读取同一条595018字节汉字/emoji消息。主聊天和Dock均经10段API取得完整原文，SHA-256=758c50d082a15b301066a4dc62b7db597539c5c35b8c54b8d659cc007b8a8b86；Copy写入值逐字等于原文、marker不进入复制。点击前读成功证据 [JSON](../../output/quality-repair-round2/independent-evidence/2026-10-26T12-32-34-801Z-44936-1713f8bb-0af3-4797-9686-d0f5b7b97cd0/desktop-long-before-branch.json)、[截图](../../output/quality-repair-round2/independent-evidence/2026-10-26T12-32-34-801Z-44936-1713f8bb-0af3-4797-9686-d0f5b7b97cd0/desktop-long-before-branch.png)。这是实修R2-01的正对照，不因后续分支失败改称读取失败。

此前独立测试只检查分支按钮启用；本轮增强为真实点击、Host创建一个fork、输入框拿到完整原文。唯一full中click在performing click阶段超时；后续同窗口cancel/DPI查询也timeout。保持原始3fail，但后两项是同一受影响窗口的级联/未完成，**不重复计为两个独立产品缺陷**。

为排除“只是滚入/指针”或“backend没有提交”的猜测，full之后只做有界诊断，不再full。测试侧capture listener输出DOM click性能标记；backend spy只观察forkSession，不延迟/吞执行；独立Node HostClient不依赖page.evaluate。最终 [分支响应证据](../../output/quality-repair-round2/independent-evidence/2026-10-26T12-32-34-801Z-44936-1713f8bb-0af3-4797-9686-d0f5b7b97cd0/desktop-branch-responsiveness.json) 显示：

- DOM点击确实dispatch，console标记 __T24_BRANCH_DISPATCH；最终诊断click返回无错误，不是稳定的hit-test失败。
- forkSession准入并结算，operationId **94efd28b-fb7e-4704-a2d8-d2dbe0ca43c7**；同一次调用返回一个新session，session总数3→4，原文本还未由测试确认进入Composer。
- renderer heartbeat在1500ms上界内没有响应，完整输入框原文也无法验证；Electron main heartbeat正常，独立Node HostClient hostStatus=ready，Store仍open。
- backend生成fork不等于渲染器已完成导航/草稿。不能将branchComposerExact=false解释为已证明截断，实际是页面无法在界限内提供可读值；没有证据证明永久死锁/崩溃或精确根因。

复现场景是本产品支持的 **session固定视图（standalone=1）**：QA用该入口确保读取的是source B，不是上一测试的另一会话。本轮没有正常未固定窗口分支正对照，因此不外推所有窗口/所有长度都必挂。源码 [branchFromMessage](../../src/renderer/App.tsx#L1757) 在fork后refresh/setSelectedSession/setInput，提供调查入口，**不预设textarea、Markdown或某个parser就是根因**。后续正式repair应定位实际UI任务/状态/草稿交接，并保留同体积原文及短消息/普通与固定视图对照。不得缩短输入、强制绕过交互、只测enabled、清空内容或吞失败换绿。

## 上轮问题的独立复验

| 原项 | 本轮结果 | 证据 |
| --- | --- | --- |
| R2-01总长/段长语义 | 已测修复 | 真实API每段utf8Bytes总长595018，next-offset等于UTF8实段长度；主/Dock准确全文SHA、Copy精确原值。分支继续动作另列R3-01 |
| R2-02历史/问答遮挡 | 已测修复 | [独立pointer探针](../../output/maturity-retest/t24-4ae33e89-20261026T1224Z/pointer-probe-run1/evidence.json)：1440×900、1024×768、800×600长策略各历史/问答，共6例均普通pointer命中目标并动作成功；问答Space键也成功；rect/hit/scroll数据、6截图保留，无force-click |
| R2-03Store非有限eventLimit | 已测修复 | 完整回归snapshot-replay-budget通过：NaN/±Infinity回退500、有限边界可控、非法afterSequence明确参数错误，不再SQLite内部datatype mismatch |
| R2-04三旧测试维护 | 已测通过 | 主策略翻译可读+展开原始固定值、错误safe banner+展开技术原因且草稿保留、schema有效真正>4MiB getOperation拒绝后host健康；三条作者测试全量实际通过，未由QA删skip |

pointer探针历史1440目标现在y659.94且elementFromPoint=BUTTON，policy自身scroll/height受约束，conversation内容有真实可用高度；其它五例详见JSON，不能用截图干净替代实际交互。主/Dock新reader保护字段仍保留身份、expected SHA、总字节、连续游标、段编码/上限、EOF和全文digest，作者mock与实际API现同语义。

## 全量与命令

| 命令 | exit | 实测结果 |
| --- | --- | --- |
| npm run typecheck | 0 | [构建前](../../output/maturity-retest/t24-4ae33e89-20261026T1224Z/typecheck.log)、[最终QA诊断编译](../../output/maturity-retest/t24-4ae33e89-20261026T1224Z/typecheck-diagnostic-final.log)；build内亦通过 |
| npm run lint | 0 | [full前](../../output/maturity-retest/t24-4ae33e89-20261026T1224Z/lint-final.log)、[最终](../../output/maturity-retest/t24-4ae33e89-20261026T1224Z/lint-final-clean.log)：394文件零诊断。中间诊断表达式有1条自有format错误，scope-only重排后重跑0，非产品缺陷 |
| npm run build | 0 | [日志](../../output/maturity-retest/t24-4ae33e89-20261026T1224Z/build.log)，实际job573在20:23:42.548–20:24:37.056+08；未package/install/native rebuild |
| npm run verify:product | **1** | [唯一full完整stdout/stderr](../../output/maturity-retest/t24-4ae33e89-20261026T1224Z/product-full.log)：211files，210pass/1fail；1158pass/3fail/3原skip，1164总；216.38s，0reported unhandled。job576实际20:25:30.410–20:29:08.214+08 |
| 三视口独立pointer/keyboard probe | 0 | [日志](../../output/maturity-retest/t24-4ae33e89-20261026T1224Z/pointer-probe.log)，6例正常pointer，3个问答键盘正对照；不是实际OS-DPI验证 |
| full后分支诊断（2个有界阶段） | 1 / 1 | [首阶段](../../output/maturity-retest/t24-4ae33e89-20261026T1224Z/branch-diagnostic.log)、[最终阶段](../../output/maturity-retest/t24-4ae33e89-20261026T1224Z/branch-diagnostic-bounded.log)：均2pass/1fail/2按选择器未运行；不计额外full、不把选择性skip算pass。先发现未取到输入值，最后补齐click/backend/main/external健康证据后停止诊断 |

完整full的3失败原样保留：大正文分支用户闭环、其后同窗取消超时、同窗DPI查询超时。后两者本轮在该QA文件中未完成；另一个独立source-built desktop-request-cancellation文件4项及生命周期5项在**同一次完整full**通过，能证明其隔离路径，不洗掉同窗级联失败。其它210文件通过，0reported unhandled不是退出0，未重复full来挑最好结果。

QA改动严格分层：本轮先增强实际branch动作（完整full时版本hash已保存）；之后有界诊断只加观察、错误记录和准确fail，不改要求或产品。差异 [QA分支与诊断diff](../../output/maturity-retest/t24-4ae33e89-20261026T1224Z/qa-branch-assertion-and-diagnostics.diff)，测试原文/前一轮字节在本轮baseline。读取调用和数据都为合成临时内容，不运行真实shell或模型。

## F01–F12、U01–U05

所有“通过”只限下列已测路径，不能据此宣布未支持能力完成。

| 项 | 本轮状态 | 实证与未满足边界 |
| --- | --- | --- |
| F01 | 已测恢复通过 | 跨项目pending权威快照/订阅、HostClient重连及真实Electron reload拒绝正确来源通过；metadata>3MiB显式too-large仍为已披露有限上限，不宣称无限规模 |
| F02 | 已测通过 | 主/子代理事件身份、项目/会话/run/cwd与审批作用域、切换/并发原回归通过 |
| F03 | 已测继承通过/总体质量有限 | ask不提升、调度/批量配置持久和预算等原回归通过；未进行真实模型下全调度/子代理任务质量评估 |
| F04 | 已测质量门禁通过 | 文字证据不能verified、结构化退出码/版本/digest与人工未验证接受分离；review独立性仍可信调用者声明，非真实外部作者证明 |
| F05 | 部分通过，完整项未完成 | 128k/200k不足早拒绝+配置后真实合成Engine成功、main/child/retry账本、5s连续流实际停止<2s超额、writer drain通过；Goal Smooth/OAuth、金额硬cap未支持，实际成本/摘要归因全链缺口保留 |
| F06 | 页/内容读取通过，分支闭环失败 | 原50×100k完整稳定分页、limit1正文、两次新连接权威状态通过；595018字节主/Dock真实多段全文与Copy通过；继续branch R3-01失败 |
| F07 | B拒绝通过；A/C未完成 | 产品backend none、不可用隔离在启动前拒绝仍测通过；未运行native profile/载荷，不把Node10107/network not_run/后代5缺口说通过 |
| F08 | 已测通过 | unknown锁定/对账无重放、操作ID幂等、双语safe摘要与可展开技术原因通过 |
| F09 | 已测停止及收尾通过 | 等待审批停止、实时预算停止/实际PID退出、重复stop与主/子/准备阶段writer join、异常可见通过；无OS隔离树保证 |
| F10 | 已测恢复通过 | blocked不能start、解除审计→paused→resume、预算不清零回归通过 |
| F11 | 基础问答/版本计划通过，完整合同未完成 | 同full实际pointer问答与编辑批准版本通过；结构化任务acceptance/verify/独立质量门禁、计划绑定配置revision等未支持项未关闭 |
| F12 | 独立隔离路径通过；受卡窗路径未完成 | pre-aborted与准入后取消/槽/迟到/unknown/32请求容量独立文件通过；同卡窗口取消超时是R3-01级联，不能算该场景恢复通过 |
| U01 | 局部通过 | 技术上下文渐进披露、策略可读分层；大消息编辑为分支后的可用性失败 |
| U02 | 局部工作流通过 | 导航/来源/历史/问答普通动作通过；branch→编辑→发送工作路径仍中断 |
| U03 | 局部通过/未完 | queued/生成/工具/重试细分与持续剩余额度的原完整合同仍需评估，不能因错误摘要改善关闭；R3-01当前无可见恢复证据 |
| U04 | 已测双语/局部键盘与pointer通过，完整可访问性未完 | 3视口正常pointer+问答键盘、中英safe技术详情、默认主题局部对比度通过；OS125/150%、读屏、全主题、物理IME仍未验证 |
| U05 | 静态组件质量通过，完整交互未过 | 根lint394零诊断、组件层次/分段校验一致；真实branch后响应性问题阻断完整可用性验收 |

本轮没有新写实现，不自批修复。三轮均如实保留不同版本结论，修复后另行正式repair/verification；不另造重复任务。

## 历史保全与当前缺口

[t22审计](../../output/evidence-integrity-audit/REPORT.md) 及其终态补充继续适用：18份t4输出旧原字节不可恢复；原manifest/report/关键失败日志仍匹配；9份同hash旧源码不是输出恢复。作者转发的pwsh431原始毫秒1793008737104–1793008770853正确换算17:58:57.104–17:59:30.853+08，与旧FSmtime相容，解除先前算时疑点，但我无跨session直接job读取权，不称旧精确运行时点独立取得。不把旧同名新文件当t4原证据。

本轮 [87项冻结路径前后哈希](../../output/maturity-retest/t24-4ae33e89-20261026T1224Z/frozen-after.json) 全不变；t21原manifest中的99项output逐份仍匹配原hash。t4/t20旧failed、t21 failed/source/dist/147manifest和t22旁存未改写。新模块目录中的文件名含round2只是活跃独立测试兼容命名，**路径是本轮新随机run，不是回写旧run**，全部纳入本轮新manifest。

没有实际改WindowsDPI：浏览器1440×900/DPR1、1024×768/DPR1.25、800×600/DPR1.5等为等效；真实Electron本机scaleFactor1，Dock展开窗口实际1820×900。full最后DPI独立查询受卡未完成，不能拿旧json当本次实测成功。真实模型任务成功率、误成功率/费用、净机安装、签名发布/更新回滚、真正受限Engine/broker/导出仍未完成，未计产品成熟。所有后台job已收集、计算窗口已释放。
