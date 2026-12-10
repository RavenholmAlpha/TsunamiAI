# 独立验证矩阵与安全执行边界

日期：2026-10-26。关联：[行为与接口合同](REQUIREMENTS.zh-CN.md)。本文定义测试，不声称已运行产品验收。每条结果须记录版本/diff摘要、命令、退出码、通过/失败/跳过数、日志/截图、机器与限制。跳过不能算通过，作者自测不能替代独立审查。

## Windows 隔离调查

本任务仅执行无配置变更的本机探测，未执行逃逸载荷、启用功能、安装环境、提权或部署。未访问凭据。下表是本机观察，不推导所有 Windows 都不可隔离。

| 探测 | 实际结果（2026-10-26） | 能证明与不能证明 |
| --- | --- | --- |
| Get-CimInstance Win32_OperatingSystem | Microsoft Windows 10 专业版，10.0.19045，64-bit | OS 版本；不证明安全更新状态或后端兼容 |
| Get-CimInstance Win32_ComputerSystem | HypervisorPresent=true | 虚拟化层存在；不证明可创建可用沙箱 |
| Get-Service vmcompute,hns,vmms | hns 与 vmcompute Running；未返回 vmms | 部分计算/网络服务运行；不能证明容器/Hyper-V VM 可用 |
| Test-Path C:/Windows/System32/WindowsSandbox.exe | false | 标准路径无启动器；未证明系统已启用 Windows Sandbox |
| Test-Path C:/Windows/System32/wsl.exe 与 hcsdiag.exe | 均 true | 二进制存在；不证明 WSL 分发/容器镜像可用或受限 |
| wsl.exe --status | 退出1，无有效状态输出 | 探测失败；不能报告 WSL 环境已可用 |
| dism.exe /Online /Get-FeatureInfo /FeatureName:Containers-DisposableClientVM | 退出1，Error 740，需要管理员 | 功能状态未能确认；不提权重试，不把拒绝写成“功能禁用” |
| whoami /groups | Medium Mandatory Level；Administrators 为 deny-only | 当前非提升令牌；不代表已处在产品隔离内 |

探测中的一次路径表达式错误已用固定只读路径重新检查；错误输出不作为能力结论。可复现探测命令：

~~~powershell
Get-CimInstance Win32_OperatingSystem | Select-Object Caption,Version,BuildNumber,OSArchitecture
(Get-CimInstance Win32_ComputerSystem).HypervisorPresent
Get-Service vmcompute,hns,vmms -ErrorAction SilentlyContinue
Test-Path 'C:/Windows/System32/WindowsSandbox.exe'
Test-Path 'C:/Windows/System32/wsl.exe'
Test-Path 'C:/Windows/System32/hcsdiag.exe'
wsl.exe --status
dism.exe /Online /Get-FeatureInfo /FeatureName:Containers-DisposableClientVM
whoami /groups
~~~

### 后端选择与威胁模型

假设不可信模型输出、仓库脚本、依赖安装脚本、解释器和其后代可主动尝试读写用户文件、获取秘密、联网外传和逃出进程树。可信计算基包括 Windows 内核/隔离服务、经审查启动器、Host 与窄能力 broker；不声称防御内核零日、管理员恶意操作、硬件侧信道。被批准导出的产物仍需验证，不因来自沙箱就可信。

受限模式默认：仅专用临时工作副本可写；输入按声明只读，Host 数据目录、用户目录、其它项目和凭据不可读写；默认禁网，允许时按目的地址/端口/协议声明且禁止宿主/元数据/本机服务绕路；不继承 Host token、用户凭据、可滥用句柄、named-pipe/IPC 访问；所有后代同一限制，禁止提升、脱离 job 或跨边界代理执行。资源受 job/VM 限制；取消杀死全树；导出只允许白名单文件，校验路径、大小、重解析点/符号链接及版本，不执行自动钩子。需要模型联网时由可信 broker 提供单一经验证 provider 请求，不把完整网络/凭据交给工具进程。

候选方案不是已选实现：

