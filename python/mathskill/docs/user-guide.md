# 操作指南

## 1. 当前安装与启动

项目使用 Python 3.12+。本机已在 `.venv` 安装并锁定依赖，运行不需要数据库服务或网络模型。所有命令输出 JSON，失败退出码非零。

在项目根目录 PowerShell 中运行：

```powershell
.\scripts\mathskill.ps1 doctor
.\scripts\mathskill.ps1 documents
.\scripts\mathskill.ps1 search "LMA"
```

脚本自动指定所在项目根，不依赖终端工作目录。也可以直接调用 Python：

```powershell
.\.venv\Scripts\python.exe -m mathskill --project . doctor
.\.venv\Scripts\python.exe -m mathskill --project . --help
```

为避免占用个人笔记或现有文件，默认不自动导入 `refer/`。数据库首次是空库；`init` 可重复运行，不覆盖已有配置。

## 2. 填充知识库与 2000+ 篇文献两级建库

### 2.1 L0 只读发现雷达（针对大规模未筛选文献池）

当你手头有上千篇不确定是否需要的文献目录（放置在项目子目录如 `literature_pool/` 下），**不要急于全量复制快照**。可先运行只读 L0 雷达扫描每篇文献的包络信息（标题、摘要、首尾页、PDF 书签大纲、解析完整度 `parse_quality` 与篇级方法论标签）：

```powershell
.\scripts\mathskill.ps1 radar-scan literature_pool --batch-id pool-2026
.\scripts\mathskill.ps1 radar-list --batch-id pool-2026
```

- **零拷贝、零改动**：不向 `sources/` 复制字节，不修改原 PDF；扫描件自动标记为 `scan_empty`，字体残缺公式页标记为 `math_glyph_degraded`。
- **明确证据边界**：雷达条目固定为 `ingestion_stage="radar_only"`、`citable_as_evidence=false`，仅用于跨界路由发现，不可直接充当计算引用证据。

### 2.2 L1 正式受管快照入库与小节/度规提取

对确认有价值的文献、综述或个人推导稿，执行 `ingest` 建立不可变快照（每次只把新文献追加到索引；逐篇导入很多文献时可加 `--defer-index`，最后统一执行一次 `rebuild`，在此之前检索会拒绝回答）：

```powershell
.\scripts\mathskill.ps1 ingest incoming/paper-v1 --id paper-v1 --title "论文标题" --work-id paper --version-label v1 --defer-index
.\scripts\mathskill.ps1 ingest incoming/sfqed-review.pdf --id fedotov-2023 --title "SFQED Review" --doc-role review --defer-index
.\scripts\mathskill.ps1 rebuild
.\scripts\mathskill.ps1 sections --document fedotov-2023
```

- 原文件不移动不改写；受管快照写入 `sources/<document_id>/`。
- 自动构建 **Parent-Child 小节层级**（`catalog/sections/`：优先读取 PDF 书签树，无书签时回退识别罗马/小数章节标题及 TeX `\section`/`\BiSection`）与 **文档级约定摘要**（`catalog/conventions/`：自动检测自然单位 $\hbar=c=1$、度规签名如 `diag(+1, -1, -1, -1)`、光前/柱涡旋坐标及无量纲参数 $\xi, a_0, \chi, \eta$，标记为 `extracted_unverified`）。
- 搜索投影自动修复 PDF 跨行连字符断词、常见连字（`ﬁ`、`ﬀ`）及 CJK 双字切分，但 **`catalog/blocks/` 与返回结果中的 `text` 始终保持 100% 原始字面文本不变**。

### 2.3 双轨索引：客观四元方法论卡片（Method Cards）

摒弃主观易过时的静态分层（如 `tier=1/2/3`），改为在 `Section`（逻辑小节）粒度提取**问题无关（Problem-Agnostic）**的客观结构卡片（存储在 `catalog/method-cards/`，标记 `is_citation_evidence=false`）：

```powershell
# 自动按小节提取基础结构卡片（origin_kind = heuristic_index）
.\scripts\mathskill.ps1 card-extract

# 导入人工或大模型精炼的四元卡片（origin_kind = ai_draft，参考 templates/method-card.json）
.\scripts\mathskill.ps1 card-add my-cards/graf-vortex-card.json
.\scripts\mathskill.ps1 cards
```

