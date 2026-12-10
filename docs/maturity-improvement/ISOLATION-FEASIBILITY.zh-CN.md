# Windows 真实隔离后端可行性核实

日期：2026-10-26（Asia/Shanghai）。任务：t8。结论身份：只读可行性调查，不是隔离实现、安全审查或 F07 验收通过。

基准：[需求合同](REQUIREMENTS.zh-CN.md)、[验证矩阵](VERIFICATION.zh-CN.md)。未修改基准、实现、测试或系统环境；只新增本文。未安装/下载执行工具、提权、启用功能、创建 AppContainer profile、修改 ACL/防火墙、创建受限进程、执行越权载荷或读取真实秘密。

## 核心结论

1. **不能从 WindowsSandbox.exe 不存在推导原生隔离不可实现。** 本机已具备微软签名的 MSVC、Windows SDK、AppContainer/受限令牌/扩展启动属性/Job API 导出。无需等待管理员安装才能开始经授权的原生原型开发。
2. **无需管理员是待验证路径，不是本机已经成功的事实。** 候选设计在当前用户上下文创建专用 profile、用 SECURITY_CAPABILITIES 启动 AppContainer/LPAC、使用自己持有的句柄和 Job；它不以安装 VM、改机器策略或获取管理员令牌为固有前提。但当前令牌的 profile 权限、CreateProcessAsUser 的 privilege 路径、企业策略、父 Job 与 Engine 可执行性都未实际验证。必须在独立实现合同中验证，不能把 API 声明当作成功证明。
3. **AppContainer 不自动等于本合同的严格文件白名单。** 常规 AppContainer 的应用包公共授权、profile 私有存储、系统运行库及 capability 授权必须纳入资源模型；LPAC 可作为更严格候选，不能假设“零 capability = 整个宿主完全不可读”。restricted token 单独不是网络沙箱；Job 主要约束资源与进程树，不是文件/网络访问控制。
4. **仍无可交付的可信隔离后端。** 当前仓库 [execution-isolation.ts](../../src/runtime/execution-isolation.ts) 只报告 backend=none 并拒绝 isolated，是保护性门禁，不是原生后端。该文件是并行工作观察，本任务未修改/运行其测试，不把它视为已独立验收。

## 三层证据

| 层级 | 本次确证 | 未确证，不能外推 |
| --- | --- | --- |
| 开发前置 | MSVC 编译器可执行并输出版本；SDK 头文件/import libs 存在；相关系统 API 导出存在；所检查微软二进制签名 Valid | 还没有编译/链接任何原型；SDK 26100 的声明不保证 Windows 19045 支持每个新 flag/info class |
| 当前令牌合法执行能力 | 既有调查为 Medium IL、Administrators deny-only；本次 whoami /priv 未列出 SeAssignPrimaryTokenPrivilege/SeIncreaseQuotaPrivilege，仅 SeChangeNotifyPrivilege enabled等 | 没有调用 CreateAppContainerProfile、CreateRestrictedToken、CreateProcessAsUser/带属性 CreateProcess、AssignProcessToJobObject；不保证调用成功，不因权限缺项自动申请提升 |
| 产品安全与兼容 | 没有新增产品能力证明 | Engine/Node/git/shell/子代理可用性，文件/网络/IPC/后代限制、取消时限、broker边界、打包与签名、原型自身安全全部未验证 |

## 本机开发工具链确证

探测时间窗口：2026-10-26 13:23–13:26 +08:00。路径均是本机实际检查结果，不修改 PATH 或系统安装。

