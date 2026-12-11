# Research Framework Implementation Plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans. User explicitly requests direct implementation without further design approval.

**Goal:** Deliver an extensible local knowledge-base + calculation engine + research Skill with runnable examples and reproducible tests.

**Architecture:** A project-root-aware Python package owns immutable source snapshots and readable catalog records. LanceDB is a rebuildable search index; a separate bounded worker evaluates validated mathematical JSON tasks. A project-local Skill orchestrates these tools without hidden network access.

**Tech Stack:** Python 3.12, LanceDB Embedded, SymPy, SciPy, pypdf, filelock, pytest, standard argparse/JSON.

**Spec:** `docs/framework-spec.md`; provenance principles from `docs/data-contract.md`.

## Global Constraints

- Do not mutate refer or the original PDF; no Git repository exists, so work in place without worktree/commit steps.
- `.venv` only for dependencies; no document uploads, cloud API, automatic model downloads or source execution.
- User instruction to directly build supersedes extra approval checkpoints. Keep a progress ledger, tests first, independent final review.
- Source paths and output records remain portable; writable paths must remain inside the selected project.
- Chinese human documentation, ASCII identifiers/code, no silent claims of complete physical verification.

## Review Focus

1. Path traversal, Windows drive/UNC/junction paths, existing user files: reject escape/overwrite.
2. Interrupted snapshot/index updates: preserve catalog and sources, detect stale index, rebuild safely.
3. Symbols, expression execution, non-finite values and slow integrals: validate and timeout, never eval raw inputs.
4. Cross-section normalization/threshold conventions: explicit assumptions, fixed scope, independent known integral.
5. Skill evidence discipline and model availability: no invented references/semantic search/proofs; test actual workflow.

## Shared Interfaces

`mathskill.core`: `MathSkillError(ValueError)`, `Project(root)`, `Project.init(root)`, `project.root`, `project.path(relative, must_exist=False)`, `project.lock()`, `project.config`, `atomic_json(path, value)`, `read_json(path)`, `sha256_file(path)`, `validate_id(value)`.

`mathskill.knowledge`: `KnowledgeBase(project)`, `ingest(source, document_id, title=None, origin_kind='literature') -> dict`, `list_documents() -> list[dict]`, `search(query, limit=5, document_id=None) -> list[dict]`, `verify() -> dict`, `rebuild() -> dict`, `get_block(block_id) -> dict`, `add_vectors(profile: dict, records: list[dict]) -> dict`, `vector_search(vector, profile_id, limit=5, document_id=None) -> list[dict]`. All vectors explicitly supplied; optional local embedding added by root adapter.

`mathskill.compute`: `execute_task(task: dict) -> dict` (validated synchronous worker implementation), `run_task(task: dict, timeout=30) -> dict` (bounded subprocess). Root saves task and result into portable run records with source validation. Errors must be JSON-compatible and not hang main process.

## Tasks

### 1. Project core and packaging (root)
- [x] Write failing tests for explicit-root init, repeat init, schema rejection, portable path/junction escape and atomic outputs.
- [x] Implement core, package metadata, local environment and launcher.
- [x] Run core tests. Preserve source-tree baseline hashes.

### 2. Knowledge and LanceDB (agent)
- [x] Write failing tests for immutable snapshots, repeat import/conflicting version, TeX/PDF location, literal exact identifier search, integrity/rebuild, copy to new root, vector profile mismatch.
- [x] Implement knowledge/ingestion/search modules; exclude sidecars/cache and no automatic folder-wide scientific relevance assumptions.
- [x] Run tests on real LanceDB; report limitations and review result.

### 3. Calculation engine (agent)
- [x] Write failing tests for whitelist parsing, symbolic identity, derivative/integral, numerical error/finite checks, timeout, two-body analytic reference and thresholds.
- [x] Implement parser, worker and operations, examples of scalar formulas and toy matrix element; no arbitrary code execution.
- [x] Run tests and independently review cross-section scope and normalization.

### 4. Research Skill (agent)
- [x] Run a baseline scenario without skill; identify missing project-specific command/workflow knowledge.
- [x] Author project Skill, focused references and example knowledge-card template. Do not install globally.
- [x] Validate skill metadata and forward-test against actual CLI once integrated.

### 5. CLI, embeddings and reproducible runs (root)
- [x] Write failing CLI tests for init/ingest/search/show/check/rebuild/profile vectors and calculation tasks with saved evidence.
- [x] Implement JSON-friendly CLI, optional local-only embedding adapter, run journal, doctor, export/backup conventions and examples.
- [x] Exercise full integration and foreign-CWD relocation; lock dependency versions.

### 6. Review and handoff (root + reviewer)
- [x] Whole-framework security/correctness review, fix actionable findings with regression tests.
- [x] Run full suite and smoke examples; verify refer hashes unchanged.
- [x] Update README/design status, user guide, extension guide and actual verification report. Clearly distinguish implemented from future specialized physics support.
