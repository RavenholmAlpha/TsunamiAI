---
name: sci-verification-discipline
description: Use when verifying derivations, numerical simulations, plots, and literature transcription checks in TSUNAMI Sci.
---

# Scientific Verification Discipline

## Never confuse computation with independent validation

- Every `sci_compute`, `sci_plot`, and `sci_run_script` execution is archived with `scientific_status: "computed_not_independently_validated"`.
- Numerical agreement at sample points is NOT a general symbolic proof.
- `equivalence` returning `unknown` is NOT proof of inequality; inspect `domain_conditions` and assumptions first.
- `transcription_status: "checked"` only confirms textual fidelity against the original PDF/TeX; it does NOT verify the derivation's mathematical validity.

## Required independent cross-checks

Before reporting a scientific result as corroborated under explicit assumptions:
1. **Dimensional check**: Run `sci_compute` with `operation: "dimensional_check"` (SI or natural units).
2. **Convention alignment**: Confirm metric signature (`(+,-,-,-)` vs `(-,+,+,+)`), Fourier $2\pi$ placement, and spin/color averaging factors across every cited `source_blocks` anchor.
3. **Limiting / special cases**: Evaluate analytic limits (e.g., $m \to 0$, $\xi \ll 1$, small-angle/large-argument asymptotics) and compare symbolic vs. independent numerical quadrature or tighter ODE tolerances (`rtol / 10`).
4. **Independent reviewer**: For Goal completion or high-stakes derivations, dispatch the `sci-verifier` sub-agent (which cannot edit your draft but can run independent `sci_compute` and `sci_plot` checks).