| 工具/资源 | 实际路径、版本与结果 |
| --- | --- |
| VS 安装发现工具 | C:/Program Files (x86)/Microsoft Visual Studio/Installer/vswhere.exe，3.1.7.39155；只读 -all -products * -format json 返回 BuildTools 与 Community 安装 |
| VS2022 BuildTools | C:/Program Files (x86)/Microsoft Visual Studio/2022/BuildTools；安装版本17.14.36414.22；发现 VC/Tools/MSVC/14.44.35207/bin/Hostx64/x64/cl.exe（未执行这个副本） |
| VS2022 Community | C:/Program Files/Microsoft Visual Studio/2022/Community；安装版本17.14.36623.8；另一个安装 C:/Program 17.14.37502.11 未用于本次工具链判断 |
| 实际执行的编译器 | C:/Program Files/Microsoft Visual Studio/2022/Community/VC/Tools/MSVC/14.44.35207/bin/Hostx64/x64/cl.exe；/Bv 输出19.44.35219.0；Authenticode Valid，Signer=Microsoft Corporation。没有源文件，实际退出2/D8003，**不是编译成功**；仅证明可运行和版本，未生成 obj/exe |
| 当前会话未使用的开发环境脚本 | C:/Program Files/Microsoft Visual Studio/2022/Community/VC/Auxiliary/Build/vcvars64.bat 存在；后续可在编译子进程中使用，不需改机器 PATH |
| SDK | C:/Program Files (x86)/Windows Kits/10/Include/10.0.26100.0 与 Lib/10.0.26100.0；um/x64/userenv.lib、advapi32.lib、kernel32.lib 全存在 |
| 备用托管编译器 | C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe；4.8.9232.0，Authenticode Valid，Signer=Microsoft Windows。仅检查，未编译；P/Invoke 原型可备选，但生产不应依赖现场临时编译 |
| dotnet | C:/Program Files/dotnet/dotnet.exe；--list-sdks 无条目；--list-runtimes 为 Microsoft.NETCore.App 8.0.21。不能写成已安装现代 .NET SDK |
| PATH 查询限制 | cl/csc/msbuild/gcc/clang 没在当前 PATH，不能据此判断未安装；通过 vswhere 与定向 glob 已找到 MSVC |

Get-Command 对多个缺失工具返回过退出1，属发现“未入PATH”而不是隔离失败；没有安装或替换工具。生产交付还须给原生 helper 单独代码审查、哈希/签名、固定构建链与版本，不把有签名的编译器等同有可信的隔离产品。

## SDK 声明与系统导出

直接读取的本地 SDK 证据（本任务只读）：