| 方案 | 适用性与必要工作 | 本机状态 |
| --- | --- | --- |
| Windows Sandbox / Hyper-V 隔离 VM | VM 边界，禁网络/剪贴板/设备重定向，最少只读映射与受控导出；需构建 Engine 运行、取消和 broker 通道并验证 | Sandbox 启动器未发现，功能状态未确认；不能当前端到端验收 |
| HCS / Hyper-V 隔离容器 | 需要兼容镜像、可信启动器、网络/挂载/生命周期策略；服务存在不是容器可用证明 | hcsdiag/服务存在，未创建或验证容器 |
| AppContainer + restricted token + Job Object | 可能不需管理员，但必须实现原生启动/ACL/capability/句柄处理；restricted token 或 Job 单独不能限制所有网络和文件；Engine 兼容性须验证 | 未见仓库后端，未证明可行；可在独立临时环境做无凭据原型，不能先宣称隔离 |
| WSL 普通分发 / cwd / worktree / Node VM / 环境过滤 | 默认 WSL 可访问 Windows 盘/互操作/网络，不是此威胁模型的边界；这些只能算辅助机制 | WSL 状态失败；其它应用层机制已有，但不能满足 F07 |

不得自行启用功能、安装镜像/分发或提权。需要外部准备时向 captain 报告前置条件，由授权流程安排。其它 F/U 项可独立实现和验证，不被机器安装条件阻断。

### F07 三个独立交付门禁

| 子项 | 必须交付 | 通过证据 | 当前需求阶段结论 |
| --- | --- | --- | --- |
| F07-A 真隔离后端/适配 | 真实 OS 启动与策略强制，Engine/工具/子代理路由，broker 与生命周期，模式与权限分离 | 实现 diff、独立安全审查、后端单测及真实启动记录；只有接口/占位实现不通过 | 未实现/未验证，本任务未改实现 |
| F07-B 能力探测与 fail-closed | 版本化 capability + policyHash + 探测失败原因；不可用时启动前拒绝 isolated；trusted_local 另行明确选择 | 不可用/崩溃/策略不支持注入，无目标进程；UI 不静默降级 | 机器探测完成；产品 fail-closed 待实现验收 |
| F07-C 隔离环境端到端 | 在具备候选后端的真实环境运行 T07 正负对照，存 OS 层证据，覆盖实际打包产物 | 文件/网络/进程/后代/IPC/取消/导出均通过，后端及 OS 版本绑定 | 未满足，当前环境无已证明可用后端，必须保留未完成 |

A/B 可有局部完成记录，但 F07 整项只有 A+B+C 均通过才能关闭。不能以 B 的保护性拒绝替代 A/C，亦不能因此把全部产品改进写成完成。若某实现任务要求“在当前机器真实隔离端到端通过”，它与本机已确认前置条件不足有冲突，应由 captain 正式修订为分项状态/另安排授权环境，不允许实现者绕过门禁或把 C 标 pass。

T07 只用临时假数据：工作副本内合法读写为正对照，专用宿主哨兵目录中的假秘密为负对照，禁止碰真实用户文件。实际执行受限进程尝试外部文件/重解析点/UNC、默认出站及本地监听端口、子解释器与孙进程、宿主 IPC/令牌/句柄，均由 OS 拒绝而不是正则提前挡住；在受控测试中故意绕过应用层 allowlist 仍不能突破 OS。记录进程 token/capabilities、挂载/ACL/网络策略与拒绝事件，不能只看工具返回“denied”。正对照必须成功以排除测试程序根本未运行。取消后2s内无后代存活；后端挂掉、Host 重启、broker 错误不变成本机执行。此探测有限，不是形式化无逃逸证明。

## 全项回归矩阵

所有场景使用临时 SQLite/项目、合成模型响应与本地服务，不用付费模型或真实凭据。每行必须同时检查 UI 可见状态与运行时对象 ID/持久化结果，不能仅断言文字存在。

