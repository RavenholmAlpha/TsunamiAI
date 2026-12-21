# MATHSKILL

面向公式推导、符号/数值计算和限定范围截面计算的本地研究框架。**知识库负责来源，计算工具负责可复现执行，项目 Skill 负责组织研究过程。** 用户可持续填充资料并扩展领域能力。

**v0.1 已实现 Python 命令行、LanceDB Embedded、计算工作进程、来源/核查/运行记录和 `$math-research` Skill。** 本机 `.venv` 已安装依赖，项目已初始化，正式知识库保留为空，供你填充。没有自动导入 `refer/`，没有上传资料或下载嵌入模型。

## 快速运行

项目根目录 PowerShell：

```powershell
.\scripts\mathskill.ps1 doctor
.\scripts\mathskill.ps1 compute examples/tasks/symbolic-identity.json
.\scripts\mathskill.ps1 compute examples/tasks/two-body-toy.json
.\scripts\mathskill.ps1 check
```

填充第一条知识（示例是自制玩具模型假设，不是文献证据）：

```powershell
.\scripts\mathskill.ps1 ingest examples/knowledge/toy-two-body.md --id demo-toy-v1 --origin user_derivation
.\scripts\mathskill.ps1 search "massless distinguishable"
```

每次计算返回 `run_path`，对应记录保存于 `runs/`。要把检索依据带入计算，在任务 JSON 的 `source_blocks` 填入真实 block ID。

## 已实现能力

- **知识库与两级建库**：支持只读零拷贝 L0 发现雷达（`radar-scan`，快速摸底上千篇未筛选 PDF）与 L1 受管不可变快照（`ingest`，只把新文献追加到索引；`--defer-index` 可推迟到最后统一 `rebuild`），自动提取小节父子结构（`sections`）及单位/度规约定（`conventions`）。
- **双轨索引与三通道动态路由**：原文轨 + 问题无关四元方法论卡片轨（`card-extract` / `card-add`），内置 LanceDB 原生 BM25 全文索引、RRF 混合检索（`--mode hybrid`）与 `route` 三槽动态路由（通道 A 精确同构 / 通道 M 综述近似判据与雷区 / 通道 B 跨界启发，支持 `--lambda-inspire` 表面惩罚旋钮与基于 `techniques` 的 MMR 多样性采样）。
- **计算**：支持实数/复数双域（`domain="complex"`）、全套特殊函数（贝塞尔/汉克尔/艾里、拉盖尔/拉盖尔-高斯径向模、厄米/勒让德/球谐、超几何等）、无穷区间与多维符号/SciPy 振荡数值积分（内置 $2\pi$ 周期 Jacobi-Anger 约化与贝塞尔零点分段）、通用积分变换（Fourier/Hankel/Laplace/平面波 $\delta$/Graf 展开）、级数求和、通用矩阵与 Pauli/Dirac 旋量收缩（`matrix_algebra`）、表象无关 4D 协变 Dirac 迹（`dirac_trace`），以及受限真空两体 `2->2` 截面核。
- **留档**：完整任务、软件环境、结果、引用证据与失败记录；转录和推导核查分别以追加事件保存。
- **Skill**：`.agents/skills/math-research/SKILL.md`，指导检索、列约定、实际计算、独立检查和报告；不安装到全局。

运行时默认本地。词汇搜索可立即使用，**语义模型未配置；不把手工向量或词汇匹配伪装成语义检索。**

## 先看这几份文件

| 文件 | 用途 |
| --- | --- |
| [操作指南](docs/user-guide.md) | 安装、填库、计算、核查、向量配置、Skill 和迁移 |
| [计算范围](docs/calculation-scope.md) | 表达式/任务字段、截面归一化、单位和不支持情况 |
| [扩展指南](docs/extending.md) | 知识、计算 operation 和 Skill 各自怎样扩展 |
| [当前实现范围](docs/framework-spec.md) | 本轮可运行框架目标及科学边界 |
| [项目设计](docs/design.md) | 早期设计与未来路线，非全部已实现功能 |
| [数据与出处约定](docs/data-contract.md) | 文献版本、文件身份、公式定位、校对与推导核查状态 |
| [验收清单](docs/acceptance.md) | 后续实现必须通过的测试；不是已通过测试的报告 |
| [首批材料核对](docs/refer-intake-2026-11-06.md) | refer 中的内容分组、依赖、定位风险及第一个真实检索基准建议 |
| [资料模板说明](templates/README.md) | 材料怎么准备，哪些字段可以暂缺 |
| [原文资料包模板](templates/source-package.md) | 论文、LaTeX 附件、正文与补充材料关系 |
| [研究目标模板](templates/research-goal.md) | 输入条件、目标式、适用范围和完成标准 |
| [推导记录模板](templates/derivation-record.md) | 每一步的依据、方法选择理由、近似、结果和疑点 |

## 你可以怎样继续填充

1. 原始文件按原目录结构一起提供：LaTeX 主文件、子文件、自定义宏、`.bib`、`.sty`、图片，以及对应 PDF。
2. 用研究目标模板写清楚“已知什么、希望推到什么、目前卡在哪里”。
3. 用推导记录模板保留已做过的路线，包括失败路线、未核实的假设和不符合预期的结果。

模板是辅助，不是交材料的门槛。可以先交原文件和已有笔记，再补字段。文件哈希、自动时间戳等留给后续程序生成。

**不要提前搬动现有 PDF，也不需要手工纠正全部 OCR。** 显式导入才复制一份快照供稳定引用；没有取得的补充材料标为缺失，不用相似论文代替。`refer/` 材料已做过 [只读清点](docs/refer-intake-2026-11-06.md)，但没有混入默认知识库。

## 测试与限制

```powershell
.\.venv\Scripts\python.exe -m pytest -q
```

macOS/Linux 使用 `.venv/bin/python -m pytest -q`。测试不要求已安装 mathskill 包本身，只需要锁文件中的依赖。

测试使用隔离合成资料、真实 LanceDB、已知解析积分和归一化案例，包括异目录恢复与 Windows junction 防护。实际验证记录见 [框架验证报告](docs/framework-verification.md)。

当前已内置：符号化简/求导/积分/等价验证、数值积分（含 1D-16D 准蒙特卡洛 `qmc_integrate`）、积分变换（`integral_transform`）、级数求和与展开（`series_sum` / `series_expand`）、方程求解（`solve_equation`）、常微分方程（`ode_solve`）、矩阵代数（`matrix_algebra`）、4D 协变 Dirac 迹（`dirac_trace`，最多 4 个哑指标）、SI/自然单位量纲校验（`dimensional_check`）、一等公民参数扫描与交互式/出版级绘图（`param_sweep` + Matplotlib PNG/SVG）、受控 Python 科学实验脚本（`script_runner`）、常驻 JSONL Sidecar（含异步长作业队列）、Parquet 向量快照与外置 `Taxonomy Pack`。

不内置通用 QFT 振幅自动生成、多体/外场完整 NCS 截面、形式化定理证明器或自动 OCR 替代人工核查。公式原稿仍可能有错；检索与计算成功均不等于物理结论正确。复杂积分与定义域需阅读返回条件、警告并独立验证。

## 状态与安全边界
- 原始 PDF 和 refer 保持不变；依赖仅安装在本项目 `.venv`。
- 本地数据库只负责存储与检索，不负责保证公式、物理假设或推导正确。
- “转录已核对”不等于“推导已验证”；任何核查状态必须保留范围和依据。
- 外部服务、资料上传、模型下载和新增付费调用未启用。