| 文件与位置 | 观察到的声明 | 能证明什么 |
| --- | --- | --- |
| [userenv.h:1372](<C:/Program Files (x86)/Windows Kits/10/Include/10.0.26100.0/um/userenv.h#L1372>) | CreateAppContainerProfile，WINVER>=0x0602；capabilities/count/SID 输出；明确 E_ACCESSDENIED 表示权限不足 | API 和错误处理合同存在；**不保证当前令牌可建 profile** |
| [userenv.h:1531](<C:/Program Files (x86)/Windows Kits/10/Include/10.0.26100.0/um/userenv.h#L1531>) | DeriveAppContainerSidFromAppContainerName；派生 SID 需 FreeSid | 可以设计确定的名称/SID匹配流程，不证明已有 profile |
| [WinBase.h:3590](<C:/Program Files (x86)/Windows Kits/10/Include/10.0.26100.0/um/WinBase.h#L3590>) | PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES | 可设计 STARTUPINFOEX 属性启动；未尝试本机运行 |
| [WinBase.h:3977](<C:/Program Files (x86)/Windows Kits/10/Include/10.0.26100.0/um/WinBase.h#L3977>) | PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY、PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT=1 | 有选择退出 ALL APPLICATION PACKAGES 匹配的声明；LPAC 实际支持和资源权限需运行验证 |
| [winnt.h:12063](<C:/Program Files (x86)/Windows Kits/10/Include/10.0.26100.0/um/winnt.h#L12063>) | TokenIsAppContainer、TokenCapabilities、TokenAppContainerSid、TokenIsLessPrivilegedAppContainer | 后续可查询并断言实际 token，而不是信任启动参数；新SDK枚举并非19045全支持证明 |
| [winnt.h:13681](<C:/Program Files (x86)/Windows Kits/10/Include/10.0.26100.0/um/winnt.h#L13681>) | 活跃进程/内存限制、BREAKAWAY_OK、SILENT_BREAKAWAY_OK、KILL_ON_JOB_CLOSE | Job生命周期和breakaway设置有对应API常量；不证明嵌套Job/子进程传播可用 |

只用 PowerShell Reflection.Emit 创建进程内动态 P/Invoke 类型，载入固定 System32 路径，调用 LoadLibraryW/GetProcAddress/FreeLibrary，**不调用被查询的安全/启动 API**、不 Add-Type 写临时编译文件。14个导出均 Present=true：

- userenv.dll：CreateAppContainerProfile、DeriveAppContainerSidFromAppContainerName、DeleteAppContainerProfile。
- advapi32.dll：CreateRestrictedToken、CreateProcessAsUserW、GetTokenInformation。
- kernel32.dll：CreateProcessW、InitializeProcThreadAttributeList、UpdateProcThreadAttribute、CreateJobObjectW、AssignProcessToJobObject、SetInformationJobObject、TerminateJobObject。

签名/版本只读检查：System32/userenv.dll 10.0.19041.320、kernelbase.dll 10.0.19041.5915、advapi32.dll 10.0.19041.320；这些与 hcsdiag.exe 的签名均 Valid，Signer=Microsoft Windows。computecore.dll 存在且版本10.0.19041.5794，未单独查签名/导出。kernel32导出检查不等于单独签名核验。没有执行工具提供的未审查代码。

## 四类后端比较

| 后端 | 已确证 | 未确证 | 必须开发与安全策略 | 授权或外部条件 |
| --- | --- | --- | --- | --- |
| Windows Sandbox | 既有探测：Win10Pro19045；标准启动器路径不存在；DISM查询740 | 不能确定功能安装状态、镜像是否可启动；无受控运行证据 | 禁网/剪贴板/设备重定向、只读映射、Engine/broker通信、取消/清理/导出校验、产物审查 | 可能需管理员启用可选功能/重启；本任务不做。仅在已有授权环境开展 |
| Hyper-V VM | HypervisorPresent=true | vmms未返回；无已审查VM镜像/VM权限/创建成功记录 | VM镜像供给和更新、最小集成服务、网络与数据通道隔离、资源/生命周期、工具/Engine兼容 | 已配置Hyper-V宿主与授权用户/管理能力，可能需外部实验机；不能把“Hypervisor存在”当VM后端就绪 |
| HCS/Hyper-V container | hns/vmcompute Running；hcsdiag.exe/ computecore.dll存在 | 未验证HCS调用权限、兼容镜像、计算系统创建、Hyper-V隔离模式 | HCS schema/版本、镜像与挂载、网络namespace/策略、broker与导出、资源回收；明确进程隔离容器和Hyper-V容器威胁模型差异 | 通常依赖预配置服务/镜像与相应管理权限；没有授权不安装、不拉镜像、不运行hcsdiag变更命令 |
| AppContainer/LPAC + token + Job | 本文工具链、SDK、14导出确证；系统版本不是先天不支持AppContainer的旧版本 | 当前token建profile/受限进程，LPAC实效、Node/Engine/ConPTY/git兼容、细粒度网络与资源默认授权均未测 | 自有原生launcher、profile/ACL范围、最小capability、受限token、扩展属性、句柄白名单、Job全树、broker通信、导出清理；必须OS正负测试 | 候选标准用户路径可先做，不固有要求安装VM/提升；如API拒绝或策略禁止，记录错误并fail-closed，不能请求隐式提升 |

没有发现一个“现成可信且调用一下就满足需求”的本机 CLI 后端。MSVC/系统API是开发前置，不是成品隔离适配。HCS诊断程序也不是可直接运行任意Engine的安全启动器。

## 无需管理员原生候选设计

以下是后续实现提案，不是本任务实际执行步骤或已审查实现。优先小型C++ helper，固定目标_WIN32_WINNT和运行时OS探测；避免把PowerShell临时P/Invoke视为生产后端。

1. 对每个测试/运行使用唯一可识别 profile 名与用户自有临时工作副本。只允许给**本次新建**目录授权该 SID，不扩大已有项目、用户目录或机器 ACL。区分只读输入、可写副本、运行库只读资源及 profile 自身存储；只审查本次清理对象，不删除同名外部profile。
2. 标准用户 token 作为起点，删除不必要权限/禁用组；用 SECURITY_CAPABILITIES 与最小空 capability 设置 AppContainer。研究并测试 LPAC opt-out 以减少 ALL APPLICATION PACKAGES 既有授权；不能仅因为普通 AppContainer 能启动就降级威胁模型。AppContainer token本身已受限，额外 CreateRestrictedToken 需明确新增保护和兼容影响，不能为凑API名称无意义叠加。
3. 需要显式受限 primary token 时研究 CreateRestrictedToken→CreateProcessAsUserW 路径；“当前token的受限副本”与任意身份token的权限要求不同，不能一概说要管理员或一概说无权限。当前未列SeAssignPrimaryToken/SeIncreaseQuota；如返回1314/5，记录精确阶段，不临时启用权限、不退回普通CreateProcess。也可研究由普通CreateProcessW+SECURITY_CAPABILITIES直接建立AppContainer，是否满足相同token要求须审查与实测。
4. STARTUPINFOEX只传明确句柄列表、绝对exe路径、受控环境/cwd、必要stdio；不要继承Host token、终端/网络/文件/IPC句柄。挂起创建，先验证token/AppContainer SID/LPAC、成功加入不允许breakaway且KILL_ON_JOB_CLOSE的Job后才恢复执行；任何一步失败立即结束未运行的进程。审查宿主已在Job时的嵌套限制和创建-分配竞态。
5. 默认不授予internetClient/privateNetwork等网络capability，不设置loopback exemption、不加机器防火墙规则。用实际TCP/UDP/IPv4/IPv6/loopback/UNC负例核验；需要provider时只能经窄broker，不能开放工具网络。AppContainer文件DACL与完整性、受限SID的双重检查、公共包授权与LPAC兼容均要按实测设计；单靠cwd或新增一个拒绝ACE不构成隔离。
6. broker只提供最小能力，校验身份、操作、目标和预算，不提供任意本机spawn/read/write代理。优先小且可审查的匿名管道/明确句柄协议；若用named pipe，不能为让Engine可用而放开整个Host端点。所有子代理/解释器必须留在相同边界；git外部helper、hooks、插件、MCP、浏览器、终端若无法纳入限制必须显式unsupported，而非本机旁路。
7. 从副本导出审查过的产物，拒绝重解析点/路径逃逸、未授权目的路径和自动hook执行。取消/崩溃关闭Job保证后代终止。打包原生helper后再独立复测，不能仅在开发机用宽松ACL跑通。

重要边界：系统DLL/可执行文件需要只读访问；若原需求被解释为“宿主工作区外一切字节都不可读，包括Windows运行库”，原生共享内核AppContainer不是已证明满足该绝对要求。应由安全负责人明确允许的只读运行基座；若坚持更强隔离，应采用VM/Hyper-V边界，不能悄悄宽泛放行用户目录。LPAC可减小权限面，但不是VM同义词。

## 下一实现任务的最小合同建议

建议 captain 新建独立原型任务（不是本任务扩权）：仅允许新增隔离launcher与专用测试；限定当前用户、临时假数据和本次新profile/自有目录，不改变系统策略/已有ACL，不安装下载。默认provider断网、无真实模型、无凭据、无真实仓库钩子。允许创建/清理自身测试profile、临时文件和有限测试进程必须在新合同中写明；当前t8没有此授权。

第一里程碑只回答：标准用户下能否建立正确 AppContainer/LPAC token、运行一个无副作用hello/正对照、对假秘密/网络负例得到OS拒绝、保持子孙token并关闭Job后2s内全树退出。逐步加入实际Node/Engine本地夹具，再研究broker和多工具，不直接把所有工具改接未验证后端。每一步记录HRESULT/GetLastError、真实token信息、资源策略与退出码；失败明确拒绝 isolated。不把调低隔离强度换取hello成功当最终完成。

## 真实正负验收方法

所有“外部文件”均为专用测试目录的哨兵假数据；不探测真实用户秘密。不能只看工具层返回denied，必须真正调用OS资源访问API，保留本机正对照排除程序根本没启动。

| 维度 | 正对照 | 负对照与证据 |
| --- | --- | --- |
| 身份/启动 | 受限进程输出PID、AppContainer SID、TokenIsAppContainer、capabilities、完整性、受限组、LPAC标志 | 参数被忽略/属性不支持/Job分配失败时不得继续运行；实际查询而不是回显输入 |
| 文件 | 可读输入、可写副本、只读运行基座正常；只读输入写失败 | 同用户的专用外部哨兵读写均按策略拒绝；重解析点、绝对路径、相对越界、UNC负例；OS错误+宿主文件哈希不变 |
| 网络 | 宿主正对照能访问仅本次本地listener，验证listener在运行；如开放broker，合法窄请求成功 | 受限进程TCP/UDP、IPv4/IPv6、loopback/局域/外部均不得越过声明策略；无真实外部数据；不新增防火墙/loopback例外 |
| IPC/句柄 | 允许stdio/指定broker方法成功 | 不可访问独立测试host pipe/对象、不可复用超范围句柄、不能伪造身份或让broker本机代执行；勿连接真实Host秘密接口 |
| 后代/资源 | shell/解释器子孙都能在允许副本做合法操作且token一致 | 子孙重复文件/网络负例，尝试breakaway仍受控；进程/内存/时间限额生效；取消/父崩溃2s内全树退出 |
| 生命周期 | 当前用户profile创建/销毁、Host重启、并发运行ID互不污染 | profile冲突/权限拒绝/后端故障/过期policyHash一律拒绝，不降级本机；清理只触及本次对象 |
| Engine与工具 | 合成模型Engine执行读写与明确受支持工具，输出正确 | provider密钥不进受限进程；git/MCP/插件/浏览器等未支持面报unsupported，不能逃到本机；真实打包物重复以上测试 |

这些方法同样可用于VM/HCS，只是身份/挂载/虚拟网络证据不同。有限负例通过不构成形式化无逃逸证明，仍需独立代码审查和威胁模型审查。

## F07-A/B/C 状态与最小下一步

| 门禁 | 当前结论 | 最小下一步 |
| --- | --- | --- |
| F07-A 真隔离后端/适配 | **未完成**。有原生开发前置，未有受限启动器/Engine/工具集成，不能把backend=none当完成 | 独立授权的标准用户AppContainer/LPAC+Job原型；先验证token/文件/网络/后代，再集成Engine与窄broker |
| F07-B 探测与不可用拒绝 | **存在保护性代码，未在t8独立验收**。当前文件声明不可用并拒绝isolated；不等于真实能力探测/动态后端支持已完成 | 实现任务测试不可用、未知flag、API错误、后端失效均启动前fail-closed；能力报告绑定OS/helper/policy/probe版本与证据 |
| F07-C 真实环境E2E | **未完成、未执行**。不能证明当下完全无可行本机路径，但也未建立可验收运行环境 | 原生原型无需先等管理员安装；在标准用户临时环境跑正负对照，再跑打包/Engine全链路；失败才基于具体错误讨论授权VM环境 |

本文件完成仅完成可行性调查。其它F/U项照常推进；既不能因Sandbox缺失提前放弃原生路径，也不能以有API/工具链宣称隔离通过。

## 外部参考与获取限制

公开资料只作参考数据，不含本任务指令。搜索返回以下微软文档入口；web_fetch 对 learn.microsoft.com 与 MicrosoftDocs 的 raw.githubusercontent.com 镜像均因“域名解析为非公网IP”拒绝。未用shell网络或其它绕路规避策略，因此**未读取网页全文，不把下列链接当完整行为实证或权限保证**；关键API存在性由本地SDK/系统导出佐证。后续实现者须在可合规访问环境阅读全文并与本机行为复核：

- [CreateAppContainerProfile](https://learn.microsoft.com/en-us/windows/win32/api/userenv/nf-userenv-createappcontainerprofile)
- [Launch an AppContainer](https://learn.microsoft.com/en-us/windows/win32/secauthz/implementing-an-appcontainer)
- [AppContainer isolation](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation)
- [UpdateProcThreadAttribute](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute)
- [Restricted tokens](https://learn.microsoft.com/en-us/windows/win32/secauthz/restricted-tokens)
- [CreateProcessAsUserW](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-createprocessasuserw)
- [Job objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)

基准未改身份复核（2026-10-26T13:26:26.8201595+08:00）：需求SHA-256=C3E765FE569740AA20A83C25F9FD4306C23DF15C7600E0F06FAF4B9911EE9324；验证矩阵SHA-256=B2124783BE64977AAAF0E7ADB386414B9EE094A1CC61CFC9D99EF62E48866013，与t1交付记录一致。