| ID / 对应需求 | 场景与刺激 | 判定依据与最低证据 |
| --- | --- | --- |
| T01 / F01 | 待审批时 refresh/remount/重开；事件超过窗口；snapshot 前/中/后创建及解决；重复/乱序/丢事件；epoch 变化 | 队列等于权威 pending，解决不复活；批准副作用计数最多1；序列日志、SQLite、截图；真实 Host 重连再测一次 |
| T02 / F02 | A/B 两项目同名会话；主/多个子代理同时请求；切换项目中批准；来源删除/重命名；remember | 卡片项目/会话/代理/cwd与 approve 参数、持久记录完全相同；跨会话规则不传播；缺身份拒绝批准 |
| T03 / F03 | ask 项目启动 schedule/batch/nested child；重启；provider revision改动/删除；权限扩大 | 所有入口最终配置不提升、模型不换用；旧 schedule 暂停配置；有无人值守等待/拒绝记录；Host+UI 都测 |
| T04 / F04 | 仅最终文字、失败测试、未运行、review拒绝、stale版本；活动run；显式人工接受 | verified 被拒且原因对应 criterion；独立pass才解锁下游；accept_unverified带actor/reason但不显示验证通过；迁移旧completed为legacy |
| T05 / F05 | 假时钟持续流跨deadline；并发预留竞争；子代理/摘要/失败重试；重复usage/终态；Host恢复；provider缺usage | 期限停止<=2s；新调用不突破剩余额；ledger合计等于去重调用总量且不双算；未知用量保守计；无重启清零 |
| T06 / F06 | A旧消息+ B新增501条；>100运行掩盖A活跃run；多页同时间戳；翻页中新消息；坏/跨会话cursor；快速切换 | A首屏和完整翻页无漏重；活跃run可见可停止；锚点不跳；未加载不等于空；Dock与主聊天一致 |
| T07 / F07 | 实际OS隔离正负对照、后代与取消、fail-closed、后端故障；见上节 | A/B/C单列状态；不可用场景通过仅证明B；无真实隔离拒绝证据C未通过 |
| T08 / F08 | 双击；发前失败；已commit但丢响应；并发批准/拒绝；过期；重载 | busy禁重复；unknown提供对账；只显示权威决定，副作用<=1；无未处理pageerror |
| T09 / F09 | 本会话审批、他会话审批、必答问答时停止；approve/abort竞态；断连 | 始终可定位停止当前或来源run；pending撤销、晚批准无副作用；取消未确认有可见状态；进程树证据 |
| T10 / F10 | 所有Goal状态×动作；blocked解决后resume；预算耗尽；重复命令/过期revision | allowedActions与后台一致；非法动作无数据变化；blocker解决审计、额度保留；旁路API也拒绝 |
| T11 / F11 | confirm/select/multiselect/input；必答/可选/校验/取消/到期；未知方法；双窗竞答；计划编辑再批；审查拒绝 | Engine收到明确response；重启可恢复且一次回答；旧digest不可执行；质量门禁不自动合并；记录计划批准者/版本 |
| T12 / F12 | 活连接单请求不返回；fake timers及真实socket；超时/取消/迟到；mutate最终成功但确认丢失；Host重启 | 15/30s默认期限；pending与槽释放、停止/健康仍可用；unknown非失败；按operationId对账且不重执行 |
| T13 / U01 | 空态、已选项目模型、缺provider；默认上下文；配置变化 | 当前缺项提示准确，权限/模式/cwd/模型与发送停止首屏可见；不以内部策略卡占主任务 |
| T14 / U02 | 当前任务→待我处理→变更→验证→交付；跨项目返回；所有工具收放 | 主入口与状态不重复分叉；会话保持、焦点恢复，完整功能可达，无被删除能力 |
| T15 / U03 | 排队/生成/工具/等待/重试/断连/恢复/失败/取消/成功与未验证 | 来源及阶段准确；每阶段动作能执行；连接未知不冒充空闲；风险与恢复不只title |
| T16 / U04 | 双语/亮暗主题；长中文/英文错误；100/125/150%DPI；键盘与对比度 | 状态映射、accessible name全覆盖；无重叠/裁操作；对比度达到合同比例且记录测量值；焦点可见 |
| T17 / U05 | 共享按钮/状态/错误/风险 busy,disabled,unknown；组件拆分前后；全测试 | 相同行为一致，公共组件复用可审查；无无关重写或能力丢失，交互测试与截图均无回归 |
| T18 / 兼容 | 旧DB全量副本、缺字段/旧Host、迁移中断再试、损坏关系、未知enum | 原记录保留、迁移事务与幂等；安全决定fail-closed；历史证据不自动变pass；旧计划不自行运行 |

## UI 与桌面交互环境

