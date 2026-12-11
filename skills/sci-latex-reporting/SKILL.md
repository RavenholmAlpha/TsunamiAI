---
name: sci-latex-reporting
description: Use when writing formal mathematical derivation reports, LaTeX/Markdown research memos, scientific figure captions, or distilling reusable 4-tuple MethodCards in TSUNAMI Sci.
---

# Scientific LaTeX Reporting & MethodCard Curation

## Structure of a Reproducible Derivation Report

Every formal derivation or numerical analysis report produced in TSUNAMI Sci must separate **provenance**, **assumptions**, **executed calculations**, and **open uncertainties**:

1. **Conventions & Units Table**:
   - Explicitly declare metric signature (`(+,-,-,-)` vs `(-,+,+,+)`), unit system (`SI` vs natural units $\hbar = c = 1$), Fourier $2\pi$ convention, and symbol domains (real, positive, integer, complex).
2. **Evidence Anchors (Verbatim Only)**:
   - Cite literature formulas exclusively via verified `document_id` + `block_id` + page/line anchor returned by `sci_show`.
   - Mark origin kind clearly: `[literature]`, `[user_derivation]`, or `[ai_draft]`.
   - Never cite a `MethodCard` (`card_id`) or L0 `radar_id` as literature proof.
3. **Derivation & Executed Computation Trail**:
   - Render key equations in clean KaTeX-compatible LaTeX (`$$...$$` for display equations, `$...$` for inline symbols).
   - Attach exact `run_id` references for every symbolic or numerical result produced by `sci_compute`, `sci_plot`, or `sci_run_script`, preserving `scientific_status: "computed_not_independently_validated"` until independently cross-checked.
4. **Figures & Plots**:
   - Embed interactive `sci-plot` JSON blocks (with axis labels, physical units, error bars / confidence bands where applicable, and `formulaLatex`) alongside publication-grade Matplotlib PNG/SVG artifact paths.
5. **Verification & Limitations**:
   - Summarize independent cross-checks executed (dimensional check, analytic limits, convergence under refined tolerance or QMC replicates, `sci-verifier` findings).
   - List every untested assumption, failed route / negative result, and validity regime boundary explicitly.
6. **Live Solve Report Tools (`sci_report_*`)**:
   - In Solve Report mode, call `sci_report_init`, `sci_report_upsert_step` (with `step_id` `step-001..N`, `method_choice_reason`, `equations`, `run_ids`), and `sci_report_finalize` (including `failed_routes`, `open_questions`, and `candidate_method_card`) so the structured monograph renders natively in TSUNAMI Sci and compiles cleanly into offline standalone HTML / A4 PDF.

## Distilling Reusable 4-Tuple MethodCards

When a mathematical transformation generalizes beyond a single physical problem, call `sci_card_add` (`origin_kind: "ai_draft"`) with:
- `mathematical_form`: de-jargonized operator / integral / equation structure;
- `core_obstacle`: concrete analytic or numerical bottleneck;
- `transformation_effect`: structural reduction or convergence gain;
- `validity_regime`: exact applicability boundary or warning;
- `anchor_block_ids`: real immutable source block IDs;
- `context_domains`, `math_branches`, `techniques`: objective tags only — **never** include subjective `tier` or priority scores.
