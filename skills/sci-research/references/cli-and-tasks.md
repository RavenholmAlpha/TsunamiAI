# CLI and task reference

Run from an environment with this project installed (its `.venv`), with an explicit project path. Consult `python -m mathskill --help` and `<subcommand> --help` for live flags. All `SOURCE` and JSON paths are **relative to the managed project root**.

## Core commands

```text
python -m mathskill --project PATH init
python -m mathskill --project PATH doctor
python -m mathskill --project PATH check
python -m mathskill --project PATH rebuild
python -m mathskill --project PATH documents
python -m mathskill --project PATH sections [--document ID]
python -m mathskill --project PATH show BLOCK_ID
```

## Ingestion, L0 Discovery Radar, and Dual-Track Method Cards

```text
# L0 Read-Only Discovery Radar (for scanning 2,000+ uncurated papers without copying snapshots)
python -m mathskill --project PATH radar-scan SOURCE_DIR [--batch-id ID]
python -m mathskill --project PATH radar-list [--batch-id ID]

# L1 Managed Snapshot Ingestion (supports --doc-role and --defer-index for fast batching)
python -m mathskill --project PATH ingest SOURCE --id ID [--title TEXT] [--work-id ID] [--version-label TEXT] [--relations JSON] [--origin literature|user_derivation|ai_draft] [--doc-role auto|paper|review|textbook|derivation_note] [--defer-index]

# Objective 4-Tuple Method Cards (Track 2: mathematical_form, core_obstacle, techniques, transformation_effect)
python -m mathskill --project PATH card-extract [--document ID]
python -m mathskill --project PATH card-add CARD_JSON
python -m mathskill --project PATH cards [--document ID]
```

- `radar-scan` inspects only lightweight file envelopes (title, abstract, first/last pages, outline headings, parse quality) in read-only mode. Entries have `citable_as_evidence=false` and `ingestion_stage="radar_only"`. Promote relevant files to L1 via `ingest` before citing.
- `card-extract` builds section-level objective `MethodCard`s (`origin_kind="heuristic_index"`). `card-add` registers curated `ai_draft` cards (`templates/method-card.json`), rejecting subjective `tier` fields and requiring valid `anchor_block_ids`.

## Retrieval and Three-Channel Dynamic Routing

```text
# Direct single-list search
python -m mathskill --project PATH search QUERY [--limit N] [--document ID] [--mode lexical|fts|semantic|hybrid] [--profile ID] [--lex-weight 0.5]

# Three-Channel Dynamic Router (Relevance vs. Framework Bridge vs. Cross-Domain Inspiration)
python -m mathskill --project PATH route RAW_QUERY \
  [--abstract-query STRUCTURAL_QUERY] \
  [--context-domain DOMAIN] \
  [--lambda-inspire 0.35] \
  [--mmr-diversity 0.45] \
  [--slots 3,2,3] \
  [--profile ID] \
  [--include-radar] \
  [--exclude-same-context]
```

- **Channel A (`channel_a_relevance`)**: Direct relevance over raw blocks (Hybrid BM25 + Vector RRF when `--profile` is supplied; Lexical + BM25 RRF otherwise), enriched with parent section metadata and extracted document `conventions`.
- **Channel M (`channel_m_framework`)**: Synthesis sections from reviews/textbooks (`doc_role` in `review`/`textbook`), surfacing regime criteria (`validity_regime`), foundational caveats, and unit/metric `conventions`.
- **Channel B (`channel_b_inspiration`)**: Cross-domain `MethodCard`s scored by $\text{Sim}_{\text{method}}(q_{\text{abs}}, c) - \lambda \cdot \text{Sim}_{\text{surface}}(q_{\text{raw}}, c)$ and diversified across `techniques` via MMR (`--mmr-diversity`). Follow `anchor_block_ids` with `show` to inspect verbatim source equations.

## Vectors and Local Embeddings

```text
python -m mathskill --project PATH profile-add PROFILE_JSON
python -m mathskill --project PATH profiles
python -m mathskill --project PATH embed --profile ID [--document ID] [--target blocks|cards|all]
python -m mathskill --project PATH vector-add VECTORS_JSON
python -m mathskill --project PATH card-vector-add CARD_VECTORS_JSON
python -m mathskill --project PATH vector-search QUERY_VEC_JSON --profile ID [--limit N] [--document ID]
```

## Reviews and Bounded Calculations

```text
python -m mathskill --project PATH review-add REVIEW_JSON
python -m mathskill --project PATH compute TASK_JSON [--timeout 30]
```

- `source_blocks` in `compute` tasks must reference verified source `block_id`s (never `card_id` or `radar_id`).
- Task JSON accepts `"domain": "real" | "complex"` (default `"real"`). Set `"domain": "complex"` when using `I`, complex wavefunctions/phases, `hankel1`/`hankel2`, `Ynm`, or `pauli_basis` / `dirac_basis`.
- Multi-argument special functions include `besselj(nu,z)`, `bessely`, `besseli`, `besselk`, `hankel1`, `hankel2`, `jn`, `yn`, `airyai`, `airybi`, `laguerre`, `assoc_laguerre(p,alpha,x)`, `lg_mode_radial(p,l,r,w)`, `hermite`, `legendre`, `assoc_legendre`, `Ynm`, `chebyshevt`, `chebyshevu`, `gegenbauer`, `jacobi`, `gamma`, `beta`, `factorial`, `binomial`, `hyper1f1`, `hyper2f1`, `erf`, `erfc`, `Ei`, `Si`, `Ci`, `fresnels`, `fresnelc`, `KroneckerDelta`, and `Heaviside`.
- Supported operations (see `docs/calculation-scope.md` and `examples/tasks/` for exact schemas):
  - `simplify`, `differentiate`, `equivalence`
  - `integrate` (supports `limits: ["0", "oo"]` / `["-oo", "oo"]`, multi-step `integrations: [{variable, limits}]`, and built-in $2\pi$-periodic Jacobi-Anger / Bessel angular reduction)
  - `numeric_integral` (SciPy special-function + complex + infinite-interval + 1..3D `integrations` + Bessel-zero oscillatory subdivision)
  - `integral_transform` (`fourier`, `inverse_fourier`, `hankel`, `laplace`, `mellin`, `plane_wave_delta`, `graf_addition_expand`)
  - `series_sum` (finite or `["-oo", "oo"]` harmonic sums with `KroneckerDelta` collapse)
  - `matrix_algebra` (general $M\times N \le 16\times 16$ matrices & column vectors/spinors, `pauli_basis`, `dirac_basis` requiring explicit `representation` and `metric`, `dagger`, `dirac_bar`, `trace`, `det`, `inv`, `commutator`, `anticommutator`, `kron`, `inner`)
  - `dirac_trace` (representation-independent 4D Clifford trace with explicit `metric`, `four_vectors`, `indices`, `slash(p)`, `gamma_up(mu)`, `gamma_down(mu)`, `gamma5`, and `dot_rules`)
  - `two_body_cross_section` (restricted to on-shell vacuum CM 2->2 azimuthal-symmetric scattering with supplied averaged `|M|^2`).