浏览器夹具至少 1440×900、1024×768、1280×720 CSS视口；再测 800×600 紧凑布局作为压力场景，主操作不可溢出且工具可折叠。不承诺手机支持，但窗口缩小时不能隐藏停止/拒绝。真实构建 Electron 在 Windows 100%、125%、150% 系统缩放分别记录物理屏幕尺寸、devicePixelRatio、CSS视口；浏览器 zoom 不能替代 OS DPI。双语、亮暗主题分别覆盖至少标准与最小视口，长中文项目名、长命令/路径/错误、空数据及多审批均截图。

键盘：Tab/Shift+Tab顺序、Enter/Space按钮和选择、Escape关闭非关键弹窗、模态焦点限制和关闭后还原、输入法组合不误发送、无全局快捷键吞输入、禁用态不误触、图标可访问名称。审批/停止不能只有悬停入口，敏感批准不能默认焦点回车误触。屏幕阅读语义检查 role=status/alert、标签关联、忙碌态；重要信息不能只靠色差。截图查几何相交、横向溢出和焦点，不用截图单独证明对比度达标。

桌面链路必须至少覆盖一次真实 main/preload/HostClient/Host/SQLite 的审批恢复、取消与结果未知；浏览器 mock 通过只能作为renderer回归。不得把 DSH GUI 的截图当 TSUNAMI 验收；不启动替换服务来冒充现有产品。测试进程使用临时 dataDir，记录并只清理本次进程树。

## 分层命令与验收记录

下列是实施完成后的必跑清单，不是本任务已运行结果。每条 exit!=0 必须调查并记录，不以单文件重跑代替全量通过。

~~~powershell
npm run lint
npm run typecheck
npm run verify:product
npm run build
npm run verify:built-host
node node_modules/tsx/dist/cli.mjs tests/compiled-host-smoke.ts
~~~

[package.json](../../package.json) 中 [verify:product](../../scripts/verify-product.mjs) 以 Electron Node ABI 跑根 Vitest，默认两个worker、子进程继承输出，不重建原生模块；临时假凭据专用 fallback 不证明生产 safeStorage 安全。[产品验证说明](../PRODUCT_VERIFICATION.md) 明确根测试不是上游 Engine 全套、真模型评估或安装发布验收。新增合同场景测试要纳入全量命令，不能只是离线孤立演示。按变更风险补 Engine 协议/工作流/子代理夹具并记录具体命令与结果。不得盲目运行 verify:node/verify:electron/rebuild，它们会更改当前共享依赖ABI。

构建结果只证明可构建；6GB renderer构建堆预算不证明低内存适用性。编译Host smoke验证IPC/合成凭据，不证明桌面UI或净机。隔离 C、系统DPI、完整Electron交互各有独立证据栏，缺环境记未验证而非跳过算通过。要求独立代码审查针对最终diff，阻断findings修复后重审，不能让实现作者自批。

最终报告每项填写：requirementId、实现位置、运行命令/时间/退出码、测试通过失败跳过数、证据链接、verdict(pass/needs_revision/unverified)、残余风险。全量命令与桌面验证任一失败不得宣称集成通过；可以交付明确的部分改进及未完成清单。

## 真实任务质量与发布边界

本轮禁止真实用户凭据、付费模型、部署和真实git push，因此不进行真实模型成功率评估、净机安装或签名发布，均保留未验证。未来获准后使用预先冻结的代表任务集（至少20项，涵盖修复、实现、跨文件重构、澄清、恢复、预算失败与多代理），固定模型/配置/预算与可核对验收，至少两次独立运行；报告每项原始结果与分母，不只展示最好一次。

指标：独立验收成功率、误成功率（宣称完成但标准失败）、人工介入次数、恢复成功率、取消确认P50/P95、token/时间/费用及环境。最低发布质量门槛应在运行前由产品负责人批准，不能看到结果再调；未有该批准与实测不能宣称成熟。固定夹具全绿只证明合同回归，不证明真实任务质量。

发布另需授权流程：审核离线rg/fd真实资产与更新信任根、构建签名/完整性、净机离线安装、无PATH搜索工具、桌面编辑器/终端/浏览器、崩溃恢复/数据保留、升级失败回滚、生产凭据OS保护。合成PE、假更新包或headless秘密fallback不能当发布资产/签名证明。未签名、未净机或F07-C未完成须如实列出，不以本地测试代替。
