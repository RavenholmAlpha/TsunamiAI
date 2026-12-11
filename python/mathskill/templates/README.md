# 填写模板

这些 Markdown 文件是人工整理材料的起点，不是数据库导入格式，也不是已经核验的数学结论。复制模板后再填写；不知道的写“未知”，暂时不适用的写“不适用”，不要为填满字段臆造推导、出处或证明。

1. `source-package.md`：每份具体版本的原文/LaTeX 与附件清单。相同论文家族可共用 `work_id`，不同版本或文件集合使用不同 `document_id`。
2. `research-goal.md`：一个待解决问题及预期结果，使用 `case_id` 关联原文和推导。
3. `derivation-record.md`：一条独立推导路线，使用 `record_id`，步骤用 `step_id`；保留失败尝试与尚未解决的疑点。

标识符应稳定；文献、问题和路线 ID 在资料库中唯一，`step_id` 只需在所属 `record_id` 内唯一，引用步骤时须带两者。示例格式为 `work-001`、`doc-001-v1`、`case-001`、`rec-001`、`step-001`。原始文件路径相对项目根目录记录，不写固定盘符；没有取得的附件明确记“缺失/未知”。引用具体出处优先写 `document_id` 和锚点：章节、公式号、物理 PDF 页码（从 1 开始）或 TeX 路径与行号。TeX 的 `\label` 可作定位线索，但不能据此认定印刷 PDF 页码。

区分“原文陈述”“用户推导”“AI 草稿”。AI 草稿须由人检查后才能提升核验状态；任何云端上传或调用默认不允许，除非之后明确获得授权。文件哈希、处理工具版本和自动时间戳留待实际实现自动生成，无需人工填写。

核验状态统一使用以下字面值：

- `transcription_status`：`not_applicable`（不适用）、`unreviewed`（未校对）、`checked`（已对照原文）、`disputed`（有争议）。标为 `checked` 时须记录核对范围、原件位置、核对人和日期，不能由一条已核对公式推及整篇。
- `derivation_status`：`not_assessed`（未评估）、`partially_checked`（部分检查）、`supported_under_assumptions`（在所列假设下有依据）、`disputed`（有争议）。`supported_under_assumptions` 必须记录依据/方法、假设与适用范围、核验人及日期；它不代表形式化证明。

机器记录的详细约定见 [数据与出处约定](../docs/data-contract.md)。这些模板不自动授予资料上传或外部处理权限。
