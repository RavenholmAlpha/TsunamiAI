# 扩展指南

## 知识与 Skill 分开增长

1. 原始资料放入显式选中的导入目录，登记具体版本，正文/补充材料的关联写入 relations。
2. 可复用结论按 `templates/knowledge-card.md` 记录定义、约定、条件、来源、核查范围。新推导使用 user_derivation 或 ai_draft，不伪装 literature。
3. 研究流程的新约束放 `.agents/skills/math-research/references/`，由 SKILL.md 按场景链接；不要把整篇论文贴进 Skill。
4. 变更 Skill 后执行 metadata 校验和一个真实工作流例子，避免只检查字面内容。

## 模块边界

| 模块 | 职责 |
| --- | --- |
| core.py | 项目根、路径、配置、锁和原子 JSON |
| ingestion.py | 保守源文本抽取和行/页定位，不执行源码 |
| normalization.py | 搜索投影断词/连字修复、中英与数学标识符分词、问题去背景化 |
| sections.py | PDF 书签/正文标题小节父子层级、解析质量诊断与度规/单位约定提取 |
| cards.py | 问题无关四元方法论卡片（`MethodCard`）校验、客观分类词表与防静态 `tier` 守卫 |
| radar.py | 大规模未整理文献池的零拷贝只读 L0 包络扫描（`radar-scan`） |
| retrieval.py | RRF 混合检索融合、三通道动态路由（A/M/B）、$\lambda$ 表面惩罚与方法级 MMR |
| knowledge.py | 快照、catalog、增量校验与深层校验分离、LanceDB FTS 与双轨向量投影；中断写入的自动修复 |
| preparation.py | 独立进程中的单篇抽取：复制到暂存区、分块、小节、卡片与索引行（不得导入 LanceDB/PyArrow，否则每个进程启动变慢） |
| workers.py | 并行启动、超时与取消子进程；长任务的进度与停止接口 `TaskControl` |
| reviews.py | 独立追加核查事件，不修改源文 |
| expressions.py | 实数/复数双域受限数学 AST、多参特殊函数注册表与受控符号幂（严禁 eval） |
| transforms.py | $2\pi$ 周期贝塞尔/Jacobi-Anger 解析积分约化、通用积分变换、Graf 展开与级数求和 |
| linalg_spinors.py | 通用 $M\times N$ 矩阵、Pauli/Dirac 旋量收缩及表象无关 4D 协变 Dirac 迹（内置矩阵自检） |
| compute.py / compute_worker.py | 多维符号/SciPy 复特殊函数振荡数值求积与独立超时工作进程 |
| runs.py | 输入/结果/来源证据与环境留档 |
| embeddings.py | 用户提供的本地模型接口，不自动下载 |
| script_runner.py | 受控 Python 科学脚本：独立进程、产物收集与留档 |
| sidecar.py | 桌面应用使用的常驻 JSONL 服务：请求调度、后台任务与取消 |
| cli.py | 稳定 JSON 命令行入口 |

增加新的计算 operation 时，先写一个可独立手算的正例和边界反例；明确输入、单位、定义域、返回状态和不支持情况。把实现加入静态允许列表，不能让文献或 JSON 指定动态 Python 模块执行。

符号矩阵/Dirac 迹、多维相空间、专用场论系统可以作为未来独立适配器，但必须单独定义受信输入与执行权限、超时、版本和结果检查。不会因用户把某个程序放进资料夹就自动运行它。

## 未来优先项

- 可读 catalog 的 schema 迁移工具、受管快照的操作审计，以及整索引原子代际切换。
- 真实数学语料上的 TeX 环境/自定义标题宏分段、符号表和邻近条件回查。
- 本地语义模型的权重哈希清单、分批缓存、混合检索和重排评测。
- 复杂值/矩阵表达式、量纲系统、严谨数值积分、专业截面适配器。

这些是扩展方向，不是当前已实现功能。日常读取只比较受管文件的大小、修改时间和各表行数；`check` 与 `rebuild` 会在多个进程中重新抽取全部来源，上千篇文献需要数分钟。向量近邻结果按单用户简单逻辑处理。