每张卡片固化客观分类（`context_domains` 物理/应用对象域、`math_branches` MSC 数学分支、`techniques` 标准工具标签）与四元运算描述：
1. `mathematical_form`：去背景化的数学对象/积分/算子结构；
2. `core_obstacle`：核心计算卡点（如高频相位振荡、双中心角动量耦合）；
3. `transformation_effect`：输入到输出的代数/渐近化简效果；
4. `validity_regime`：适用条件与隐含前提警报（如 $\xi \sim O(1)$、超曲面正交性限制）。

### 2.4 动态检索与三通道路由（相关性 vs. 框架判据 vs. 跨界启发性）

除单列表检索（`search "关键词" --mode lexical|fts|semantic|hybrid`）外，提供专为辅助推导设计的 `route` 三槽动态路由器：

```powershell
.\scripts\mathskill.ps1 route "单色场双涡旋 非线性康普顿 Bessel 方位角相位积分" `
  --abstract-query "oscillatory phase integral product of two Bessel functions coupled azimuthal harmonics" `
  --context-domain strong_field_qed `
  --lambda-inspire 0.40 `
  --mmr-diversity 0.45 `
  --slots 3,2,3 `
  --include-radar
```

- **通道 A（`channel_a_relevance`）**：全库精确词汇 + LanceDB 原生 BM25 全文检索（配置本地向量后自动升级为 RRF 混合检索），优先召回同课题现成公式并附带所属小节与度规约定。
- **通道 M（`channel_m_framework`）**：面向综述与教材小节（`doc_role` 为 `review`/`textbook`），提供近似适用域判据（如 LCFA 与 LMA 切换边界）、正交完备性雷区提示与全局符号约定。
- **通道 B（`channel_b_inspiration`）**：使用去背景化的 `--abstract-query` 在方法论轨检索，按对比启发分 $\text{Sim}_{\text{method}} - \lambda \cdot \text{Sim}_{\text{surface}}$ 抑制同领域表面行话克隆，并通过基于 `techniques` 的 **MMR 多样性采样**确保返回的槽位覆盖不同的数学工具（如同时给出 *Graf 加法定理* 与 *高维驻相/鞍点法*）。命中后通过 `anchor_block_ids` 执行 `show BLOCK_ID` 回查原件。

## 3. 运行公式任务

任务以 JSON 保存，表达式采用有限的 Python 风格数学语法，不是 LaTeX，也不能写任意 Python。符号必须声明。

```json
{
  "task_id": "differentiate-gaussian",
  "operation": "differentiate",
  "symbols": {"x": {"real": true}, "a": {"positive": true}},
  "expression": "exp(-a*x**2)",
  "variable": "x",
  "context": {"goal": "高斯函数求导", "conventions": "实变量，自然单位"},
  "source_blocks": []
}
```

```powershell
.\scripts\mathskill.ps1 compute examples/tasks/symbolic-identity.json
.\scripts\mathskill.ps1 compute examples/tasks/numeric-integral.json --timeout 30
.\scripts\mathskill.ps1 compute examples/tasks/two-body-toy.json
```

支持全部受限 AST 计算操作：`simplify`、`differentiate`、`integrate`、`equivalence`、`numeric_integral`、`qmc_integrate`（1D-16D 准蒙特卡洛 Sobol/Halton）、`two_body_cross_section`、`integral_transform`、`series_sum`、`series_expand`、`matrix_algebra`、`dirac_trace`（最多 4 对哑指标）、`solve_equation`、`ode_solve`、`dimensional_check`（SI / 自然单位）与 `param_sweep`（1D 多曲线 / 2D 热图 + ECharts `plot_spec` + Matplotlib PNG/SVG）。长程仿真亦可通过常驻 `sidecar` 异步作业（`job_submit` / `job_status` / `job_cancel`）与受控 Python 脚本（`script_runner`）执行。字段例子参见 `examples/tasks/` 和 [计算范围](calculation-scope.md)。

通过 `source_blocks` 列出知识库 block ID 后，运行记录将保存当时的引用片段、哈希、出处与核查状态；引用不存在或源件损坏则停止计算。没有引用时仍可做自足的数学计算，但不能据此冒充文献结论。

输出 `run_path` 指向 `runs/` 内记录，含原任务、结果、假设、来源、时间及环境版本。包括失败结果，不覆盖旧运行。每次计算使用独立进程超时控制；这不是对所有资源消耗的操作系统级沙箱。

## 4. 追加核查记录

复制以下结构到项目内 JSON，填写具体证据后执行 `review-add`：

```json
{
  "block_id": "替换为实际块ID",
  "kind": "derivation",
  "status": "partially_checked",
  "reviewer": "核查人",
  "reviewer_type": "human",
  "scope": "只检查此处的变量替换",
  "evidence": "具体计算过程或运行记录的相对路径",
  "assumptions": ["明确写出约定"],
  "limitations": "未检查上游振幅与总归一化"
}
```

