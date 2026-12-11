# Implementation Ledger

Plan: docs/superpowers/plans/2026-11-06-research-framework.md

- User requests direct implementation of complete extensible framework; no further approval gate.
- Ruling: use existing non-Git directory in place, no Git initialization/worktree/commits; preserve user sources.
- Ruling: build a bounded useful 2->2 cross-section kernel, not a general QFT amplitude generator; extend by explicit tested operations later.
- Pre-flight: root owns core/CLI/packaging; knowledge agent consumes core; compute agent independent; Skill agent writes only .agents/skills and its references. Shared interface signatures are fixed in plan.
- Task 1 complete: core tests first failed on missing module, then passed. Project-local Python 3.12 environment installed, immutable config, path/root boundaries, locks and explicit policy checks implemented. Windows junction regressions pass; file symlink cases require account privileges.
- Task 2 complete: real LanceDB tests cover snapshots, idempotency, source/catalog tampering, metadata, literal/multiword lexical retrieval, float32 vector persistence, separate profiles, vector index rebuild and path boundaries. Source extraction keeps supported TeX environments and custom headings without executing them.
- Task 3 implemented; independent scientific review led to extra domain, narrow-feature quadrature and nonnegative-amplitude regression fixes. Final suite recorded in framework-verification.md.
- Task 4 complete: project-local Skill metadata validation, direct workflow trial and independent consuming-agent trial ran in separate temporary projects. No matched no-Skill behavioral control; not a formal reliability proof.
- Task 5 complete: CLI, optional local-only model adapter, append-only review commands, run evidence, examples, Windows scripts and pinned environment. No model weights installed; no claim of semantic retrieval quality. Root store initialized empty.
- Task 6: independent code review completed, fixes integrated; final verification report holds exact final counts and residual limitations.
- Ruling: keep lexical retrieval as a clear offline baseline and expose semantic retrieval only with explicit configured local model/precomputed vectors; avoids disguising hash/test vectors as semantics.
- Ruling: no full index-generation transaction in v0.1; prevalidate rebuild data before projection writes, fail closed on drift, preserve catalog and rebuild after interruption. A process crash mid-LanceDB-write can require recovery, disclosed in guide.
- Ruling: local review events are user declarations, not signed or authenticated verification. API appends but folder owner can hand-edit records; disclosed rather than claiming tamper-proof audit.
- Ruling: retain old planning documents as historical roadmap, add current scope/status pointers rather than deleting prior work.

- Final verification: `.venv/Scripts/python.exe -m pytest -q` -> 131 passed, 3 symlink-permission skips (27.37s). `pip check` clean. Skill quick_validate valid. Independent mathematical repros fixed, numerical caveats disclosed. Final refer tree/PDF hashes unchanged; 22 Markdown link/fence checks passed. Root catalog remains empty.