```powershell
.\scripts\mathskill.ps1 review-add review.json
```

通过工具提交的核查采用追加事件，不修改源文或片段。`show`、检索和运行证据显示核查历史。`transcription` 和 `derivation` 分开；AI 建议不能自己提升为已核查状态。这是本地使用者的署名声明，不是身份鉴权系统或机器证明；不要替他人虚构核查。目录所有者仍能手工修改事件 JSON，当前没有数字签名或不可篡改日志；`check` 主要检查来源/catalog/检索索引，不认证核查声明的真实性。

## 5. 向量与可选语义检索

LanceDB 已支持保存与查询真实向量；**没有安装或下载嵌入模型，因此默认只有词汇检索。**

预计算向量流程：先 `profile-add` 登记配置，再 `vector-add` 载入 `{ "profile_id": "...", "records": [{"block_id":"...","vector":[...]}] }`，随后用 `vector-search query-vector.json --profile ID` 查询 JSON 向量数组。手工向量只测试机制，不是语义能力。

```powershell
.\scripts\mathskill.ps1 profile-add examples/profiles/manual-vectors.json
.\scripts\mathskill.ps1 profiles
```

要用本地语义模型：单独安装可选依赖 `pip install -e ".[embeddings]"`（需要下载软件），准备项目内模型目录，填写 `examples/profiles/local-model.template.json` 的模型 ID、修订、维度、前缀与路径。然后运行：

```powershell
.\scripts\mathskill.ps1 profile-add my-local-profile.json
.\scripts\mathskill.ps1 embed --profile ID --target all
.\scripts\mathskill.ps1 search "问题" --mode hybrid --profile ID
.\scripts\mathskill.ps1 route "具体物理问题" --abstract-query "抽象数学结构与卡点" --profile ID
```

`--target all` 会将原文块向量（`catalog/vectors/`）与去背景化的方法论卡片向量（`catalog/card-vectors/`）分别编码到独立的 LanceDB 投影表中。适配器强制离线、关闭远程模型代码，不会自动下载模型。

模型名字、维度相同也不代表兼容；配置修改使用新 ID 并重新生成向量。模型权重变化不能悄悄沿用旧 revision。当前适配器由使用者保证模型目录与所填修订一致，尚无权重逐文件清单。

## 6. 调用与扩展 Skill

项目级 Skill 位于 `.agents/skills/math-research/SKILL.md`，在本项目中使用 `$math-research`，例如：

> 使用 $math-research，检索这一步所需的假设与公式，建立计算任务，实际运行并给出来源、单位和验证局限。

当前会话未刷新技能列表时，可明确让代理读取这个文件。技能没有安装到用户全局目录，也没有修改其他项目配置。

知识主要放在文献和 [知识卡模板](../templates/knowledge-card.md) 中；Skill 主文件保持精简。增加学科流程放其 references，增加计算能力则需要代码和回归测试，详见 [扩展指南](extending.md)。

## 7. 备份与迁移

先停止所有写入/计算，退出相关进程，然后复制项目。必须保留原件快照、catalog、运行记录、配置、代码、Skill 和依赖锁文件；索引可重建但不是删原件的理由。

另一台 Windows 机器应重建环境，不直接复用复制的 `.venv`：

```powershell
.\scripts\bootstrap.ps1 -Python python
.\scripts\mathskill.ps1 check
.\scripts\mathskill.ps1 rebuild
```

若已有 `.venv` 来自另一台机器，先由使用者移走或重命名它，再运行 bootstrap。安装器不会自动删除未知环境。Linux/macOS 可用 `python -m venv .venv`、`pip install -r requirements.lock` 和 `pip install --no-deps -e .`，但本轮只在 Windows 实测。

`check` 发现源件/片段被改动时不要盲目重建。`rebuild` 只修索引，不能修复篡改原件；受损而无法打开的 LanceDB 表会由 catalog 重新生成。

- 写入中途退出或断电：下次使用时自动完成或撤销这次写入，未写完的文献需要重新导入，已入库的不受影响。
- `could not check <文献>: <原因>` 表示检查进程本身失败（例如被系统终止），不代表该文献损坏，重新检查即可。
- 同一台机器上的两个程序可以使用同一个知识库，写入会依次等待；不支持活动目录网盘同步或多台机器同时使用。
- 方法卡片 ID 全库唯一。旧版本留下的重复 ID 会在重建时自动改名（原 ID 加文献后缀），两张卡片都保留。
