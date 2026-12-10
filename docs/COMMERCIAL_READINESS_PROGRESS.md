# Commercial Readiness Improvement Log

## Scope

Active objective: improve TSUNAMI end to end. This log records verified increments, not a claim that the product is commercially ready. Preserve pre-existing worktree changes. No commits requested.

## Round 1: Native Tool Selection

Implemented:
- Desktop execution now explicitly selects read/edit/write/grep/find/ls plus PowerShell on Windows or Bash elsewhere.
- Plan mode and tool-disabled startup behavior remain unchanged.
- System prompt describes native tools and no longer claims that working directory or approvals are an OS sandbox.
- Existing compatibility tools remain available; removal requires checking dependent callers and fixtures.

Verification:
- `npm run typecheck`: passed.
- Focused Biome checks on new policy, prompt and test files: passed.
- Three focused test files, 12 assertions/tests: passed using Electron as Node, including a real Engine RPC request to a local fake model endpoint. No paid provider used.
- Tests cover platform selection, actual child argv for execute/plan/disabled, prompt behavior, built-in skills, and tools sent by the real Engine.

Environment:
- System Node 24.8.0 requires native ABI 137; installed better-sqlite3 uses Electron ABI 139.
- Running the Skills database tests with system Node failed for that reason. Do not rebuild dependencies blindly: this would replace the native module used by the desktop app.
- Working test invocation:

```powershell
$env:ELECTRON_RUN_AS_NODE='1'
& .\node_modules\electron\dist\electron.exe node_modules/vitest/vitest.mjs run --config vitest.config.ts tests/engine-context.test.ts tests/engine-tool-policy.test.ts tests/builtin-skills.test.ts
```

## Round 2: Real Permission Boundary

Implemented:
- Generated permission module rejects missing/blank/non-string/NUL-containing file paths for required-path tools and malformed shell commands, even in yolo mode.
- Optional search/list paths still default to the project root; explicitly invalid paths are rejected.
- Approval transport failures return an explicit blocking result. Only boolean `true` authorizes execution.
- Role allowlists and plan-mode restrictions remain enforced before approval.

Verification:
- Six focused test files, 24 tests passed using Electron as Node: permission extension, subagent permissions, dangerous commands, tool startup, real Engine model request and API-key scrubbing.
- Typecheck and focused test-file Biome checks passed.
- Correction to the earlier audit: `tests/permission-extension.test.ts` already exercised the generated module. This round expands existing coverage rather than inventing the first real-path test.

Remaining security limits:
- Mode semantics are unchanged: auto/full/yolo do not universally request approvals for MCP; changing this needs an explicit tool-risk policy.
- Lexical path checks are not symlink/junction containment; shell execution is not OS-isolated.
- Approval validation does not prove the absence of indirect-command escapes or network side effects.

## Round 3: Disabled Tool Boundary

- Fixed compatibility tool registration when `enableTools` is false.
- Disabled runs now pass an empty role allowlist to the generated permission hook, preventing unexpected tool calls in addition to removing schemas.
- MCP and Vault already gated registration on `enableTools`; no unrelated changes to those paths.
- Real Engine local-provider test configures disabled tools together with compatibility aliases and MCP: model gets no tool schemas, generated permission module registers no aliases, and no MCP extension is generated.
- 21 focused tests passed; typecheck passed; test-file Biome formatting corrected and checked.
- Engine omits Skills descriptions when tools are disabled; tests now preserve that behavior.
- On Windows, pipe Electron test output through `Out-Host` and propagate `$LASTEXITCODE` to wait reliably for the GUI-subsystem executable.

## Round 4: Physical Target Path Checks

- Added generated path policy with native home/@/file-URL/Windows shell-drive/Unicode-space normalization and separate literal semantics for compatibility tools.
- Explicit target checks now compare both lexical containment and canonical filesystem paths, including the nearest existing ancestor of a new file.
- Dangling links and unresolved filesystem errors fail closed rather than silently falling back to lexical paths.
- Tested external/internal Windows junctions, a junction project root, missing nested files, dangling links, home paths, file URLs and drive aliases.
- 25 focused tests passed; typecheck passed after correcting one fixture string-index type error; focused Biome checks passed.
- Remaining: TOCTOU replacement races, recursive traversal through child links, shell access, macOS read-path fallback variants and real OS isolation. This is selected-target approval hardening, not a filesystem sandbox.

## Round 5: Full Product Regression and Diagnostic Redaction

- Exported diagnostic strings and disk log lines now redact common authorization values, provider tokens, JWTs, PEM private keys, URL credentials/query secrets and secret assignments. Existing key-name redaction remains. This is best-effort pattern matching, not a guarantee for arbitrary secrets.
- Full regression exposed a round-1 integration regression: Engine --tools is a registry allowlist, so explicit native names also hid extension tools. Fixed startup to include enabled compatibility, Vault and MCP/agent bridge tool names. Subagent lifecycle tests now pass.
- Updated obsolete system-prompt expectations; quota fixtures mock fetch offline by default instead of contacting production endpoints.
- Initial broad run under Electron-as-Node could not use safeStorage. Stopped it, then used the existing insecure-secret fallback ONLY in the test process for temporary fixture credentials. Product defaults were not weakened.
- Final full root product suite: 142 files passed; 681 tests passed, 2 skipped, 683 total; exit 0. This is not the full upstream Engine suite.
- Typecheck passed. Focused lint checks passed after normalizing quota-test formatting.
- Full-suite command: `$env:ELECTRON_RUN_AS_NODE='1'; $env:TSUNAMI_ALLOW_INSECURE_SECRETS='1'; & .\\node_modules\\electron\\dist\\electron.exe node_modules/vitest/vitest.mjs run --config vitest.config.ts --maxWorkers=2 | Out-Host; exit $LASTEXITCODE`
- Audit corrections: native grep/find do not explicitly pass follow-symlink flags; no recursive escape was demonstrated. Smooth host restart/projection tests pass, so blanket claims of no Smooth recovery are inaccurate; distinguish specific resume APIs.

## Round 6: Credential File Protection and OS-Keyring Smoke

- SecretStore treats only ENOENT as first run; malformed JSON, invalid record shapes/base64/IV/tag sizes and filesystem read failures now block access and mutations without overwriting the file.
- All records validate before publishing the in-memory map. Failed loads can retry after external repair.
- Added corruption/no-overwrite, no-partial-map, repair/retry and read-error tests.
- Focused credential/OAuth/MCP regression: 28 passed, 2 skipped. Typecheck and focused Biome checks passed.
- Added `tests/electron-secrets-smoke.ts`. Bundled as ESM with esbuild and ran in a REAL Electron main process, with both ELECTRON_RUN_AS_NODE and TSUNAMI_ALLOW_INSECURE_SECRETS absent: safeStorage available, ciphertext record mode electron, no test plaintext on disk, cold-store readback and deletion PASS.
- CJS bundling was unsuitable because SecretStore uses import.meta.url; ESM smoke build resolves it correctly. Smoke used a temporary directory and synthetic secret only, and removed the directory afterward.
- This verifies local development Electron/Windows keyring behavior, not the packaged application on every user account.

## Round 7: Credential Commit Consistency

- Serialized each mutation against a fresh copy of committed values. Publish the in-memory map only after successful file replacement.
- Failed set/delete preserves the previous in-memory and on-disk record; failed mutations cannot leak into later queued writes.
- Partial temporary writes are cleaned on write failure; cleanup failure no longer masks the original error.
- Four fault-injection cases cover failed set/delete rename, failed-first concurrent writes and partial disk write failure. All use synthetic credentials in temporary directories.
- 23 focused credential/OAuth/MCP tests passed; typecheck and focused Biome checks passed.
- Remaining limits: per-instance serialization does not solve multiple independent processes writing the same credential file, and atomic replacement alone does not guarantee power-loss durability.

## Round 8: Offline Search Resource Pipeline

- Confirmed no rg.exe/fd.exe in workspace and no installer resources for them; Engine offline mode previously relied on PATH or per-agent bin.
- Added explicit reviewed-source staging script: validates Windows x64 manifest and SHA-256 for rg.exe, fd.exe and LICENSES.txt, without downloading or discovering arbitrary PATH executables.
- Installer command stages first and includes only the four expected resource files.
- Packaged Engine startup validates both executables before copying into its private bin. Development Engine and tool-disabled runs retain prior behavior.
- Four runtime/staging CLI tests passed, plus six Engine startup/model request regressions; typecheck passed. Focused Biome checks passed.
- Real rg/fd binaries are still absent. Synthetic integrity tests do not prove executable validity, provenance or offline search. See docs/OFFLINE_SEARCH_TOOLS.md for bundle format and release checks. Package command intentionally fails without reviewed input.
- Manifest hashes detect changed contents, not malicious replacement of both manifest and executable; signed release distribution is still required.

## Round 9: Complete Approval Argument Review

- Added an expandable approval component preserving a short preview while exposing the complete operation and all JSON arguments as escaped text.
- Integrated into the existing approval banner with event-keyed reset for queued approvals. No changes to approve/reject policy.
- Keyboard expansion and 1440px/390px overflow checks passed; inspected the narrow component screenshot. These are component fixtures, not installed desktop screenshots.
- 20 UI/approval/workspace tests passed; typecheck and focused Biome checks passed.
- Corrected earlier onboarding finding: Welcome is rendered only without a selected project, so its project-next state alone is not proof of broken progress tracking. No speculative onboarding rewrite performed.

## Round 10: Exact-Operation Session Grants

- Replaced broad tool/program-name grants with SHA-256 keys over the tool, full argument payload and risk description. Changing subcommands, interpreter code, cwd, file path or content requires a new matching approval.
- Compound shell expressions and out-of-project requests remain non-memorable. Hashes prevent grant events from echoing raw argument secrets.
- Resolved approvals cannot establish grants via repeated approve IPC; only pending approvals can be remembered.
- Updated UI label/tooltip to describe identical-operation grants rather than entire-tool grants.
- 16 focused approval/browser/Host tests passed; typecheck passed; focused test lint passed after import ordering correction.
- Limit: exact command text is not a semantic guarantee when executable/script contents or environment change; OS isolation and stronger policy remain necessary. Grants are volatile and session-scoped.

## Round 11: Bounded Diagnostic Log Writes

- Serializes per-instance log rotation and append operations; oversized redacted entries are truncated at UTF-8 boundaries with a marker.
- Validates positive integer resource limits. Propagates stat/rotation errors other than missing files, instead of silently appending beyond limits.
- Failed queue items do not prevent later retries. Concurrent regression confirms retention order and per-file caps.
- 28 diagnostic/Host tests passed; typecheck and focused lint passed. Fixed an off-by-one test fixture length exposed by initial run.
- Limits: no cross-process log locking, no total pending-queue memory budget, and no promise that arbitrary secret formats can be detected.

## Round 12: External MCP Approval and Bridge Validation

- External mcp_* tools now require approval in auto as well as ask mode. Untrusted server hints do not bypass this; full/yolo behavior remains explicit and unchanged. Internal agent bridge tools are not mcp_-prefixed and remain unaffected.
- Loopback call endpoint rejects null/array/scalar payloads and non-object arguments with HTTP 400, preserving omitted arguments as {}.
- Synchronous provider throws are handled as HTTP 500 rather than escaping the request handler. Verified a normal call succeeds afterward.
- 27 MCP/Engine/permission/subagent tests passed, typecheck passed, focused lint passed after import sorting.
- This is Engine tool-call approval, not isolation of the MCP server process or authentication beyond the existing per-run bearer token.

## Round 13: MCP Routing Identity

- Model-facing MCP names now combine a bounded readable label with a stable 128-bit SHA-256 suffix of the original server/tool tuple. Names remain within 64 ASCII characters and preserve the mcp_ policy prefix.
- Validates server ownership/non-empty names and rejects duplicate declarations. Routing cache is published only after complete successful discovery.
- Tests cover punctuation/separator collisions, long names, stable names independent of discovery order, original-target dispatch and preservation of previous routing after failed discovery.
- 13 MCP/Host/subagent tests passed; typecheck and focused Biome checks passed.
- Compatibility note: model-visible names change; manually configured role allowlists must use newly discovered names. Original MCP server tool names and IDs are unchanged. No fallback to ambiguous legacy aliases.

## Round 14: Read-only Independent Verifier

- Added built-in verifier role with explicit read-only tools, shared workspace inspection and no subagent spawning.
- Role instructions require findings/evidence/remaining verification, distinguish supplied logs from executed tests, and forbid treating no findings as proof or automatically approving merges.
- Parent agent tool description explains the evidence to supply. Existing role override conventions remain supported.
- Actual Host/Engine local-model fixture confirms verifier instruction delivery and read-only schemas with no shell/edit/delegation tools.
- 30 subagent role/tool/service/permission/Host tests passed; typecheck and focused Biome checks passed.
- Not a test executor or mandatory merge gate. Shared workspace is a live view, not an immutable snapshot; evidence must identify its revision. Automated verification workflow remains outstanding.

## Round 15: Truthful Worker Verification State

- Fixed coordinator monitor/review treating successful execution plus git diff success as verification. Results now expose diffAvailable separately and remain unverified without evidence.
- Completion events no longer promote verified; reducer also ignores legacy completion verified=true because it encoded the same unsupported inference.
- Successful tasks display Verification pending / 待验证 instead of a false verified badge.
- Real worktree with a synthetic successful worker checks both completion event and review return semantics. 20 multi-agent/Goal/UI tests passed; typecheck passed.
- No test runner or merge gate added yet. This corrects an existing false-positive status rather than claiming a completed verification workflow.

## Round 16: Complete Batch Worker Review Diff

- Batch worker captures baselineTree before Engine starts. Completion and review compare this fixed baseline to a temporary-index snapshot of the full current worktree, instead of plain unstaged git diff.
- Includes committed, staged, unstaged and untracked changes; ignored files remain excluded. Review disables external diff/textconv and validates tree object IDs.
- Completion events expose baseline identity and diff availability without claiming verification.
- Real Git test covers all four change states and verifies the actual index bytes and status are unchanged. 14 Git/worktree/batch tests passed; typecheck passed.
- Scope: MultiAgentCoordinator only. SubagentService's separate summarizeDiff path still needs the same treatment. Git object retention, immutable current evidence and cross-session baseline persistence need further work.

## Round 17: Model-Launched Subagent Review Baseline

- Worktree subagents now snapshot launch state under a checkpoint ref and persist its commit as baselineRevision in the existing JSON record.
- Completion diff and NUL-delimited file list compare against that baseline using the same captured current tree; committed and untracked files no longer disappear.
- Missing/invalid baselines (including old records) explicitly report Diff unavailable rather than an empty/no-change summary.
- Integration fixture verifies persisted baseline plus committed and untracked files in the parent result. 22 subagent/recovery/merge/Git tests passed; typecheck passed.
- Follow-up turns compare cumulatively against launch state. Diff summary still has the existing 6000-character truncation marker; checkpoint retention/cleanup and on-demand full evidence remain outstanding.

## Round 18: Approval Before Merge Side Effects

- Found and fixed staging/committing worker changes before human merge approval. Approval now precedes real-index changes and commits.
- Only successful terminal workers can merge. Records parent HEAD, worker HEAD and worker content before approval; rejects changed status/workspace/branch/revisions/content or dirty parent after the approval wait.
- Checks git add failure instead of blindly proceeding to commit.
- Denial regression verifies worker HEAD, real index bytes and status are unchanged. Parent/worker edits inside the approval callback reject merge. 28 subagent tests passed; typecheck and focused lint passed.
- Snapshot creation before approval writes Git objects but does not stage/commit onto worker branch. Cross-process mutation after freshness checks remains a race; not a filesystem transaction.
- Planned paginated review tool was deferred to prioritize this discovered side-effect bug.

## Round 19: Paginated Subagent Review Tool

- Added review_agent to parent model tools, backed by SubagentService.reviewDiff with owner-session checks and finished-worktree requirement.
- Returns a bounded diff page (default 6000, maximum 12000 UTF-16 characters), baselineRevision/currentTree, totalCharacters and nextOffset. Avoids splitting surrogate pairs at generated page boundaries.
- Continuation requires expected_tree; changed current content rejects the page instead of mixing versions. Review never marks verified or authorizes merge.
- Real Git fixture reconstructs a diff beyond the summary limit, sees the last line, rejects other parents and stale pages, and verifies model-tool forwarding. 13 subagent/Engine tests passed; typecheck and focused lint passed.
- Limits: Git still materializes the diff with the existing 8MB subprocess cap; this is bounded context pagination, not arbitrary-size streaming. Post-restart access to completed child records still depends on service rehydration.

## Round 20: Terminal Subagent Recovery

- Recover now rehydrates completed/failed/cancelled records as well as active records. Terminal entries do not resume runs or re-emit completion notifications.
- Results for rehydrated terminal records are read lazily from stored messages and the baseline/worktree, rather than requiring an in-memory completion promise.
- Integration recreates the service over persisted records, reviews/waits for a completed worker, rejects foreign-parent access, then merges after approval. Repeated recovery is idempotent with no duplicate notifications.
- 25 recovery/review/lifecycle/merge tests passed; typecheck and focused Biome checks passed.
- Scope: service/store recovery and real Git operations, not full installed desktop restart UI acceptance. Saved terminal error details and deleted-worktree historical evidence still need attention.

## Round 21: Full Regression and Durable Error Causes

- Full root product regression before final error-persistence edit: 150 files passed, 722 tests passed, 2 skipped, exit 0. Used Electron-as-Node with test-process-only secret fallback; no product default was weakened.
- Saved terminal subagent error causes (including uncertain tool outcome and timeout) on the record; clear prior errors when starting another turn. Rehydration now retains the cause.
- After that edit: 17 focused recovery/lifecycle tests passed; typecheck and scoped lint passed.
- Global npm run lint is NOT passing: 80 diagnostics, classified by Biome summary as 77 formatting entries and 3 import-order entries. Includes existing line-ending drift plus touched files. No global autofix applied because it would rewrite unrelated dirty files.
- Next engineering step: normalize formatting deliberately in a separate reviewed mechanical batch and re-run whole lint/tests, without altering behavior or reverting user changes.

## Round 22: Mechanical Format and Import Normalization

- Ran Biome format only on product src/tests (77 files normalized), then safe import sorting for the three reported files. No functional refactor or user-change revert.
- Added product-scoped .gitattributes LF rules to prevent Windows checkout drift against Biome's LF requirement. Upstream engine uses its own attributes.
- Inspected representative non-EOL formatter diffs: line wrapping and import ordering only.
- Whole npm run lint passed (292 files); npm run typecheck passed.
- Whole product regression after cleanup: 150 files passed, 722 tests passed, 2 skipped, exit 0. No installer build or commit performed.

## Round 23: Read-only PR Check Details

- Existing gh pr list rollup now preserves per-check names, state, raw conclusion and safe HTTP(S) detail URLs; rejects credential-bearing/unsafe URL schemes and malformed rollup rows.
- PR panel exposes expandable CI details with localized labels and open-detail actions. Zero reported checks are unknown, not green passed.
- No new network API or GitHub mutation; data flows through existing read-only listPullRequests endpoint.
- 10 parser/PR/UI/Host-contract tests passed, typecheck and focused lint passed. Browser component fixtures verified keyboard expansion and 390px/1440px width; narrow screenshot inspected.
- Not full CI log retrieval, review comments, automatic repair or a real-account GitHub integration acceptance run. No installed UI rebuild yet.

## Round 24: PR Project-Switch Race Isolation

- PR state is keyed by project, list requests have monotonic generation checks, and unmounted views ignore late create/list success and errors.
- Create requests have a synchronous duplicate-submit guard. Old creation completion cannot clear the new project's draft or show its URL there.
- Two real React/Playwright delayed-response tests passed; previous PR panel/check component tests also passed. Global lint (296 files) and typecheck passed.
- Initial Vite fixture accidentally hit application fallback routes; replaced with existing esbuild + isolated HTTP fixture pattern, not longer test timeouts.
- Tradeoffs: switching project resets unsaved PR form state; remote creation already submitted is not cancelled by navigation. A persistent per-project draft/operation notification center remains future work.

## Round 25: Preserve Tracked Ignored Files in Snapshots

- Temporary worktree snapshots now seed from a copy of the actual Git index before adding current content. Tracked files matched by new ignore rules and force-staged ignored files are retained, while ignored untracked files remain excluded.
- Actual index remains untouched; works for linked worktrees because Git resolves its index path.
- Tested standard/split index, restored tracked ignored content, exclusion of ignored untracked logs, unborn repository, byte-exact CRLF round-trip and complete review diffs.
- Initial 8 Git tests passed; added CRLF case and reran all 6 snapshot cases. Another 12 review/merge/batch regressions passed. Global lint and typecheck passed.
- Sparse checkout, submodule content and custom clean/smudge filter behavior are not certified by these tests.

## Round 26: Product Build and Compiled Host Smoke

- Initial npm run build failed during Vite transform with Node heap OOM. Retry with 6GB heap passed the full chain (renderer, Electron TypeScript, preload, Vault build/bundle, Playwright browser staging).
- build:renderer now invokes Node with an explicit 6144MB heap budget. Re-ran that script with NODE_OPTIONS removed; passed in about 32 seconds.
- Added compiled-host-smoke.ts: launches freshly compiled desktop/main via real Electron using a temporary data directory, checks authenticated Host IPC, embedded Vault availability, and synthetic API credential persisted in electron OS-protected mode with no plaintext. Passed; test Host terminated and temporary data removed.
- Whole lint (297 files) and typecheck passed. No NSIS installer or user app data changes.
- Remaining build warnings: main renderer ~1.1MB, lazy editor chunk ~4MB, TypeScript worker ~7MB. Heap budget fixes build reproducibility on this machine, not bundle-size or low-memory-machine performance.

## Round 27: Deferred Terminal Runtime

- TerminalPanel uses type-only xterm imports; runtime and CSS load when the panel mounts. Delayed completion ignores unmounted panels; existing text fallback handles chunk failures.
- Browser fixture verifies no terminal-runtime request before opening, real xterm keyboard forwarding after loading, unmount cleanup, and fallback command forwarding when the runtime request is blocked.
- Seven terminal tests passed, with fallback added and rerun afterward. Whole lint (300 files), typecheck and production renderer build passed.
- Measured main JS: 1125.25KB -> 793.54KB (~29.5% lower); gzip 329.95KB -> 245.32KB. Terminal JS ~331.27KB now deferred; initial CSS reduced by ~5.2KB.
- This reduces eager loading, not total application weight. Editor ~4MB and TypeScript worker ~7MB warnings remain; no claimed measured startup-latency improvement yet.

## Round 28: Project-Scoped Terminal Views

- Keyed terminal view state/instances by project; late startup from previous project cannot become the current project's active terminal or command destination.
- xterm onData checks current session liveness rather than its creation-time closure; exited terminals no longer receive new input.
- Browser fixture delays project A startup, switches to B, releases old response, and verifies only B receives input. Also asserts view unmount/project switching does not kill Host terminals, and input after exit is blocked.
- 12 terminal/dock tests passed; whole lint (300 files) and typecheck passed.
- Host terminals remain alive intentionally for later reconnection. View drafts/history are reset on project change; cross-project terminal draft persistence is not implemented.

## Round 29: Ambient Engine Credential Environment

- Extracted the existing Skills credential-name filter into child-environment.ts; Skills API re-exports it unchanged.
- Engine now filters merged ambient/override environment before injecting the selected provider key via the existing transient channel. The generated extension still removes that selected key before shell child processes inherit env.
- Actual child-process fixtures confirm ambient and override synthetic secrets are absent while PATH and normal markers survive and Host env is unchanged. Selected provider API-key and Codex OAuth tests still pass.
- 18 Engine/Skills/subagent tests passed; whole lint (301 files) and typecheck passed.
- Compatibility: project commands relying on credential-named ambient variables no longer inherit them through Engine. Explicit user-approved secret injection is not implemented. Pattern matching does not cover every secret-bearing value, files or OS credentials; no OS sandbox claim.

## Round 30: Recovered Worker Concurrency

- Recovered active child runs now occupy their parent's existing concurrency slots until completion or error, preventing post-restart spawning from ignoring in-flight work.
- Missing run records and synchronous resume failures become durable failed results immediately rather than waiting for the task timeout or escaping Host recovery.
- Regression holds one recovered worker under maxConcurrent=1, verifies no new start until it finishes, then verifies slot release. Additional missing/resume-error fixtures pass.
- 24 recovery/lifecycle/Host tests passed. Global lint passed; typecheck passed after correcting a fixture excess-property type error.
- Limits remain per parent rather than a global process budget; previously active runs are not killed just because configured limits were lowered.

## Round 31: Review Evidence After Worktree Cleanup

- Cleanup snapshots final worker contents under a retained checkpoint ref and stores archivedReviewRevision before deleting worktree. Failure to archive preserves the worktree; failed deletion no longer silently clears its record.
- review_agent and recovered terminal summaries can use immutable archived Git objects after worktree removal. File names and diff use the same recorded tree.
- Recovery test merges/removes worker, modifies parent content, restarts service and confirms historical diff/tree/file list remain unchanged.
- 15 review/recovery/merge/Git tests passed; global lint and typecheck passed.
- Retention increases Git object storage. No expiry/deletion UI yet; historical lookup still relies on an accessible parent repository, so nested parent-worktree removal needs a stable common-repository locator. Cleanup failure after successful merge also needs distinct outcome reporting.

## Round 32: Merge Success Versus Cleanup Failure

- Persist mergeApplied/mergedCommit immediately after successful Git merge. Subsequent cleanup failure returns merged=true with cleanupWarning, not a false merge failure.
- Repeated merge requests (including after service recovery) return stored outcome without reapplying Git merge or asking approval again.
- Goal and dock agent actions show Merged; cleanup pending warnings. Already-merged workers reject further coding turns; later successful cleanup clears the warning.
- Fault-injection verifies applied parent content, retained worker on failed deletion, persisted warning and no second merge after recovery. 32 merge/recovery/tool/UI tests passed; whole lint and typecheck passed.
- Git merge and database write are not one transaction: a crash between them still requires future intent/outcome reconciliation. Branch deletion failures and dedicated cleanup retry UX remain to improve.

## Round 33: Parent-Workspace Merge Serialization

- Serializes child merge operations by canonical parent-workspace realpath (case-normalized on Windows) within SubagentService.
- Guard covers preconditions, human approval, staging/commit, Git merge and cleanup; concurrent request returns a clear in-progress reason before a second approval.
- finally releases the guard on denial, thrown approver error and normal completion.
- Regression holds first approval open, rejects concurrent second request without invoking its approver, then verifies denial/error release and later successful merge. 22 merge/recovery/tool tests passed; whole lint and typecheck passed.
- Not cross-process locking and not a lock on arbitrary parent workspace writes. External Git changes still rely on existing freshness checks and Git's own locking.

## Round 34: PR Entry From Source Control

- Added pull-requests as an independent localized right dock panel using existing Git icon, persisted panel handling and PR component.
- Source-control header opens PR/CI without replacing conversation; narrow layouts close sidebar before opening dock. Legacy full-page entry retained.
- Styled PR form inputs/buttons for dock consistency. Added realistic PR/CI fixture data after screenshot exposed an unhandled test request.
- 21 navigation/panel/responsive tests passed; typecheck and whole lint passed before final styling. Re-ran the PR navigation browser case after fixture/style changes and inspected full App screenshot with successful PR data and visible composer.
- No production GitHub mutation performed. Installed UI not rebuilt in this round; broader narrow-layout navigation screenshots remain useful release checks.

## Rounds 35-36: Search Executable Format Validation

- Official fixed-version release metadata requests in round 35 were rejected by the web tool because api.github.com resolved to non-public IP. No alternative route was used; real binary provenance and execution remain unverified.
- Staging now validates MZ/PE headers, x64 machine type, PE32+ optional-header bounds and executable/non-DLL characteristics after SHA-256 verification.
- Round 36 completed inert header fixtures and tested six malformed images with matching manifest hashes, confirming they are rejected and previous staged output is unchanged.
- Four resource/staging tests passed; whole lint and typecheck passed. No synthetic binary was executed.
- This detects packaging mistakes only; header structure does not establish executable functionality, publisher identity or authenticity. Real release verification and offline search acceptance still required.

## Round 37: Compound Diagnostic Credential Redaction

- Added regression cases first: existing sanitizer exposed later values in multi-cookie headers (two tests failed before correction).
- Cookie/Set-Cookie diagnostic header text now redacts the remaining line, not only its first semicolon-delimited value. Next diagnostic line remains intact.
- Full URLs are parsed before generic token replacement; URLSearchParams sanitizes encoded query keys and token-bearing fragments while retaining nonsensitive parameters.
- 36 diagnostic/redaction/log-limit/Host tests passed, whole lint and typecheck passed.
- Tradeoff: a Cookie-bearing command line may lose trailing nonsensitive context. Best-effort format recognition remains incomplete and is not a promise that arbitrary secrets cannot appear.

## Round 38: MCP Response Serialization Safety

- Bridge serializes responses before sending headers. Circular/BigInt result failures return one fixed JSON error instead of throwing after success headers were sent.
- Reply guards ignore ended/destroyed responses; request handlers stop collecting or dispatching data after closure/rejection.
- Local HTTP tests verify both unserializable cases followed by a successful ordinary call. 20 MCP/Host/subagent tests passed; whole lint and typecheck passed.
- This does not cap response serialization memory or guarantee cancellation of providers that ignore AbortSignal. Dedicated late-result/disconnect fault injection remains useful.

## Round 39: Atomic Composed Tool Routing

- Aggregated MCP/internal providers no longer silently select the first duplicate name; empty/duplicate declarations reject discovery.
- Build the full routing table separately and publish after successful, non-cancelled discovery. Failed refresh preserves previous complete routing.
- AbortSignal is checked before discovery, before publication and before dispatch to avoid starting already-cancelled calls.
- Tests cover ambiguous names, failed/cancelled refresh and unchanged normal routing. 21 MCP/subagent/real Engine tests passed; whole lint and typecheck passed.
- Previously tolerated duplicate configurations now fail explicitly. This is routing consistency, not provider isolation or schema semantic validation.

## Round 40: Truthful Code-Block Clipboard Feedback

- Code copy awaits clipboard completion before showing success; denied/unavailable clipboard returns a retryable failure instead of a false Copied label or unhandled rejection.
- Disables duplicate clicks while pending, clears previous reset timers, and ignores detached message buttons after completion. Timer cleanup runs on unmount.
- Real browser fixture controls delayed resolve/reject, verifies no premature success, raw code text rather than rendered HTML, retry success and no page errors.
- 12 Markdown/copy/safety tests passed; whole lint (303 files) and typecheck passed.
- Existing Chinese-only code-copy wording remains a localization gap. Tests use a synthetic clipboard implementation, not every OS permission configuration.

## Round 41: Ambient Interpreter Startup Hooks

- Shared child environment filter now also removes NODE_OPTIONS/NODE_PATH/npm node options, BASH_ENV/ENV, common loader preload/library paths and Python/Ruby/Perl startup hooks case-insensitively.
- Real Engine fixture passes a nonexistent Node preload in options.env and proves it is removed before process startup, with PATH and ordinary markers retained.
- 15 environment/Engine/Skills/provider tests passed; whole lint and typecheck passed.
- Compatibility: ambient interpreter customization is no longer inherited by Engine. Skills retains its existing explicitly supplied options.env overlay; this round protects ambient defaults, not arbitrary explicitly authorized script options. Not an OS security boundary or protection against malicious files already on PATH.

## Round 42: Reproducible Product Test Runner

- Added verify:product command using installed Electron's Node ABI, inherited stdio and propagated exit status; forwards test selections and defaults to two workers.
- Explicit headless-secret fallback is scoped to the fixture subprocess only. No dependency install, native rebuild or production setting change.
- Added PRODUCT_VERIFICATION.md separating root fixtures, compiled Host/OS-keyring smoke, build memory budget and installer acceptance.
- Ran the new command end to end: 154 files passed; 750 tests passed, 2 skipped (752 total); exit 0. Whole lint and typecheck passed.
- Root product suite is not the upstream Engine suite or real-model evaluation. Two skipped tests are not counted as passing.

## Round 43: Bounded MCP Bridge Responses

- Added a 4 MiB UTF-8 response limit including the JSON envelope. Oversized responses return compact HTTP 502 with pagination guidance rather than silently truncating result data.
- Regression covers exactly-at-limit ASCII, one byte over, multibyte Unicode exceeding the byte budget, and a normal request after rejection.
- 19 MCP/Host/subagent bridge tests passed through verify:product; whole lint and typecheck passed.
- Limit is enforced after JSON serialization: it bounds transport/model ingress, not provider allocations or serialization peak memory. Artifact spill/streaming remains future work.

## Round 44: MCP Endpoint Cancellation Lifecycle

- Checks run AbortSignal before and after tool discovery; a cancelled discovery never opens a bridge.
- Run cancellation closes the listening server, drops connections and signals in-flight calls. close() is idempotent and shares its completion promise.
- Socket-level test verifies cancelled request disconnect, aborted provider signal, port closure, repeated close and late ignored provider result. 23 endpoint/MCP/subagent tests passed; whole lint and typecheck passed.
- Provider code that ignores its signal may still continue in-process; closing the endpoint does not constitute process termination or rollback of tool side effects.

## Round 45: Per-Project PR Drafts

- Bounded localStorage drafts preserve title/body/base/draft flag per project across panel switches and reloads. Invalid storage reports a separate recoverable UI alert without clearing current input.
- Successful submission clears only storage matching submitted content and only clears active form if no newer edit exists. Late completion still cannot mutate another project view.
- Browser tests cover A/B isolation, reload, newer typing during create, and existing late-request races. Explicit description aria-label keeps its accessible name stable after restoring text.
- Six draft/parser/browser/panel tests passed after correcting accessible-label regression. Whole lint and typecheck passed before final aria-label-only refinement.
- Drafts contain PR text in local browser storage, not encrypted secret storage. No cross-window conflict UI, expiry, or server-side idempotency for remote PR creation yet.

## Round 46: Preserve Existing Git Merge State

- GitService.merge rejects an existing merge/rebase/cherry-pick/revert/sequencer operation before mutation; option-like/invalid branch strings are rejected.
- Resolves requested branch to a fixed commit and only attempts merge --abort after failure if MERGE_HEAD matches that captured target. Abort failure is included in error details rather than ignored.
- Real Git conflict fixture verifies pre-existing MERGE_HEAD, conflict file bytes and index bytes are unchanged by rejected auto merge. Synthetic rebase marker is preserved.
- 15 Git/subagent/batch tests passed, including normal conflict abort behavior; whole lint (307 files) and typecheck passed.
- External concurrent repository modifications remain a race; this is not cross-process transaction isolation.

## Round 47: Bilingual Code Copy Controls

- Markdown accepts UI language separately from code language; localized code renderer is created per call so different message locales do not mutate shared render state.
- Main, streaming and split conversation views pass current language. Copy/Copying/Copied/failure and accessible labels now match English or Chinese.
- Browser clipboard tests cover both languages with delayed success, denial and retry; safety/highlighting and conversation regressions remain passing.
- 15 focused tests passed; whole lint and typecheck passed. Other hardcoded UI strings still require separate localization review.

## Round 48: Owned Engine Process-Tree Shutdown

- Engine abort fallback and forced dispose now use one owned-process cleanup helper. Windows invokes System32 taskkill by the captured child PID with /T /F rather than killing by executable name.
- Dispose waits for forced cleanup attempt before reporting completion. Normal Engine abort acknowledgement and graceful exit remain the first path.
- Real Windows fixture spawns a parent plus descendant and confirms both cleanup and safe repeated calls. 12 process/watchdog/Host/subagent tests passed; whole lint (309 files) and typecheck passed.
- Best effort: taskkill failure falls back to parent kill; non-Windows currently terminates only the owned child. Not OS sandboxing, Job Object containment, or a guarantee for descendants that escape before cleanup.

## Round 49: Destructive Subagent Discard Approval

- Model cancel_agent with discard=true now requires explicit approval; no approver or denial returns discarded=false without cancellation/deletion side effects.
- Validates parent ownership before approval and binds approval to worker run/path/branch; changed target after approval is refused. Plain stop/cancel remains available.
- Approval text exposes deletion scope and uncommitted-change risk. Direct user-click Host discard behavior remains unchanged.
- Tests cover missing/denied approval, permitted discard, foreign parent and changed run target. 23 tool/Host/merge regressions passed; whole lint and typecheck passed.
- Guard does not freeze file contents while awaiting approval or prevent outside processes from modifying the worktree; archive retention and cleanup policy remain separate.

## Round 50: Full Regression and Deterministic CRLF Snapshots

- Initial whole-suite run exposed a real baseline inconsistency: an untouched README could appear changed because copied index stat caches reused LF-normalized blobs while later snapshots re-read CRLF bytes.
- worktreeTree now rehashes tracked content with add --renormalize under the snapshot RAW_BYTES settings after preserving tracking and adding current files. Real index remains untouched.
- Extended CRLF test inspects stored blob bytes and verifies unrelated index updates do not create a tracked-file diff. Targeted 21 tests passed.
- Final full verify:product: 158 files passed, 762 tests passed, 2 skipped (764 total), exit 0. Whole lint and typecheck passed.
- Tradeoff: deterministic rehashing increases snapshot I/O on large repositories. Custom clean/smudge filters and sparse repositories still need special handling.
- Inspection found pending approval promises/records are not explicitly denied on live run cancellation/Host stop; no code change for that issue this round. Next step is targeted lifecycle cleanup, not a claimed fix.

## Round 51: Pending Approval Lifecycle Cleanup

- Host denies pending approval records and releases associated in-memory waiters on run abort, terminal events and Host stop, including orphaned waiters whose records were removed.
- Rejects new approval requests while stopping or for missing/foreign-session/terminal runs before remembered rules are considered.
- Tests exercise abort IPC, terminal event and stop; waiters return false, no pending records remain, and late allow+remember requests cannot reauthorize the old operation.
- 26 approval/Host/subagent/queue regressions passed; whole lint (310 files) and typecheck passed.
- Denying an unresolved approval does not undo already-executed side effects. Persisted decision remains denied; richer lifecycle invalidation reason/audit categorization could be added separately.

## Round 52: Reject Stale Pending Approval Records

- Approval IPC validates pending state plus live run/session ownership before allowing or remembering a decision. Invalid stale records are denied and reported unresolved rather than authorized.
- Shared active-run predicate now protects both creation and resolution sides, including stopping Host, absent run and foreign session.
- Seven deliberately inconsistent pending-record cases cover all terminal statuses, missing run and foreign ownership; existing active/remembered and cancelled flows remain passing.
- 21 approval/Host tests passed; whole lint and typecheck passed. This complements, rather than replaces, proactive lifecycle cleanup.

## Round 53: Reuse Live Host Without Killing Metadata PID

- Development and packaged desktop startup now share authenticated endpoint/token probing before launch. Removed development behavior that killed the PID from host.json merely to open a window.
- Reused Host has no owned child handle, so desktop shutdown does not mistakenly terminate it as a newly launched process. Spawn errors propagate through launcher promise.
- Real IPC tests preserve an existing project's state with no launch callback, and recover from invalid discovery metadata without trusting/terminating its PID.
- Nine Host/launch/diagnostic tests passed; whole lint (311 files) and typecheck passed.
- Reusing an older development Host may require an explicit restart to load new runtime code; protocol-version negotiation and graceful user-driven restart remain future work.

## Round 54: Bounded Host IPC Request Frames

- Added per-JSONL-frame UTF-8 byte accounting before parse/authentication; oversized unfinished or complete requests close their socket without dispatching that frame.
- 36 MiB cap accommodates supported 25 MiB base64 attachments plus envelope. Multiple valid frames on one connection reset accounting independently.
- Real local IPC regression sends an unauthenticated over-limit no-newline payload, confirms connection closure, and confirms another authenticated client remains usable.
- 12 frame/Host/attachment tests passed; whole lint (314 files) and typecheck passed.
- This is per-frame bounding, not a global connection budget or dispatch-concurrency cap. Very large chunks can already allocate memory in the transport before this check; total socket/backpressure policy remains future work.

## Round 55: Per-Connection Host Request Budget

- Authenticated IPC dispatch has 32 ordinary in-flight slots plus a separately bounded 8-slot approval/abort/queued-message-cancel lane. Excess calls return explicit concurrency-limit errors with no hidden queue.
- Slots release in finally on success or error; release is idempotent.
- Real IPC fixture holds 32 snapshot requests, confirms the next is rejected while abortRun remains usable, then verifies capacity returns after completion.
- Initial test blocked the client's handshake snapshot; corrected fixture enables congestion only after connect. Eleven request-budget/Host/approval tests passed; whole lint (317 files) and typecheck passed before fixture-only correction.
- Not a total Host process budget: many connections, response buffering and CPU-heavy synchronous handlers still require broader resource policy.

## Round 57: Skills Explicit Environment Credential Filtering

- Fixed runScript environment merge so explicit caller options cannot reintroduce credential or interpreter-startup variables after ambient scrubbing.
- Real installed Skill script fixture receives an allowed SKILL_FIXTURE value while OPENAI_API_KEY, NODE_OPTIONS and lowercase github_token are absent.
- 8 Skill environment/script tests passed, including cancellation; typecheck and whole lint (317 files) passed.
- Skills runScript is a local user IPC action, not a model-facing tool. This prevents accidental secret inheritance but does not sandbox trusted model credentials deliberately exposed elsewhere.

## Round 59: Atomic Approval Commit

- Store now conditionally approves inside one SQLite transaction only when the pending approval's run/session still match and run status is queued/running/waiting.
- Host creates an in-memory remembered grant only after that transaction commits; stale terminal/foreign/missing approvals are denied.
- A test assertion initially expected an omitted nullable field to be present as undefined; corrected to match Store's null-to-undefined mapping, then reran successfully.
- 16 approval/cancellation/replay/transaction tests passed; typecheck and whole lint (318 files) passed. Valid active remember grant remains covered.
- SQLite serializes this single-process Store decision, but an external actor cannot mutate this DB concurrently through the same connection during the transaction; broader Host protocol/replay audit remains useful.

## Round 62: Worktree Discard/Merge Mutual Exclusion

- User/model discard with worktree removal now acquires the same canonical parent-workspace operation guard as merge, including while waiting for child termination and review archive.
- Concurrent discard during merge is rejected without aborting the child or deleting its worktree. Plain stop-only cancellation remains unaffected.
- Regression holds merge approval pending, invokes discard, confirms refusal and worktree preservation, then continues the approved merge. 39 merge/recovery/service/tool tests passed; whole lint (318 files) and typecheck passed.
- Guard remains in-process; another Host or external Git process is outside its lock scope.

## Round 63: Cross-Process Worktree Operation Lock

- Added atomic wx lock file under Git common dir, shared by linked worktrees and separate Hosts. Covers merge approval, mutation, cleanup and discard.
- Lock release checks a random ownership token; never removes a file owned by another operation. Existing/stale lock fails closed with manual inspection guidance; no PID/age heuristic steal.
- Tests acquire via repository and linked worktree, verify second instance is rejected, release/reacquire, and preserve a synthetic abandoned lock unchanged.
- 17 lock/merge/recovery tests passed; global lint (320 files) and typecheck passed. Approval callback errors now resolve as structured merge failure and release lock.
- Tradeoff: a crash may leave .git/tsunami-operation.lock and require manual removal after confirming no operation is active. Lock coordinates TSUNAMI operations that honor this file; arbitrary external Git commands do not honor it, so this is not a universal Git transaction lock.

## Round 64: Per-Host Socket Limit

- RuntimeHost rejects new local IPC sockets after 64 accepted concurrent clients, before allocating per-connection framing and request budget state. Closed clients release capacity through existing cleanup.
- Existing per-connection frame and in-flight limits remain in force; abort/approval controls remain independent within accepted connections.
- Real named-pipe/socket fixture opens 64 clients, verifies client 65 is closed, releases one, and verifies a replacement connects. Existing overload/cancellation lane test remains passing.
- Two focused Host budget tests passed; global lint (320 files) and typecheck passed.
- This is a per-Host connection cap, not a global machine memory/request-rate limit; authentication still occurs after socket acceptance.

## Round 65: Stop Coalesced IPC Frames After Socket Rejection

- RequestFrames now accepts a consumer continuation predicate and checks it before and after each dispatched frame. Host ties it to socket state; once an oversized frame closes the connection, no later coalesced frame from the same chunk is dispatched.
- Real named-pipe test sends an oversized unauthenticated frame followed by a valid-shaped request in the same write, observes no dispatch, and confirms other Host clients remain usable.
- 13 framing/Host/attachment/reliability tests passed; typecheck and whole lint (320 files) passed. Initial test fixture used literal backslash-n and omitted vi import; corrected and rerun.
- Complete frames before a later invalid frame may already have begun dispatch; current API does not cancel already-started work solely because a subsequent frame is invalid. Per-connection in-flight limits still apply.

## Round 66: Incomplete Host Frame Idle Timeout

- RequestFrames now resets a configurable idle timer (Host default 15s) on each fragment of an unfinished JSONL frame. Timeout clears buffered data, permanently closes that frame reader and destroys only that socket; socket cleanup frees the connection slot.
- Complete frame delimiters clear timers; subsequent frames get independent idle windows. Normal fragmented/attachment requests remain supported.
- Tests cover timeout reset, partial-buffer release, closed-reader behavior and fresh connection parsing. 16 frame/Host/attachment/reliability tests passed; global lint (320 files) and typecheck passed.
- Initial test used a literal backslash-n in its fresh-frame fixture, corrected and rerun. Idle timeout applies to partial frames only; it is not an authenticated-request execution timeout.

## Round 67: Full Integration Regression After Snapshot Consistency

- Whole suite exposed one Git contention fixture exceeding its old 5s Vitest timeout after worktree snapshotting was made deterministic (two raw-byte tree passes). Targeted run took ~4.4s under current load.
- Increased only that real Git approval-contention test's budget to 30s; production merge/task timeouts are unchanged.
- Final verify:product: 167 files passed, 788 tests passed, 2 skipped (790 total), exit 0.
- The full suite confirms recent terminal, MCP, PR, request-budget, approval, subagent recovery/merge and Git snapshot changes together.

## Round 68: Packaged Update Verification Key

- Found packaged Host required a signature but electron-builder did not bundle update-public.pem; packaged update verification would fail closed for every manifest.
- Added mandatory build:update-key staging before package. Requires an explicitly supplied Ed25519 SPKI public-key PEM, rejects private-key PEM and non-Ed25519 keys, and bundles the staged file as process.resourcesPath/update-public.pem.
- Packaged build no longer allows ambient TSUNAMI_UPDATE_PUBLIC_KEY to override the pinned resource; environment override is development-only.
- Tests cover missing key, valid Ed25519 key, private-key rejection, RSA rejection and existing signed-manifest tampering policy. 8 update/signature tests passed; whole lint (322 files) and typecheck passed.
- A signing public key must still be provisioned into the release workflow. No private key is bundled; package now fails rather than produce an updater without verification configuration.

## Round 69: Honor Provider Tool Capability

- AgentEngine now requires provider.capabilities.tools before exposing MCP/subagent providers, compatibility tools, Vault tools or built-ins. Plan mode remains read-only; tools:false now starts Engine with --no-tools.
- System prompt omits the editing-tool briefing when model tools are unsupported.
- Host-to-local-provider fixture verifies no tools schema is sent and the plain chat run still succeeds. 14 capability/tool/protocol tests passed; global lint (323 files) and typecheck passed.
- Test fixture initially omitted synthetic API credential and checked response text in the request body; corrected to await the actual local provider request then verify the Host-stored assistant result. No real provider or credential used.
- Capability metadata can be inaccurate for custom providers; runtime request/response incompatibility still needs visible diagnostics.

## Round 72: Pinned Update Key Package Wiring

- Extracted update key selection policy: packaged app ignores TSUNAMI_UPDATE_PUBLIC_KEY and trusts only bundled update-public.pem; development may use explicit override.
- Added static packaging test that build:update-key runs before electron-builder and extraResources maps dist-update/update-public.pem to resources root.
- Ed25519 public-only staging tests and signed manifest enforcement pass; test proves private-key PEM and RSA keys are rejected.
- 10 updater/key-staging tests passed before a type assertion cleanup; focused rerun passed. Final global lint (324 files) and typecheck passed.
- Provisioned release public key and signing workflow are still external inputs. No private key is bundled and no release installer was built in this round.

## Round 73: Incrementally Bounded MCP Response Serialization

- MCP bridge now uses a JSON replacer that counts compact UTF-8 output as values are visited; aborts once serialized response exceeds 4 MiB or traversed node count exceeds one million, avoiding construction of a huge final JSON string.
- Preserves exact JSON handling for escaped strings, Unicode/surrogate pairs, object omissions, array null substitutions, numeric exponent forms and negative zero. Retains final exact UTF-8 byte check.
- Differential test compares output against native JSON.stringify across nested and escaped values at exact byte boundary and one byte below.
- Endpoint test instruments a 200k-entry proxy array and proves serialization stops before visiting all elements; oversized endpoint returns 502 and remains available. 16 MCP response/bridge/lifecycle tests passed; lint (326 files) and typecheck passed.
- Providers may still allocate huge result objects before returning; this bounds bridge serialization traversal and output, not provider memory use.

## Round 74: Enforce Byte Cap for Omitted Array Values

- Review found undefined/function/symbol array replacer values accounted as JSON null and returned before checking the byte budget. They now trigger the cap immediately, preventing full serialization of a huge sparse array.
- A two-million-element sparse proxy exceeds a small budget before visiting all indices. Getter-throw integration returns one bounded error and the same MCP endpoint handles a subsequent normal call.
- 15 focused serializer/MCP endpoint tests passed; whole lint (326 files) and typecheck passed. Full product suite was not run this round.

## Round 75: Restrict Host IPC Discovery Permissions

- Host discovery metadata now uses a mode-0600 temporary file plus atomic rename, avoiding default-readable bearer-token files and partial metadata writes.
- POSIX Unix-domain socket is explicitly chmod 0600 after listen. Tests verify both metadata and socket expose no group/other permission bits on POSIX; Host reuse, lifecycle, frame and concurrency tests pass (12 focused tests).
- Global lint (326 files) and TypeScript checks pass. Initial permission test incorrectly interpreted Windows stat mode bits; it now runs only on POSIX.
- Windows named-pipe ACL remains inherited from the process security context and is not explicitly constructed or verified. Shared dataDir ACL and service isolation need separate Windows testing.

## Round 76: Roll Back Failed Host Metadata Publication

- Host removes malformed as well as parseable stale metadata only after confirming the advertised endpoint is unreachable, allowing Windows rename to create the new host.json reliably.
- Unix socket chmod and exclusive owner-only temp-file write plus atomic rename now share a rollback path: remove temp token file, stop listener, remove socket and clear in-memory HostInfo on publication failure.
- Regression replaces malformed host.json and confirms new credentials are published with no .tmp residue. 13 Host startup/reliability/frame/budget tests passed; global lint (326 files) and typecheck passed.
- Rollback is limited to secure endpoint/metadata publication. Failures later in vault/MCP initialization remain governed by their existing lifecycle path. Windows custom named-pipe ACL remains unverified.

## Round 77: Avoid Stop-Time Host Token TOCTOU

- Removed delayed read/compare/unlink of host.json from stop; that sequence could still race if a new Host atomically published a token between comparison and unlink.
- Stop now leaves mode-0600 metadata as a stale discovery record. Next start probes endpoint, confirms it is unreachable, removes any stale/malformed record and publishes a fresh token atomically.
- Restart regression confirms a distinct new token replaces stopped Host metadata; 14 Host start/stop/reliability/frame/budget tests passed. Global lint (327 files) and typecheck passed.
- Tradeoff: a stopped Host leaves its owner-only token file until next startup. Windows pipe ACL remains inherited/unverified.

## Round 78: Verify Image Capability at Host IPC Boundary

- Existing resolveMessageImages already rejects images:false before AgentEngine.start; added real Host IPC regression proving the error is returned before user message or run persistence.
- Existing image-supported path and tool capability/provider context tests remain passing: 10 focused tests across 5 files passed.
- Removing stop-time metadata deletion exposed Windows EBUSY/ENOTEMPTY cleanup in provider-context-window fixtures when the 50ms store/WAL settle was also removed. Restored the settle delay while retaining the token-TOCTOU fix (stop still does not unlink host.json).
- Global lint (327 files) and typecheck passed. Windows custom pipe ACL remains out of scope/unverified.
## Round 79: Bound Durable Host Event Payloads

- Store.emit now incrementally validates event payload JSON with a 4 MiB cap before SQLite persistence; oversized or unserializable data becomes a small `{truncated, reason}` payload while event type, run/session identity, sequence and status remain intact.
- This limits persistence and subsequent Host IPC broadcast, including tool results that bypass the MCP HTTP bridge. Added regression uses a payload above the cap and BigInt, then verifies the bounded event survives Store reload.
- 15 Store/event serialization/Host reliability tests passed; global lint (328 files) and typecheck passed. Underlying tool result still exists in its original tool/session message path unless that path has its own limit; this cap specifically protects durable event payloads.

## Round 80: Bound Host IPC Response Frames

- Host response JSONL frames now use incremental compact-JSON accounting with a 4 MiB cap. Oversized/nonserializable responses become a small `{id,ok:false,error}` protocol response rather than malformed truncation.
- Event broadcasts use the same serialization cap; oversized event envelopes retain event identity/type while replacing payload with a truncation marker.
- All response and event writes share an 8 MiB per-socket queued-byte cap; an individual slow client is disconnected instead of allowing its write queue to grow without bound.
- Real IPC test stores a >4 MiB message, confirms snapshot request receives explicit error and same client can still call hostStatus. 11 Host/event/frame/request-budget tests passed; global lint (329 files) and typecheck passed.
- These are per-response and per-socket limits, not a machine-wide outbound memory budget; event payloads are also capped at Store.emit.

## Full Integration Checkpoint (2026-10-23)

- `npm run verify:product`: 173 files passed, 803 passed, 2 skipped (805 total), exit 0; Electron Node ABI runner used.
- `npm run lint`: 329 files passed. `npm run typecheck`: renderer and Electron projects passed.
- Includes Host stop/restart metadata permissions, response/event bounds, socket budgets, provider tool/image capabilities, Git snapshot/merge locking, MCP result serialization, release key staging, UI regression and existing product coverage.
- Does not establish clean-machine installer, configured release signing, Windows named-pipe ACL policy, OS sandbox, upstream Engine conformance, or task-quality evaluation. Objective remains active.

## Round 83: Bound Persisted Tool Result Messages

- `RuntimeStore.addMessage` now caps only `role:"tool"` durable display text at 1 MiB UTF-8, preserving a prefix and appending the omitted byte count. Unicode code points are not split.
- User and assistant message text remains unchanged. Tool execution result and the upstream Engine transcript are not modified; this bound protects the local Store/UI transcript path.
- 5 Store message/event, fork and context tests passed; global lint (330 files) and typecheck passed.

## Full Integration Checkpoint (2026-10-23, Round 84)

- `npm run verify:product`: 174 files passed, 804 passed, 2 skipped (806 total), exit 0; Electron Node ABI runner used.
- Includes the 1 MiB UTF-8 persisted tool-message cap plus fork, queue, Engine, SmoothContext, MCP, Host IPC, Git and renderer flows. No regressions observed.
- Previous fresh lint/typecheck checkpoint passed 330 files and both TypeScript projects; focused Store message tests also passed.
- Objective remains active: clean-machine installer, Windows named-pipe ACL, OS sandbox, upstream Engine conformance and task-quality evaluation are still outstanding.

## Round 85: Bound General Shell Tool Execution

- `run_command`, `git_status` and `git_diff` now spawn with scrubbed environment, closing the credential/startup-hook inheritance gap previously fixed only for Skills scripts.
- User-provided command timeout is clamped to 1ms–10min; model-facing shell output is capped at 1 MiB UTF-8 with an explicit truncation marker while child pipes continue draining.
- Seven shell/environment/permission tests passed, including real PowerShell output generation; global lint (331 files) and typecheck passed.
- This remains process-level hygiene, not an OS sandbox: shell commands still execute with the Host user's filesystem/network authority and need Windows OS isolation work.
## Round 86: Terminate Shell Process Trees

- General `run_command` timeout and abort now terminate Windows PowerShell descendants with `taskkill /pid /t /f`, matching Skills execution cleanup; POSIX uses SIGTERM.
- Added a real Electron-ABI timeout fixture plus existing process-lifecycle, environment and shell-output tests. 5 focused tests passed; global lint (332 files) and typecheck passed.
- This prevents child-process leaks but does not make shell execution an OS sandbox; filesystem/network authority remains that of the Host user.

## Round 87: Bound Plugin Process Lifecycle

- Plugin worker invocation now clamps timeout to 1ms–10min and uses Windows `taskkill /pid /t /f` for timeout/abort cleanup; POSIX keeps SIGTERM.
- Existing plugin capability Node permission flags and minimal environment remain unchanged; plugins do not inherit Host secrets.
- 7 plugin sandbox/capability/process lifecycle tests passed; global lint (332 files) and typecheck passed.
- Plugin permission flags remain defense-in-depth, not a complete Windows OS sandbox; filesystem/network/process isolation needs separate policy and deployment work.
## Full Integration Checkpoint (2026-10-23, Round 88)

- `npm run verify:product`: 176 files passed, 806 passed, 2 skipped (808 total), exit 0; Electron Node ABI runner used.
- `npm run lint`: 332 files passed. `npm run typecheck`: renderer and Electron projects passed.
- Includes shell and plugin process-tree timeout cleanup, environment scrubbing, 1 MiB tool message persistence cap, Host IPC response limits, Git locks/snapshots and UI/Engine integration.
- The release/OS gaps listed below remain outstanding; this checkpoint is verification evidence, not commercial release completion.

## Round 89: Fail Closed on Unenforceable Plugin Capabilities

- Audited bundled Node v24.20.0 permission flags: filesystem, worker and child-process flags exist, but no network allow/deny flag. A granted child process can execute arbitrary programs outside the parent Node permission model.
- PluginManager now refuses to start plugins declaring/requesting `network` or `process` until an OS-level isolation policy is configured; error identifies the unavailable capability. Filesystem-scoped plugins remain usable.
- 8 plugin capability/sandbox tests passed; global lint (332 files) and typecheck passed.
- Deliberate compatibility tradeoff: network/process-dependent plugins are temporarily unavailable rather than falsely implying isolation. Proper Windows AppContainer/firewall policy remains required; Node permissions alone are insufficient.
## Round 90: Surface Unsupported Plugin Permissions Before Invocation

- Plugins declaring network/process now install disabled; PluginManager.list reports `unavailableCapabilities`, and attempts to re-enable are rejected. Invocation independently fails closed for legacy enabled records.
- Plugin UI displays a localized warning naming unavailable permissions and disables Enable while retaining Disable/uninstall paths.
- 27 plugin capability/sandbox and renderer regression tests passed; global lint (332 files) and typecheck passed.
- Install remains possible so users can inspect/retain plugin files, but the plugin cannot execute until host OS isolation can enforce its requested capabilities. Filesystem-scoped plugins remain supported.

## Round 91: Test Plugin Availability UI Control

- Extracted the plugin warning/enable-disable control into a small shared renderer component used by App; static renderer tests verify localized unavailable-capability copy, disabled Enable and preserved Disable for a legacy enabled record.
- Focused tests: 8 new-panel tests plus all 11 existing Playwright release flows passed (19 total). Global lint (333 files) and typecheck passed.
- A dedicated navigation Playwright attempt timed out in shared renderer fixture startup/teardown and was removed; component rendering is covered directly, while existing browser release flows pass with the fixture restored.
- Objective remains active; installation sandbox and release verification gaps are unchanged.
## Full Integration Checkpoint (2026-10-23, Round 92)

- `npm run verify:product`: 176 files passed, 812 passed, 3 skipped (815 total), exit 0 under Electron Node ABI. One existing scheduler-plugin assertion was updated to the more specific disabled-plugin error after capability restrictions.
- `npm run lint`: 334 files passed. `npm run typecheck`: renderer and Electron projects passed.
- Covers plugin install-disabled/list status/UI control/runtime refusal, filesystem plugin support, shell/plugin process cleanup, Host IPC limits, message persistence, Git worktrees and renderer flows.
- POSIX process-group descendant test is platform-skipped on this Windows runner; requires POSIX CI to execute.

## Round 93: POSIX Process-Group Cleanup

- Shell and plugin workers now use dedicated POSIX process groups; timeout/abort sends SIGTERM to the negative leader PID, terminating descendants in that group. Windows retains `taskkill /t /f`.
- Added a POSIX-only delayed marker regression proving a background Node descendant cannot write after shell timeout. Windows correctly skips that test; existing Windows process-tree, plugin and shell timeout tests pass.
- Recovery check confirmed the full `src/runtime/tools.ts` implementation and prior environment/output hardening are intact after restoring an accidental overwrite; no shell tool schemas or file operations were lost.
- Full Windows Electron-ABI suite: 176 files passed, 812 passed, 3 skipped (815 total), exit 0. Lint (334 files) and both typecheck projects passed.
- POSIX descendant behavior still needs execution in POSIX CI; Windows process-group and named-pipe semantics are outside that specific test.

## Round 94: Physical-Path Containment for Built-In File Tools

- `read_file`, `list_files`, `search_files` and each searched file now verify realpath remains under the physical workspace root; in-workspace symlink aliases remain usable.
- `write_file` checks the nearest existing ancestor before recursive directory creation, revalidates the resolved parent, validates existing targets and refuses symlink leaf writes. Normal file replacement remains supported.
- Real `executeTool` tests prove read/list/search/write cannot escape through external directory links, internal aliases still work, symlink leaf targets remain unchanged, and regular files can be overwritten. 9 focused path/write/permission tests passed.
- Full Electron-ABI regression: 177 files passed, 814 passed, 3 skipped (817 total), exit 0. Fresh lint (335 files) and both TypeScript projects passed.
- Residual risk: filesystem paths can be swapped after validation (TOCTOU); pure cross-platform Node checks do not provide an atomic directory-handle sandbox. OS isolation remains required for hostile concurrent actors.

## Round 97: Contain Recursive File Traversal

- `list_files` and `search_files` now resolve every recursive entry physically, skip any external/dangling targets and track the current physical ancestor chain to stop symlink loops.
- Logical paths are retained for output so users searching/listing through an internal alias still see the alias route; sibling aliases remain traversable.
- Real directory-tree test includes both internal and external links: list/search preserve internal alias results and disclose no outside secret content. 13 focused path/permission/offline-search tests passed.
- Full Windows Electron-ABI suite: 177 files passed, 815 passed, 3 skipped (818 total), exit 0. Global lint (335 files) and typecheck passed.
- `write_file` still has a residual TOCTOU race after realpath validation; this is not a substitute for OS sandboxing or handle-relative atomic writes.

## Round 98: Restrict Built-In Writes to Regular Files

- `write_file` now refuses existing directories and special/link targets; existing regular files remain replaceable. POSIX uses `O_NOFOLLOW` on existing targets and exclusive create flags for new files. Windows uses its supported write path after physical target checks.
- Host `writeProjectFile` semantics are unchanged; this specifically hardens the built-in model file tool.
- Tests cover regular creation/replacement, symlink leaf and external-directory escapes, directory targets, internal aliases and Host file writes: 10 focused tests passed.
- Full Windows Electron-ABI suite: 177 files passed, 815 passed, 3 skipped (818 total), exit 0; global lint (335 files) and typecheck passed.
- Windows still has a TOCTOU interval between validation and pathname open; symlink/link reparse mitigation here is best effort, not a hostile concurrent filesystem sandbox.

## Round 100: Protect Temporary Git Snapshot Indexes

- `worktreeTree` now explicitly sets POSIX temp snapshot directory mode 0700 and copied index mode 0600. Fresh indexes stay inside that private directory; all exits retain existing finally cleanup.
- New real Git test inspects directory/index permission bits while Git runs and confirms the user's real `.git/index` bytes are unchanged.
- 18 snapshot stability/review/subagent merge tests passed; global lint (335 files) and typecheck passed.
- Windows `chmod` does not establish NTFS ACLs; temp root security continues to rely on OS temp directory ACL. Temporary indexes may contain references/metadata from staged user content, so Windows ACL validation remains necessary.

## Round 101: Contain Recursive Symlink Traversal

- `list_files` and `search_files` now check each recursive directory/file realpath against the physical project root, skip external/dangling entries and detect loops along the current ancestor chain.
- Internal sibling aliases are still traversed and displayed under their logical paths. Mixed-tree regression confirms outside file content is not listed/searched while internal alias content appears.
- `write_file` validates existing target as a regular file; POSIX uses `O_NOFOLLOW`, new targets use exclusive creation, Windows uses its compatible write path. Existing file overwrite remains supported; directory/special/link leaves are rejected.
- Full Windows Electron ABI suite: 178 files passed, 818 passed, 3 skipped (821 total), exit 0. Global lint (336 files) and both TypeScript projects passed.
- A symlink assertion initially assumed `/` separators; normalized the fixture for Windows paths. Residual TOCTOU remains between validation and pathname operation; hostile concurrent swaps require OS sandbox/handle-relative API.

## Round 102: Bound Recursive File Tool Resource Use

- `list_files`: depth is clamped to 0–8, visits at most 5,000 entries, and returns at most 1 MiB UTF-8. `search_files`: scans at most 5,000 entries and 32 MiB total, skips individual files over 1 MiB, returns at most 120 hits/1 MiB, and marks truncated results.
- Depth-clamped list requests now explicitly include a truncation marker, distinguishing incomplete results from empty directories. Existing search match behavior remains intact within limits.
- 4 focused path budget tests passed, including huge depth, oversized file and ordinary small search. Full Windows Electron-ABI suite: 178 files passed, 819 passed, 3 skipped (822 total), exit 0. Lint (336 files) and typecheck passed.
- Scan limits bound traversal/output but do not provide cancellation latency guarantees for an individual filesystem syscall or protect against TOCTOU path replacement.

## Round 104: Bound Per-Run MCP Tool Declarations

- Added limits of 128 model-facing MCP tools/run, 64 KiB per serialized declaration and 1 MiB aggregate schema bytes. Validation uses incremental bounded serialization before the bridge publishes routing state.
- Both HTTP endpoint startup and direct McpToolBridge discovery enforce limits. Bridge mapping updates atomically only after complete validation; an over-limit rediscovery does not replace the prior valid map.
- AgentEngine emits `mcp.tools.unavailable` with a safe diagnostic summary and continues the run without MCP endpoint on discovery/size failure.
- Tests cover item, per-schema and aggregate budgets plus retention of an existing route after failed discovery. MCP schema/bridge/lifecycle tests passed; lint (337 files) and typecheck passed.
- Large declarations cause MCP tools to be omitted for that run rather than rejecting the main model turn. Existing provider listTools may allocate the declaration set before the cap can inspect it; connection-level discovery budgets remain a separate risk.
## Round 105: Stop MCP Discovery at Run Budget

- `McpToolBridge` now counts each declaration and incrementally charges each serialized schema against per-run budgets; throws immediately after the first excess declaration/bytes, before reading remaining array entries or querying later servers.
- Candidate routes remain temporary; failed discovery preserves the last complete route map. Added a lazy proxy-array test proving only 129 entries are consumed and the next connected server is not queried.
- MCP schema count/size, bridge atomicity, endpoint, host lifecycle and Engine policy: 21 tests passed. Lint (337 files) and typecheck passed.
- MCP SDK `listTools(serverId)` returns an array, so one server can still allocate its full response before bridge consumption. Fully eliminating that transient allocation requires pagination/streaming support in the upstream MCP client API.
## Round 106: Bound In-Flight MCP Calls

- Each run-scoped MCP endpoint now permits at most 16 active tool calls. A 17th authenticated, well-formed call receives HTTP 429 with retry guidance before allocating an AbortController or invoking the provider; no queue is added.
- Existing per-call body/response budgets and client-disconnect abort behavior remain intact. Completed/failed calls release capacity in finally; endpoint close aborts current controllers.
- Real endpoint regression saturates all 16 calls, verifies the next is rejected, releases them and confirms a new call succeeds. 20 MCP concurrency/schema/endpoint/Host lifecycle tests passed; lint (337 files) and typecheck passed.
- This caps active work per Engine run only, not aggregate provider work across multiple simultaneous runs or Host instances.

## Round 107: Sanitize Git Subprocess Environment

- `GitService.run` now strips inherited `GIT_*` variables that can redirect repository/worktree/index selection or inject config, hooks/helpers and SSH commands. PATH/HOME and other ordinary environment remain available for normal Git config and credential helpers.
- Explicit internal `GIT_INDEX_FILE` is the only Git variable allowed through the override path for disposable snapshot indexes; ambient index overrides cannot alter snapshot behavior.
- Environment contract test plus snapshot, review baseline, snapshot stability, linked worktree lock and merge tests passed (21 total); global lint (338 files) and typecheck passed.
- This does not sanitize credential behavior explicitly configured in the user's Git config; push authentication remains an intentional user account capability and mutating operations still have their permission flows.

## Round 108: Disable Unrequested Git External Helpers

- GitService subprocesses force `--no-pager`, `core.pager=cat`, `core.fsmonitor=false` and empty `diff.external`; programmatic diff consumers additionally use `--no-ext-diff --no-textconv` for status/review/checkpoint/conflict/run-change reporting.
- Real repo fixture configures executable fsmonitor, external diff and textconv helpers; status/diff do not create the side-effect marker, while ordinary add/commit succeed.
- A follow-up compatibility audit caught that a temporary global `core.hooksPath` override would suppress user pre-commit/merge hooks. Removed that override; a POSIX regression proves a configured pre-commit hook still denies a commit. Hook execution regression is skipped on Windows.
- Git helper/snapshot/merge tests passed; lint (340 files) and typecheck passed.
- Configured clean/smudge filters may still execute during `git add`; disabling them changes repository normalization semantics and needs an explicit snapshot policy. Git hooks and credential helpers remain user-controlled.

## Round 109: Suppress External Filters During Raw Snapshot/Restore

- Git exposes no generic `add --no-filters` flag. Snapshot now enumerates configured `filter.*.clean/process` keys without executing them, then applies command-scoped empty overrides only to temporary-index `add` and `--renormalize` operations. Restore applies the same overrides for `git restore`.
- This preserves the product's byte-for-byte snapshot contract and avoids executing configured filter commands during checkpoint capture/restore. Ordinary user Git add/commit behavior remains unchanged. A required-filter repository still receives a raw snapshot under this internal backup policy; the external filter is not invoked.
- Side-effect regression configures clean/process/smudge helpers (including required=true), confirms snapshot blob matches raw bytes, restores it, and verifies no marker was created. Snapshot/CRLF/split-index/merge tests pass (12 focused, plus 1 POSIX hook skip).
- Full Windows Electron-ABI suite: 181 files passed, 826 passed, 5 skipped (831 total), exit 0. Lint (340 files) and both TypeScript projects passed.
- One MCP schema test fixture needed a typed result correction during verification; final tests passed. POSIX hook test remains platform-skipped on Windows.
## Round 112: Report Raw-Byte Snapshot Filter Bypass

- `GitService.snapshot` now returns `filtersBypassed` when configured clean/process transforms were suppressed; AgentEngine emits `git.snapshot.filters_bypassed` with a concise explanation, without revealing filter names or config values.
- No-filter repositories omit the warning flag. Snapshot/restore raw-byte side-effect marker tests verify configured required clean/process/smudge commands are not run; existing CRLF and split-index snapshot behavior remains covered.
- Focused Git/snapshot/Engine-policy tests: 14 passed, 1 POSIX hook test skipped on Windows. Whole lint (340 files) and typecheck passed.
- A full product run in this turn ended with Chromium crashpad “not connected” and Vitest IPC channel closed while many unrelated Chrome browser profiles were active; it produced no suite summary. No existing Chrome processes were terminated. Focused non-browser Git/Engine tests were rerun successfully. Full suite integration remains outstanding.

## Round 113: Verify Checkpoint Warning and Drain Terminal Bookkeeping

- Extended the real Host/Engine/local-provider fixture to initialize a Git repository and assert receipt of git.snapshot.filters_bypassed over Host IPC while plain chat succeeds.
- This exposed a shutdown race: run status could already be succeeded while asynchronous change bookkeeping was unfinished; abort returned early and Host closed SQLite underneath it. Terminal-run abort now awaits the existing execution promise without changing the terminal status.
- Final focused Host/provider/subagent lifecycle regression: 11 tests passed, with no unhandled database-closed rejection. Lint (340 files) and both typecheck projects passed.
- Full product/browser suite was not rerun this round. Filter warning deduplication across runs and hostile filter configuration changes remain outside this test's coverage.

## Round 114: Preserve Listings When Depth Is Clamped

- Fixed a regression where requesting depth above eight initialized the traversal stop flag and returned only a truncation marker. Depth-clamp reporting is now separate from exhausted entry/output budgets.
- Regression requires shallow files to remain visible, deep leaf files to remain excluded, and the capped request to equal an explicit depth-eight listing plus its marker. Previously the test only checked the marker and missed the empty traversal.
- Eleven focused file-path, permission and shell-output tests passed under Electron ABI; global lint (340 files) and both TypeScript projects passed. Full product suite was not rerun this round.

## Round 115: Disclose Skipped External Links in File Results

- Recursive list/search now distinguish physical workspace escapes from ordinary missing/unreadable entries and append a generic `[external links skipped]` marker when an external symlink/junction is omitted. Target paths are never exposed.
- Budget/depth truncation markers retain precedence; dangling or missing entries do not falsely claim an external target. Model output distinguishes a partial tree from a complete no-match result.
- 10 recursive path and permission tests passed; global lint (340 files) and typecheck passed. Full product suite not rerun this round.
- The generic marker intentionally does not distinguish dangling links from external targets in user-visible output; detailed path disclosure is avoided.

## Round 116: Bound Skill Install Source Trees

- Audit confirmed the product has local-directory and pinned Git checkout Skill installation; there is no ZIP extractor/import path in SkillsManager.
- Local install/update and selected Git subdirectory install now reject symlink trees, more than 2,000 files, any file over 20 MiB, or over 100 MiB total before copying into managed skills. Git clone staging is removed in finally on rejection.
- Tests cover local file-count and per-file byte limits plus oversized pinned Git skill rejection/no managed destination/clone cleanup; normal selected Git install and builtin discovery continue passing.
- 15 Skills install/fixture/builtin tests passed; global lint (341 files) and typecheck passed.
- Limits apply after the Git repository has been cloned locally, so compressed/network clone resource limits are not addressed. ZIP-slip/zip-bomb protection is not claimed because no archive extraction path exists.

## Round 118: Harden Skills Git Subprocesses

- Skills clone/checkout and revision capture now use scrubbed ambient environments and dedicated POSIX process groups. Timeouts request shared process-tree termination and reject after child close so normal clone cleanup does not race the still-running child.
- Revision capture limits combined stdout/stderr to 1 MiB; overflow requests termination and rejects rather than accepting a truncated revision. Existing 120s default and checkout's 60s deadline remain unchanged.
- Real pinned Git installation observes all three spawn calls, verifies a synthetic secret is absent, PATH remains available, and platform-specific group options are set. Ten Skills fixture/budget/environment tests passed; global lint (341 files) and typecheck passed.
- No dedicated timeout/overflow fault-injection regression or full suite was run this round. Termination failure and signal-resistant descendants remain risks; network/clone disk quotas and installation cancellation are not implemented by this change.

## Round 119: Do Not Follow Links During Skill Selection

- Installation's findSkillDirectory previously followed directory symlinks before the selected tree's symlink validation. An external linked skill could therefore become the selected source, and a self-link could cause unbounded recursion.
- Recursive source discovery now skips directory symlinks/junctions. Explicit source-root canonicalization remains unchanged; normal nested directories remain supported.
- Real Windows junction fixture verifies external/cyclic links are not selected, no external skill is copied or registered, external content is unchanged, and a nested ordinary skill still installs.
- Sixteen Skills fixture/budget/builtin tests passed; global lint (341 files) and typecheck passed. Full suite not rerun. Concurrent directory replacement and discovery resource budgets remain separate concerns.

## Round 120: Bound Skill Source Discovery

- Installation source search now uses asynchronous opendir iteration, with a shared 10,000-entry budget and maximum nested directory depth of 16. Budget exhaustion raises an explicit discovery error instead of claiming no skill exists.
- Directory symlinks remain skipped. Filesystem enumeration errors now propagate rather than silently becoming empty search results; directory iterators close when search returns or throws.
- Real nested-tree regression rejects depth 17 without managed files/registration and accepts a skill at depth 16. Seventeen Skills fixture/budget/builtin tests passed; lint (341 files) and typecheck passed.
- Full suite and a separate 10,000-entry stress test were not run. Limits apply to locating the skill, not clone download size or later copy-time concurrent mutation.

## Round 121: Honor Skill Cancellation Before Spawn

- Skill script execution checks the AbortSignal immediately before interpreter spawn. Cancellation before invocation or during asynchronous skill loading returns a cancelled result with null exit code, without launching code.
- Two real installed-skill fixtures observe zero spawn calls and no script side-effect file for both timing cases. Existing running-script cancellation continues passing.
- Fourteen Skills fixture/budget/environment tests passed; lint (341 files) and both typecheck projects passed. Full product suite not rerun.
- Already-running process-tree teardown and cancellation of installGit are separate concerns; this change protects the pre-spawn execution boundary only.

## Round 122: Validate Physical Skill Script Working Directory

- runScript previously checked cwd only lexically while validating the script itself physically. It now resolves cwd, verifies containment within the real skill root, requires a directory, and passes the canonical directory to spawn.
- Installed-skill fixture adds external/internal directory junctions after installation. External cwd is rejected without a side-effect file; a file as cwd is rejected; an internal alias executes successfully in its real target.
- Fifteen Skills fixture/environment/install-budget tests passed; global lint (341 files) and typecheck passed. Full product suite not rerun.
- This is cwd selection validation, not script filesystem/network isolation. Concurrent path replacement still requires OS-level protection.

## Round 123: Bound Validation of Selected Skill Trees

- The pre-copy symlink validator now iterates directory entries with opendir, enforces depth 16 and 10,000 total entries (including empty directories), and rejects unsupported special file types. Previously the file-size/count budget ran only after an unbounded recursive symlink walk.
- A root-manifest fixture with deeply nested empty content directories is rejected on install and update before copying. Existing installed content is preserved and no staging/backup paths remain after rejection.
- Twenty-one Skills budget/fixture/builtin tests passed; global lint (341 files) and both typecheck projects passed. Full suite not rerun.
- The entry ceiling and special-file rejection are implemented but were not independently stress-tested this round. Concurrent source mutation and clone/download quotas remain outside this validation boundary.

## Round 124: Validate Skill Trees Before Reading Manifests

- Local install, local update and Git install now validate selected source trees for symlinks/types and size budgets before reading SKILL.md. Previously manifest parsing preceded those checks.
- Sparse oversized-manifest fixture observes readFile calls and verifies install/update reject before reading that manifest, with no skill registration. Existing pinned Git and ordinary Skills flows continue passing.
- Twenty-two Skills budget/fixture/builtin tests passed; global lint (341 files) and both TypeScript projects passed. Full suite not rerun.
- This protects installation-time reads under static source conditions. Post-install manifest mutation and TOCTOU between validation and read still require separate handling.

## Round 125: Clean Up Failed Local Skill Copies

- Local installation now exclusively creates its destination before copying. Copy/digest/managed-metadata failures remove that owned destination; a pre-existing destination or failed exclusive mkdir never enters this cleanup path.
- Fault-injection regression writes a partial file then fails copy, verifies no target or registration remains, retries successfully, and confirms a later duplicate install preserves the installed content.
- Twenty-three Skills fixture/budget/builtin tests passed; global lint (341 files) and both typecheck projects passed. Full suite not rerun.
- This is ordinary exception cleanup for local install, not atomic publication or crash recovery. Git install cleanup and hostile concurrent destination replacement remain separate concerns.

## Round 126: Clean Up Failed Git Skill Installs

- Git installs resolve the checked-out commit before creating managed storage, then exclusively create the destination. Copy/digest/source-metadata errors remove only the newly owned destination; existing installations are rejected before that cleanup scope.
- Real pinned file-URL repository fixtures inject partial-copy and source-metadata failures. Both verify absent managed target/registration and empty clone staging, then retry successfully and confirm duplicate installation preserves existing content.
- Twenty-five Skills fixture/budget/builtin tests passed; global lint (341 files) and both TypeScript projects passed. Full suite not rerun.
- Exception cleanup does not provide atomic publication, crash recovery, or protection from hostile concurrent directory replacement. Clone transfer quotas remain outstanding.

## Round 127: Recheck Installed Skill After Staging

- Local update recomputes the installed tree digest after preparing the candidate and before moving the old directory to backup. Changes made during staging now reject the update rather than overwrite local work.
- Deterministic copy-boundary injection modifies installed SKILL.md during staging. Regression verifies original content plus user edit survive, source metadata is unchanged, and no staging/backup directory remains.
- Twenty-six Skills fixture/budget/builtin tests passed; global lint (341 files) and both typecheck projects passed. Full suite not rerun.
- A TOCTOU interval remains between the final digest check and rename; this is not a filesystem transaction or protection against a hostile concurrent writer.

## Round 128: Reject Installed Links Before Skill Replacement

- The directory digest ignores links, so a user-added symlink could previously leave the installed digest unchanged and be removed during replacement. Updates now validate the installed tree before its initial digest and again after staging, before replacement.
- Real junction fixtures add a link either before update or during staging. Both reject while preserving the link, old manifest and external target; staging/backup directories do not remain.
- Twenty-eight Skills fixture/budget/builtin tests passed; global lint (341 files) and both typecheck projects passed. Full suite not rerun.
- Final check-to-rename races and hostile concurrent directory replacement remain outside this best-effort conflict protection.

## Round 129: Bound Installed Skill Hash Inputs

- Local update applies the existing file-count/per-file/aggregate byte budgets to installed content before both initial and post-staging digest calculations. Oversized local additions now reject before readFile hashes their contents.
- Sparse-file fault fixtures cover oversized additions before update and during staging. Both preserve installed manifest and user data, verify no large-file read occurs, and leave no staging/backup directory.
- Thirty Skills fixture/budget/builtin tests passed; global lint (341 files) and both typecheck projects passed. Full suite not rerun.
- This is a static validation guard; a concurrent writer can still grow a file between stat validation and hashing. Handle-based bounded reads remain future work.

## Round 130: Stream Skill Digests With Runtime Byte Limits

- Skill digests now read through file handles into a reused 64 KiB buffer, enforcing per-file and aggregate limits on actual bytes read. Handles close in finally and opened targets must be regular files. No whole-file readFile allocation is used for digest content.
- Regression verifies a multi-chunk binary digest matches the prior path-plus-content SHA-256 algorithm and injects file growth at open after static validation; update rejects during hashing and preserves installed content.
- Thirty-one Skills budget/fixture/builtin tests passed; global lint (341 files) and both TypeScript projects passed. Full suite not rerun.
- A read can exceed the limit by at most one bounded chunk before rejection. Snapshot consistency under concurrent writes and symlink replacement before open are not solved by byte-bounded hashing.

## Round 131: Preserve Omission Notice for Link-Only Directories

- list_files no longer returns (empty) before appending its external-link notice when every entry was skipped for physical workspace escape.
- Real junction fixture compares a truly empty directory with an external-link-only directory for both list_files and search_files, asserting the omission notice and absence of external target paths, names and contents.
- Eleven file-path/permission tests passed; global lint (341 files) and both typecheck projects passed. Full product suite not rerun.

## Round 132: Reject Failed Patch Checkpoint Diffs

- GitService.checkpoint now checks diff success before creating the checkpoint directory or writing a patch. Failed diffs return stderr (or a clear fallback), no success ref, and no partial stdout artifact.
- Fault tests cover failed diffs with partial stdout and with/without stderr. A real repository test verifies successful patch contents remain correct.
- Eleven checkpoint/snapshot/review tests passed; global lint (342 files) and both typecheck projects passed. Full product suite not rerun.

## Round 133: Prevent Patch Checkpoint Filename Collisions

- Patch checkpoint filenames now include a random UUID in addition to timestamp and label. Exclusive wx writes prevent replacement of an existing file even if a path collides.
- Fixed-clock regression creates two same-label checkpoints and verifies separate paths, retained distinct content and two files. Existing real Git patch and snapshot/review tests remain passing.
- Twelve checkpoint/snapshot/review tests passed; global lint (342 files) and both typecheck projects passed. Full suite not rerun.
- This prevents filename overwrite, not partial writes on crashes or atomic publication of checkpoint data.

## Round 134: Include Reversible Binary Checkpoint Patches

- Patch checkpoint diff now uses --binary so tracked binary changes contain an applicable patch instead of only a binary-difference notice. External diff/textconv suppression remains unchanged.
- Real Git fixture confirms checkpoint creation leaves changed bytes intact and revertCheckpoint restores the original binary bytes exactly.
- Thirteen checkpoint/snapshot/review tests passed; global lint (342 files) and both typecheck projects passed. Full product suite not rerun.
- Patch checkpoints remain tracked diffs against HEAD, not complete untracked-file backups; large binary output remains subject to GitService's output cap.

## Round 135: Pin Patch Diff to Captured Checkpoint Commit

- checkpoint now passes the initially resolved commit ID to git diff instead of resolving mutable HEAD again. The returned ref and patch comparison base therefore agree if HEAD advances between subprocesses.
- Deterministic HEAD-movement fixture verifies exact diff arguments and saved patch baseline. Real binary/text checkpoint and snapshot/review coverage remains passing.
- Fourteen checkpoint/snapshot/review tests passed; global lint (342 files) and both TypeScript projects passed. Full suite not rerun.
- This pins the commit baseline only; concurrent working-tree changes during diff are not made atomic.

## Round 136: Continue Search After Oversized Files

- search_files now skips individual oversized files instead of stopping all traversal. A separate omission flag preserves the safety-limits marker; global byte/entry/output/result budgets still stop the scan.
- Regression places an oversized file alongside a matching small file and verifies the small-file hit plus incompleteness marker. A no-hit query with skipped content is not reported as a complete No matches result.
- Thirteen file-path/permission/shell-budget tests passed; global lint (342 files) and both typecheck projects passed. Full suite not rerun.
- Search still uses readFile after stat; concurrent file growth and allocation limits during actual reads remain separate work.

## Round 137: Bound Actual File Search Reads

- search_files opens regular-file handles and reads into a buffer capped by the lesser of the per-file limit and remaining aggregate budget plus one probe byte. Actual raw bytes, not decoded UTF-8 length, consume the budget.
- Oversized reads discard partial content and report incomplete results; handles close in finally. Special files are skipped before opening and opened targets are rechecked as regular files.
- Fault fixture grows a file to four times the limit between stat and open, confirms its partial hit is excluded and a later small-file hit survives. Fourteen file-path/permission/shell-budget tests passed; lint (342 files) and typecheck passed.
- Full suite not rerun. Concurrent content consistency and path replacement before open remain outside this resource bound; the byte probe may exceed the aggregate limit by one byte.

## Round 138: Stream File Tool Directory Enumeration

- list_files and search_files now iterate opendir handles instead of first allocating a full readdir array. Existing traversal budgets can stop consumption without materializing all entries.
- Regression makes eager readdir fail, verifies recursive list/search still return expected results, and checks all observed directory handles are closed after completion.
- Fifteen file-path/permission/shell-budget tests passed; global lint (342 files) and both typecheck projects passed. Full suite not rerun.
- This reduces eager directory allocation; it is not an OS-level memory quota or a snapshot of concurrently changing directories.

## Round 139: Bound Search Directory Handle Depth

- search_files now limits traversal depth to MAX_FILE_TOOL_DEPTH (8), bounding the active parent directory iterator chain. Overdeep branches are skipped without stopping shallow sibling traversal.
- Depth omissions retain the safety-limits marker, including searches with no hits. Regression verifies boundary-depth hits and shallow siblings remain visible while deeper hits are omitted.
- Sixteen file-path/permission/shell-budget tests passed; global lint (342 files) and both typecheck projects passed. Full suite not rerun.
- Searches beyond this depth are intentionally partial; users can target a deeper starting directory for a narrower search.

## Round 140: Recheck Cancellation After Tool Approval

- executeTool now checks AbortSignal again after the approval await, preventing a delayed approval from starting a write or command on an already-cancelled run.
- Deferred-approval tests cover write_file and run_command: cancel while approval is pending, then approve, and verify cancelled status with no marker file.
- Eighteen tool/path/permission/shell-budget tests passed; global lint (343 files) and both TypeScript projects passed. Full suite not rerun.
- This guards the post-approval dispatch boundary; it does not roll back writes already in progress or cancel an approval promise that never settles.

## Round 141: Abort Tool Approval Waits

- executeTool now stops waiting when AbortSignal fires even if the approval provider has not settled. Abort listeners are removed on cancellation or approval settlement, and late decision failures retain a rejection handler.
- Write/command regressions now await cancelled tool completion before granting approval; a separate late-rejection test verifies no unhandled rejection is emitted.
- Nineteen tool/path/permission/shell-budget tests passed; global lint (343 files) and both TypeScript projects passed. Full suite not rerun.
- This cancels the tool's wait, not the provider's pending approval record or underlying workflow. Started side effects remain outside this pre-dispatch guard.

## Round 142: Cancel Recursive File Traversal

- list_files/search_files now receive AbortSignal, check it during directory iteration and after traversal, and search checks it between bounded file reads. Search's unreadable-file fallback rethrows cancellation rather than swallowing it.
- Tool error handling reports cancelled when the signal is aborted. Deterministic directory-open injection verifies both tools stop and their directory handles are closed.
- Twenty-one tool/path/permission/shell-budget tests passed; global lint (343 files) and both typecheck projects passed. Full suite not rerun.
- Cancellation is cooperative between filesystem operations; an already-pending kernel I/O request is not forcibly interrupted by these checks.

## Round 143: Recheck Cancellation During Write Preparation

- write_file receives AbortSignal and checks it before creating parents, before truncating an existing validated target, and before exclusive creation of a missing target.
- Deterministic lstat-boundary cancellation tests verify an existing file retains original content and a missing target is not created, with cancelled tool status.
- Twenty-three tool/path/permission/shell-budget tests passed; global lint (343 files) and both typecheck projects passed. Full suite not rerun.
- Already-created parent directories are not rolled back, and cancellation does not transactionally undo writes that have started.

## Round 144: Bound read_file Input Allocation

- read_file now requires regular files and rejects input over 4 MiB. Handle reads use a fixed ceiling plus one probe byte, so growth after the initial stat cannot trigger an unbounded readFile allocation; handles close in finally.
- Regression covers CRLF line-range formatting, directory rejection, static oversize, and growth from a small file to 8 MiB at open, with closed-handle verification.
- Twenty-three tool/read-budget/path/approval/permission tests passed; global lint (344 files) and both typecheck projects passed. Full suite not rerun.
- Large files are explicitly rejected even for small requested ranges; streaming large-file pagination remains unimplemented. This does not guarantee content consistency under concurrent writes.

## Round 145: Cancel Bounded File Reads

- read_file now receives AbortSignal and checks cancellation before opening, between handle reads, and before returning formatted content.
- Open-boundary cancellation fixture verifies cancelled status, no file-content return and a closed file handle. Existing size-budget and line-range behavior remains covered.
- Twenty-four read-budget/tool-cancellation/path/permission tests passed; global lint (344 files) and both TypeScript projects passed. Full suite not rerun.
- Cancellation remains cooperative; pending kernel reads are awaited rather than forcibly interrupted.

## Round 146: Bound Formatted read_file Output

- read_file now counts UTF-8 bytes including line-number prefixes and separators, returning complete lines within the 1 MiB output budget plus a fixed truncation notice. Line bounds are normalized to integers.
- Regression verifies an overlong line is omitted with disclosure, earlier lines survive, and a later explicit line range can still be retrieved; fractional bounds produce integral line numbers.
- Twenty-five read-budget/tool-cancellation/path/permission tests passed; global lint (344 files) and both typecheck projects passed. Full suite not rerun.
- A single line larger than the output ceiling is not returned in partial chunks. Large-file pagination remains outside this change.

## Round 147: Accept Exact MCP Tool Limits With Empty Servers

- Removed the pre-server count rejection in McpToolBridge. The per-declaration limit still rejects tool 129, but a server exposing no tools after the first 128 no longer causes a false overflow.
- Regression verifies 128 declarations plus an empty server succeed; adding one tool to the latter fails and previously published routes remain callable.
- Nine MCP schema/routing/Host lifecycle tests passed; global lint (344 files) and both typecheck projects passed. Full suite not rerun.
- SDK listTools still materializes each server response before bridge iteration; this does not bound upstream response allocation.

## Round 148: Stop MCP Discovery Between Servers on Cancellation

- McpToolBridge checks AbortSignal before and after each server listTools call, so a server that returns despite cancellation cannot trigger declaration parsing or subsequent server requests.
- Regression aborts inside an upstream call, verifies the returned declaration getter is never read, only one server is queried, and the old published route remains usable.
- Ten MCP routing/schema/Host lifecycle tests passed; global lint (344 files) and both typecheck projects passed. Full suite not rerun.
- These checks do not interrupt an upstream promise that never settles; upstream cancellation support remains required for that case.

## Round 149: Validate Physical Patch Checkpoint Paths

- revertCheckpoint now resolves both project and patch paths, rejects physical escapes, requires a regular file, and passes the canonical target to Git apply.
- Real junction fixture verifies external targets are rejected before readFile or Git invocation; internal aliases remain accepted and directories are rejected. Existing binary/text checkpoint behavior remains covered.
- Fifteen checkpoint/snapshot/review tests passed; global lint (344 files) and both typecheck projects passed. Full suite not rerun.
- Path validation is not an OS sandbox; concurrent replacement between validation and Git opening the patch remains possible.

## Round 150: Refresh Full Integration Evidence

- Initial complete Electron-ABI run reported 867 passed, 5 skipped and one clean-worker merge timeout at the default 5s deadline. The isolated case passed in 4.06s. Only that real-Git integration case now has a 30s test timeout; production timeouts are unchanged.
- Corrected an obsolete skipped hook-suppression test to assert the actual policy: user pre-commit and post-merge hooks execute. Its marker lives inside .git, both hook names are asserted, and it now runs on Windows rather than being skipped.
- Final complete Windows Electron-ABI run: 185 files passed, 1 file skipped; 869 tests passed, 4 skipped (873 total), exit 0, 160.74s. Global lint (344 files) and both TypeScript projects passed.
- No installer, release signing, clean-machine packaging validation or OS isolation was delivered by this verification round. Windows results do not substitute for POSIX execution coverage.

## Round 151: Actually Suppress Smudge-Only Filters on Restore

- Audit found prior snapshot overrides enumerated/cleared clean and process but not smudge, despite earlier logs claiming smudge protection. Discovery and command-scoped overrides now include smudge-only filters explicitly.
- New fixture uses valid newline-terminated attributes and a quoted executable helper. Ordinary checkout proves the helper runs; subsequent raw snapshot/restore preserves captured bytes without recreating its marker. Expected bytes are captured after checkout to accommodate ambient autocrlf settings.
- Eleven Git smudge/helper/snapshot tests passed; lint (345 files) and typecheck passed. Full suite was not rerun after this change; round 150 remains the latest full-suite evidence.
- Concurrent filter configuration changes between discovery and Git operations remain outside this mitigation.

## Round 152: Suppress Clean Filters During write-tree

- Added a real clean-filter positive control: ordinary Git add writes a marker and stages converted content. Raw snapshot must preserve modified worktree bytes and the user's index without executing the helper.
- The new test exposed helper execution during snapshot write-tree, which lacked the overrides used by add/renormalize. write-tree now receives the same filter and raw-byte configuration.
- Per-command side-effect assertions identify the command if execution recurs. Ten Git filter/snapshot/review tests passed; lint (345 files) and both typecheck projects passed. Full suite not rerun.
- This corrects earlier overbroad no-clean-execution claims; concurrent repository configuration mutation remains outside the tested boundary.

## Round 153: Parse Filter Keys With NUL Delimiters

- Snapshot filter discovery now requests Git's NUL-delimited key output and refuses unparseable records instead of silently ignoring them. Real Git fixture verifies valid spaced/dotted subsection names survive into all six snapshot capture commands.
- Initial newline-key hypothesis was rejected by Git itself (invalid key); no newline-key exploit is claimed.
- Updated snapshot stability mock to recognize write-tree after the command-scoped flags added in round 152. It again verifies two differing captures cause failure.
- Eleven Git filter/snapshot/stability tests passed; global lint (345 files) and typecheck passed. Full suite not rerun; latest full-suite evidence remains round 150.

## Round 154: Reject Incomplete Filter Discovery Results

- Snapshot filter discovery accepts nonzero status only for exit 1 with empty stdout/stderr (Git's no-match result). Other failures cannot supply partial overrides. Successful nonempty output must end in a NUL terminator.
- Fault fixtures cover truncated output, malformed records, exit 1 with partial stdout or stderr, and other failure codes, verifying no capture commands are invoked. A clean no-match fixture confirms normal capture remains reachable.
- Seventeen Git filter/snapshot/stability tests passed; global lint (345 files) and both typecheck projects passed. Full suite not rerun.

## Round 155: Normalize Checkpoint Diff Display Settings

- Checkpoint generation explicitly disables color and selects standard a/ and b/ path prefixes, independent of ambient diff display configuration. User repository configuration is not rewritten.
- Real Git regression enables always-color, noprefix and custom prefixes, verifies plain standardized patch output, and reverse-applies it successfully. Existing binary and captured-baseline tests remain passing.
- Eight checkpoint/review tests passed; global lint (345 files) and both typecheck projects passed. Full product suite not rerun.

## Round 156: Normalize Checkpoint Line Indicators

- Checkpoint diff explicitly sets new/old/context indicators to standard plus/minus/space, preventing custom display indicators from making stored patches inapplicable.
- Real Git round-trip fixture now combines custom indicators with always-color and custom prefixes, includes an unchanged context line, and verifies reverse application restores the original content.
- Eight checkpoint/review tests passed; global lint (345 files) and both typecheck projects passed. Full product suite not rerun. User Git display configuration remains unchanged.

## Round 157: Make Filter Fixtures Effective and Handle Required Filters

- Corrected literal backslash-n attributes and unquoted Windows helper paths in the older helper fixture. Added a tracked-file textconv positive control before verifying product diff suppression; removed unsupported pager coverage wording.
- Effective attributes exposed that required=true filters prevented raw snapshots when transformation commands were blanked. Snapshot-only overrides now also set required=false, consistent with the raw-byte backup policy; ordinary Git config is unchanged.
- Twenty Git helper/filter/stability/snapshot tests passed; global lint (345 files) and both typecheck projects passed. Full suite not rerun.
- Earlier required-filter success claims were based on ineffective attributes and should not be treated as evidence. This round provides effective fixture coverage; concurrent config mutation remains a limitation.

## Round 158: Correct Shared JSON Budget Accounting

- stringifyBounded identifies the root by first invocation instead of an empty key, so ordinary empty-string properties include key/colon/comma costs. Object child counts reset for each serialized occurrence, avoiding false overflow on shared references.
- A final UTF-8 byte check prevents returning an oversized serialized string if incremental estimation misses a case. Exact-boundary regressions include nested empty keys and repeated objects.
- Nine serializer/MCP schema/Host response/Store event tests passed; global lint (345 files) and both typecheck projects passed. Full suite not rerun.
- Final checking is a return-size guarantee, not a bound on arbitrary toJSON/getter execution or all transient serialization allocation.

## Round 159: Persist the Validated Event JSON

- RuntimeStore.emit retains the bounded serialized payload and inserts that exact string instead of serializing the original object again. Returned event payloads are parsed from the same JSON, detached from caller mutation.
- Regressions cover a getter that throws on a second read, a toJSON that would grow beyond the budget on a second call, persisted/returned consistency, and nested input mutation after emission.
- Thirteen Store/runtime/Host reliability/serializer tests passed; global lint (345 files) and both typecheck projects passed. Full suite not rerun.
- This prevents second-pass size bypass and side effects, not arbitrary cost or effects during the first getter/toJSON execution.

## Round 160: Validate Shared Serializer Byte Budgets

- stringifyBounded now requires a non-negative safe integer byte limit. NaN/infinite/fractional/negative/unsafe values fail before JSON.stringify can invoke payload conversion.
- Regressions verify invalid budgets do not invoke toJSON, zero rejects nonempty JSON, and exact primitive byte budgets succeed.
- Seventeen serializer/MCP schema/Store event/Host response tests passed; global lint (345 files) and both typecheck projects passed. Full suite not rerun.
- Existing production callers use valid constant budgets; this is defensive API hardening rather than evidence of an exposed user-configurable budget bypass.

## Round 161: Validate Serialized Event Payload Shape

- RuntimeStore.emit now checks that serialized payloads parse to non-null, non-array objects. toJSON results that violate RunEvent's object contract use the bounded fallback rather than a TypeScript-only cast.
- Regression covers null/array/string/number/boolean conversion results, single invocation, event identity and durable/returned consistency. Nested null and arrays inside valid object payloads remain supported.
- Twenty-one Store/runtime/Host reliability/serializer tests passed; global lint (345 files) and both typecheck projects passed. Full suite not rerun.

## Round 162: Account Boxed JSON Primitives Correctly

- stringifyBounded recognizes Number/String/Boolean wrapper objects with Node util.types and normalizes them once before accounting, matching native JSON unboxing rather than charging object braces.
- Exact-boundary fixtures cover nested wrappers, NaN/infinity, empty strings and booleans; custom numeric coercion is invoked once. BigInt-valued number coercion still throws TypeError like native JSON.
- Initial serializer/schema/Store/Host group passed 19 tests; after the final ToNumber correction, serializer/Store rerun passed 14 tests. Global lint (345 files) and both typecheck projects passed. Full suite not rerun.
- Arbitrary conversion method execution remains caller-controlled; this change corrects accounting and avoids duplicate conversion, not code isolation.

## Round 163: Authenticate Event Broadcast Recipients

- Host previously validated request tokens but broadcast events to every connected socket. It now tracks sockets that presented the valid Host token and sends events only to those connections; close/error cleanup removes their authenticated state.
- Real IPC regression emits before authentication and after wrong-token requests, verifies zero event frames, then authenticates and verifies only subsequent events arrive. Normal provider/Engine event propagation remains passing.
- Eleven Host transport/reliability/provider/response-limit tests passed; global lint (345 files) and both typecheck projects passed. Full suite not rerun.
- Token secrecy and Windows named-pipe/file ACLs remain separate boundaries; this does not prevent a process that obtains the valid token from authenticating.

## Round 164: Expire Unauthenticated IPC Connections

- Accepted Host sockets receive a fixed 10-second authentication deadline. Unauthenticated sockets are destroyed at expiry; successful token validation exempts the connection. The timer is unref'ed and cleared during socket cleanup.
- Real IPC with controlled timeout scheduling verifies an idle socket closes and an authenticated peer remains connected. Existing event-authentication and request-budget flows remain passing.
- Twelve Host transport/reliability/request-budget tests passed; global lint (345 files) and both typecheck projects passed. Full suite not rerun.
- A fixed deadline limits individual unauthenticated occupancy, not sustained reconnect attacks or operating-system access to the endpoint.

## Round 165: Use Timing-Safe Host Token Comparison

- Host validates token character/UTF-8 byte lengths before using crypto.timingSafeEqual on matching-length buffers, replacing ordinary string equality for the secret comparison.
- Real IPC regression rejects a same-length wrong token, a multibyte mismatch and a longer token, then successfully authenticates on the same connection and receives subsequent events.
- Twelve Host transport/reliability/request-budget tests passed; global lint (345 files) and both typecheck projects passed. Full suite not rerun.
- This hardens the comparison primitive only; parsing, validation and the whole request lifecycle are not claimed to run in constant time. Token storage/ACL protection remains separate.

## Round 166: Stop Coalesced Frames After Reader Close

- RequestFrames checks its own closed state after each emitted frame, not just the caller's optional continuation predicate. Closing from the callback now stops remaining frames in the same push.
- Regression verifies only the first frame is emitted, trailing partial data is not retained, and subsequent pushes reject as closed. Existing Host oversized-frame and authentication flows remain passing.
- Twelve framing/Host limit/transport tests passed; global lint (345 files) and both typecheck projects passed. Full suite not rerun.
- This stops future frame dispatch, not asynchronous requests already dispatched before closure.

## Round 167: Strengthen Host Oversized-Frame Evidence

- The older Host coalesced-frame fixture used literal backslash-n separators and invalid tokens, so zero dispatch could not prove rejection of a valid trailing JSONL request. It now uses actual newline delimiters and the fixture Host token.
- A same-connection positive control first dispatches hostStatus successfully. Oversized frame plus authenticated trailing request then closes the socket with zero additional dispatches; a fresh client confirms Host remains available.
- Twelve framing/Host limit/transport tests passed; global lint (345 files) and both typecheck projects passed. No production behavior changed this round; full suite not rerun.

## Round 168: Reject Frame Timeout Overflow

- RequestFrames now accepts idle timeouts only in Node's supported 1..2147483647 millisecond integer range. Larger safe integers no longer silently become near-immediate Node timers. The production 15-second default is unchanged.
- Regression covers invalid values and the maximum valid boundary. Idle-fragment expiration/reset tests now advance a controlled clock rather than depending on short real sleeps.
- Thirteen framing/Host limit/transport tests passed; global lint (345 files) and both typecheck projects passed. Full suite not rerun.

## Round 169: Close Frame Reader on Consumer Exceptions

- RequestFrames now permanently closes itself if the synchronous emit callback throws, then rethrows the original exception. Later frames cannot be accepted by a reader whose consumer failed.
- Regression covers fragmented input plus coalesced trailing frames, no partial retention, later-push rejection and removal of the prior idle timer.
- Fourteen framing/Host limit/transport tests passed; global lint (345 files) and both typecheck projects passed. Full suite not rerun.
- This handles synchronous consumer exceptions only; asynchronous request failures remain the dispatcher's responsibility.

## Round 170: Validate Request Concurrency Budgets

- RequestBudget now rejects non-finite, fractional, negative or unsafe limits. Zero remains supported to deliberately disable a lane; production defaults stay at 32 ordinary and 8 control requests.
- Tests cover invalid values in both positions, independently disabled lanes, and idempotent release. Existing real Host request admission and authentication regressions remain passing.
- Fourteen request-budget/Host budget/transport tests passed; global lint (345 files) and both typecheck projects passed. Full suite not rerun.
- Current Host uses valid defaults; this is defensive API validation, not a claim of a publicly configurable concurrency bypass.

## Round 171: Bound and Correlate Host Probe Replies

- probeHost retains its generated request ID and requires the response ID to match before accepting ready status. Response fragments are byte-counted before accumulation and capped at the existing 4 MiB Host response limit; the 400ms deadline is unchanged.
- Real IPC fixtures cover fragmented valid replies, missing/wrong IDs and oversized unterminated output. Existing launch and transport authentication flows remain passing.
- Twelve probe/launch/transport tests passed; global lint (346 files) and both typecheck projects passed. Full suite not rerun.
- Correlation is not cryptographic endpoint authentication; local discovery metadata and endpoint permissions remain separate trust boundaries.

## Round 172: Bound Host Discovery Metadata Reads

- readHostInfo requires a regular metadata file, caps actual read bytes at 16 KiB plus one probe byte, and closes its handle on all paths. Discovery PIDs must be positive safe integers.
- Regression covers valid records, zero/negative/fractional/unsafe PIDs, oversized files and growth to 32 KiB after stat, including closed-handle verification.
- Ten discovery/launch/probe/stop-metadata tests passed; global lint (347 files) and both typecheck projects passed. Full suite not rerun.
- A syntactically valid PID is not proof of process identity; endpoint probing and OS permissions remain required.

## Round 173: Clean Up Failed HostClient Sends

- HostClient serializes requests before adding them to pending and removes pending entries if socket.write throws synchronously. Callback-based write failures retain their existing cleanup.
- Real Host regression covers circular params, BigInt, throwing toJSON and injected synchronous write failure, verifying zero pending entries and a subsequent successful request.
- Eleven client-send/Host reliability/launch tests passed; global lint (348 files) and both typecheck projects passed. Full suite not rerun.
- Requests successfully sent but never answered still need separate timeout/cancellation handling; this change covers pre-send and immediate send failures.

## Round 174: Bound Desktop Host Response Frames

- HostClient now counts UTF-8 bytes per JSONL frame before appending fragments, using the shared 4 MiB response ceiling. Oversized complete or partial frames destroy the connection; close handling rejects pending requests and resets accounting.
- Real IPC fixtures test oversized terminated/unterminated output and a coalesced stream whose total exceeds the cap while each frame remains valid. Only oversized individual frames fail; normal provider event delivery still passes.
- Eleven client-frame/client-send/Host reliability/provider tests passed; global lint (349 files) and both typecheck projects passed. Full suite not rerun.
- This bounds retained framing input, not the lifetime or aggregate size of parsed application state.

## Round 175: Ignore Replaced HostClient Socket Callbacks

- HostClient data and close callbacks now act only when their captured socket is still the current connection. A late close from an old socket can no longer reject new pending requests or clear new framing state.
- Real reconnect fixture injects stale data and close notifications while a fresh request is pending, verifies no buffer contamination or pending loss, and observes the new request complete successfully.
- Eleven client-send/client-frame/Host reliability tests passed; global lint (349 files) and both typecheck projects passed. Full suite not rerun.
- This isolates callbacks from established replaced sockets; pending connection-establishment cancellation remains separate work.

## Round 176: Await the Shared HostClient Handshake

- connect now checks an in-progress connection promise before accepting an already-connected socket, so concurrent requests cannot bypass unfinished snapshot/replay initialization.
- Real Host fixture delays snapshot handshake completion, verifies a concurrent hostStatus is not dispatched early, then releases the gate and verifies one successful request.
- Twelve client-send/client-frame/Host reliability tests passed; global lint (349 files) and both typecheck projects passed. Full suite not rerun.
- The shared handshake can still wait indefinitely for an unresponsive peer; a handshake deadline remains separate work.

## Round 177: Discard Failed Snapshot Handshakes

- HostClient destroys the connection when snapshot initialization rejects, clearing its current socket/info/framing state and rejecting pending work only if that socket is still current. The original error is preserved.
- Injected handshake failure regression verifies the old socket is destroyed and retry performs a second snapshot on a fresh socket before ordinary hostStatus succeeds.
- Thirteen client-send/client-frame/Host reliability tests passed; global lint (349 files) and both typecheck projects passed. Full suite not rerun.
- This recovers rejected handshakes; a peer that never settles the handshake still requires a deadline.

## Round 178: Time Out Snapshot Initialization

- HostClient snapshot handshake now has a dedicated 10-second deadline. Expiry follows existing failed-handshake cleanup, rejects waiting requests and permits a fresh connection; timers clear on settlement and do not keep the process alive.
- Real Host fixture suspends snapshot dispatch, advances controlled time, verifies timeout/socket/pending cleanup, then releases the old operation and retries successfully.
- Fourteen client-send/client-frame/Host reliability tests passed; global lint (349 files) and both typecheck projects passed. Full suite not rerun.
- The deadline begins after socket connection and applies only to initialization, not ordinary potentially long-running requests or OS connection establishment.

## Round 179: Isolate HostClient Event Subscriber Exceptions

- Each synchronous event listener is now isolated so one throwing subscriber cannot stop later listeners or interrupt snapshot-response completion. Cursor/deduplication behavior remains unchanged.
- Real Host fixture installs a throwing listener followed by a healthy one, verifies both replayed and live events reach the healthy subscriber, and confirms requests complete with no pending entries.
- Fifteen client-send/client-frame/Host reliability tests passed; global lint (349 files) and both typecheck projects passed. Full suite not rerun.
- This isolates synchronous exceptions, not asynchronous listener rejections or recovery of a failing subscriber's own UI state.

## Round 180: Handle Async HostClient Subscriber Rejections

- Event listener results are normalized with Promise.resolve and rejection handlers without awaiting them, extending synchronous isolation to async callbacks while preserving dispatch progress.
- Real replay/live fixture adds a listener that rejects after setImmediate and observes completed failures without attaching test-side catches to its promises. Healthy delivery and pending request completion remain intact, with no unhandled rejection.
- Fifteen client-send/client-frame/Host reliability tests passed; global lint (349 files) and both typecheck projects passed. Full suite not rerun.
- Subscriber failures are isolated, not retried; this does not restore a failed listener's own state or roll back its effects.

## Round 181: Validate Replay Cursor and Event Sequences

- Saved client cursors must be non-negative safe integers; fractional values are no longer silently floored and overflowing JSON numbers cannot set an infinite cursor. Incoming events require positive safe integer sequences.
- Real Host replay tests cover persisted 1e309, fractional, negative and unsafe values. Invalid live events leave the cursor/dedup state untouched, allowing a subsequent valid event with the same ID.
- Seventeen client-cursor/client-send/Host reliability tests passed; global lint (350 files) and both typecheck projects passed. Full suite not rerun.
- A syntactically valid but future cursor still requires coordination with server sequence state; this validates numeric representation only.

## Round 182: Correlate Snapshot Event Replay

- HostClient records each pending request method and consumes result.events only for successful responses matching an outstanding snapshot request. Unknown IDs, other methods and failed replies cannot advance replay state through a result payload.
- Regression verifies all three rejected replay cases leave the cursor untouched, while a correlated successful snapshot delivers events and resolves its request. Existing real handshake/live event flows remain passing.
- Eighteen client-cursor/client-send/Host reliability tests passed; global lint (350 files) and both typecheck projects passed. Full suite not rerun.
- Response correlation does not authenticate a malicious endpoint; standalone valid event frames remain part of the trusted Host protocol.

## Round 183: Reject Non-Boolean Host Response Status

- HostClient requires matched response ok values to be booleans instead of accepting arbitrary truthy values. Malformed statuses reject explicitly after removing the pending entry; non-string error payloads use a fixed fallback message.
- Regression covers missing/null/string/number/object/array statuses and malformed error values. Existing handshake/replay/frame/send cases remain passing.
- Sixteen client-frame/client-send/client-cursor tests passed; global lint (350 files) and both typecheck projects passed. Full suite not rerun.

## Round 184: Disconnect on Malformed Host Response Frames

- HostClient validates parsed response frames as objects and destroys the connection on invalid JSON or non-object frames instead of silently leaving requests pending.
- Real IPC cases cover malformed JSON, null, arrays and scalar frames followed by an otherwise valid response in the same write. Requests reject and pending clears; valid coalesced object frames remain accepted.
- Twenty client-frame/client-send/client-cursor tests passed; global lint (350 files) and both typecheck projects passed. Full suite not rerun.
- Disconnect does not automatically replay requests with potentially unknown side effects; callers must decide recovery policy.

## Round 185: Refresh Full Product Integration Evidence

- First full run: 925 tests passed, 4 skipped, one cleanup-warning merge/restart integration test exceeded its default 5s deadline (5.15s). Isolated reproduction passed in 4.03s. Only that real-Git test now uses 30s; assertions and production deadlines remain unchanged.
- Final complete Windows Electron-ABI run: 191 files passed, 1 skipped (192 total); 926 tests passed, 4 skipped (930 total), exit 0, 164.40s. The adjusted recovery case passed in 4.36s. Global lint (350 files) and both TypeScript projects passed.
- Skipped coverage: two OAuth loader/browser-flow cases excluded under Electron, one POSIX process-group case excluded on Windows, and the separate pre-commit rejection fixture excluded on Windows. These are not counted as verified.
- No installer, signing, clean-machine packaging proof or OS sandbox was delivered in this round. Passing integration fixtures does not establish commercial readiness.

## Round 186: Execute Pre-Commit Denial Coverage on Windows

- Removed the unnecessary Windows skip from the Git pre-commit rejection fixture and explicitly configured its hooks directory to avoid ambient hook-path interference.
- Real Git verifies rejecting policy leaves HEAD unborn, staging entries unchanged and working content intact. Updating the same fixture hook to permit commits then succeeds.
- Seven hook/helper/filter tests ran and passed with no skips; global lint (350 files) and both typecheck projects passed. No production code changed. Full-suite evidence remains round 185; no new full-suite count is inferred.

## Round 187: Handle the Final Cursor Persistence Failure

- HostClient now attaches failure handling to each cursor persistence chain's terminal promise, rather than relying on a future event to catch the previous write error.
- Fault fixture rejects the first disk write, verifies the chain settles and event delivery continues, then confirms the next event persists sequence 2 successfully.
- Nineteen client-cursor/client-send/Host reliability tests passed; global lint (350 files) and both typecheck projects passed. Full suite not rerun.
- Cursor persistence remains best effort. A process restart after a failed write can replay older events; no durable exactly-once delivery guarantee is claimed.

## Round 188: Bound Client Cursor Metadata Reads

- loadCursor requires a regular file and reads at most 4 KiB plus one probe byte through a closed-in-finally handle. Oversized or growing files are ignored, leaving the initial replay cursor at zero.
- Fixtures cover valid sequence loading, static oversize without opening, and growth to 8 KiB after stat with handle closure. Existing malformed-cursor replay coverage remains passing.
- Twenty-two client-cursor/client-send/Host reliability tests passed; global lint (350 files) and both typecheck projects passed. Full suite not rerun.
- Ignoring a damaged cursor can replay older events; cursor persistence remains best effort rather than exactly-once delivery.

## Round 189: Bound Outgoing HostClient Requests

- HostClient uses the shared bounded JSON serializer with MAX_HOST_REQUEST_BYTES before pending registration or socket writes. Oversized local requests reject without forcing the Host to disconnect the client.
- Real Host fixture verifies an oversized payload produces zero writes and zero pending entries, then successfully sends a normal request on the same socket.
- Twenty-one client-send/client-frame/Host reliability tests passed; global lint (350 files) and both typecheck projects passed. Full suite not rerun.
- The limit bounds serialized request frames, not allocations already made by the caller or arbitrary toJSON execution costs.

## Round 190: Honor Close During Client Connection Preparation

- establishConnection checks explicit closure after cursor loading and after discovery metadata reading, before opening a socket. Closed preparation cannot initiate a new connection merely because an earlier await finished.
- Deferred cursor-loading regression closes the client before release, verifies a closed error and zero createConnection calls, then explicitly retries successfully against a real Host.
- Twenty-four client-send/client-cursor/Host reliability tests passed; global lint (350 files) and both typecheck projects passed. Full suite not rerun.
- A socket already in OS connection establishment still needs separate cancellation/deadline management; these checks cover the pre-connect preparation boundary.

## Round 191: Bound and Cancel Transport Establishment

- HostClient tracks its connecting socket so close destroys pending transport attempts. Connection establishment has a separate 10-second deadline; connect/error/close/timeout settle once and clean temporary listeners/timer state.
- Stalled-socket fixtures exercise explicit close and deadline expiry, verify socket destruction and removed connect/close listeners, then retry successfully with a real Host.
- Twenty-two client-send/client-frame/Host launch tests passed; global lint (350 files) and both typecheck projects passed. Full suite not rerun.
- The transport and snapshot initialization deadlines are independent; ordinary business requests are not given a new timeout by this change.

## Round 192: Coalesce Pending Cursor Writes

- Cursor persistence now uses one worker and one latest pending sequence rather than appending a promise/write for every event. Events received during a write replace the queued cursor; errors remain best effort and do not block subsequent persistence.
- Blocked-write fixture delivers 250 events immediately, verifies the same worker is retained and only two writes occur, checks persisted sequence 250, then confirms event 251 can start another write.
- Twenty-seven client-cursor/client-send/Host reliability tests passed; global lint (350 files) and both typecheck projects passed. Full suite not rerun.
- This bounds cursor backlog, not the close-versus-in-flight-write ordering or cross-client persistence coordination.

## Round 193: Preserve Close-Time Cursor Against Late Writes

- close invalidates the cursor generation and clears queued persistence before synchronously flushing its latest sequence. Async writes use unique temporary files and publish via a small synchronous rename only if their generation is still current and the client is open.
- Old-generation temporary files are removed instead of published. Regression blocks sequence 1 writing, receives sequence 2, closes, then completes the old write and verifies the disk cursor stays at 2 without temporary leftovers.
- Twenty-eight client-cursor/client-send/Host reliability tests passed; global lint (350 files) and both typecheck projects passed. Full suite not rerun.
- This orders one client's close versus its async writes; independent clients sharing a cursor still require coordination. Tiny synchronous rename matches the existing synchronous close flush, but is not a general nonblocking I/O guarantee.

## Round 194: Refresh Build and Compiled Host Smoke Evidence

- npm run build completed successfully: renderer, Electron TypeScript, preload bundle, Vault build/bundle and Playwright Chromium 1169 staging. Native modules were not rebuilt; no installer/signing step ran.
- Added npm run verify:built-host, which imports generated runtime/client artifacts under installed Electron with an isolated temporary data directory. Authenticated hostStatus and snapshot succeed; Vault reports available. Verified Electron 38.3.0 / Node ABI 139, exit 0.
- Global lint (350 files) passed; the build includes both TypeScript checks. The new smoke script also passed its explicit Biome check. Full product suite was not rerun; round 185 remains the latest full-suite result.
- Vite warns about large chunks: the editor bundle is about 4.03 MB minified and the main chunk about 798 kB. Warnings were not suppressed. GUI rendering, clean-machine installer behavior, release signing and OS isolation are not established by this smoke test.

## Round 195: Verify Compiled Host Restart Persistence

- verify:built-host now creates a project and session through authenticated IPC, stops both client and Host, recreates them against the same temporary database, and verifies restored IDs, project path and session title.
- The restarted compiled Host reports ready and Vault available. Smoke passed under Electron 38.3.0 / ABI 139 with explicit restartVerified/projectRestored/sessionRestored output, exit 0.
- Reused round 194 build artifacts; no production source changed. Smoke-script Biome check and global lint (350 files) passed. Full suite, fresh build and installer packaging were not rerun.
- This exercises compiled local runtime persistence, not packaged ASAR resource resolution, clean-machine deployment or GUI behavior.

## Round 196: Validate Search Tool Install Destinations

- Environment inspection found TSUNAMI_SEARCH_TOOLS_SOURCE unset and no rg.exe in this workspace. No real binary version/runtime or reviewed-bundle staging claim is made; the release resource prerequisite remains outstanding.
- Runtime installation now rejects a linked/non-directory private bin and preflights every existing tool target as a regular non-link file before writing either executable.
- Real junction fixture verifies no external writes; an invalid fd target preserves an existing rg file. Nine search-tool/Engine-policy tests passed; global lint (350 files) and typecheck passed. Fixtures remain explicitly non-executable.
- Parent-directory replacement, check-to-write races and trusted binary provenance still require separate protection. No full suite or rebuild ran after this source change.

## Round 197: Publish Search Tools From Completed Temporary Files

- Each verified search tool is written through an exclusive 0700 temporary handle, closed, then renamed over its target. Ordinary write failures no longer truncate the active executable; owned temporary files are removed on completion/failure.
- Publication-failure injection verifies existing rg/fd fixture contents remain intact and no temporary files remain, followed by successful retry with verified bytes.
- Ten search-tool/Engine-policy tests passed; global lint (350 files) and both typecheck projects passed. Full suite/rebuild not rerun; executable fixtures are not real rg/fd binaries.
- Publication is per file, not a two-tool transaction. Concurrent parent-path replacement and replacing a running Windows executable remain outside this evidence.

## Round 198: Verify Partial Search Tool Write Failure Recovery

- Added a distinct fault fixture that writes actual partial bytes through the temporary file handle and then rejects, rather than only failing rename.
- Verifies handle closure, absence of temporary leftovers, preservation of both pre-existing tool files, and successful installation retry with verified source bytes.
- Eleven search-tool/Engine-policy tests passed; global lint (350 files) and both typecheck projects passed. No production behavior changed; full suite/rebuild not rerun.
- Fixtures are non-executable and do not establish actual rg/fd runtime compatibility or pairwise transactional publication.

## Round 199: Bound Retained Request Fragments

- RequestFrames now caps nonempty retained fragments at 65,536 per frame independently of its byte limit. Excess fragmentation closes the reader and releases accumulated parts instead of allowing millions of tiny array entries.
- Stress fixture verifies the exact fragment boundary can complete, counting resets for the next frame, and excess fragments prevent any current/later dispatch and reject subsequent pushes.
- Thirteen framing/Host frame-limit/request-budget tests passed; global lint (350 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Extremely fragmented requests can now be rejected even below the byte ceiling; the limit controls retained fragment overhead, not total process memory or sustained reconnect traffic.

## Round 200: Limit Incomplete Frame Lifetime

- RequestFrames adds a fixed 60-second lifetime for a partial frame alongside its sliding idle timeout. Activity refreshes idle time only; completion/close/failure clears both timers, and timers are unref'ed.
- Controlled-clock regressions keep sending before every idle deadline yet still observe fixed lifetime expiry exactly once, and verify completed frames cancel old deadlines before starting fresh ones.
- Seventeen framing/Host frame-limit/transport tests passed; global lint (350 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- The deadline governs incomplete request transmission, not execution time of already-dispatched operations or sustained reconnect denial of service.

## Round 201: Bound HostClient Outstanding Requests

- HostClient reuses RequestBudget (32 ordinary/8 control) before serialization, registration or sending, rejecting excess work locally with no hidden queue. Promise settlement releases slots for success, failures and disconnects.
- Saturation fixture verifies ordinary exhaustion leaves control slots available, both lanes reject overflow without writes, a reply frees capacity, and disconnect/reconnect restores normal operation.
- Twenty-one client-send/Host request-budget/budget-unit tests passed; global lint (350 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Unanswered ordinary requests still occupy their slots until settlement/disconnect; this bounds pending memory rather than providing per-method execution deadlines.

## Round 202: Bound Snapshot Replay Queries

- Host snapshot validation rejects unsafe integer cursor/limit parameters and eventLimit above 1000. Store.snapshot defensively caps direct-call event limits at 1000, retaining a 500 fallback for invalid internal values.
- Database fixture creates 1005 events and verifies exact boundary, oversized direct-call cap, fallback and ordered small replay. Real IPC rejects excess limits while accepting the client's existing 1000-event handshake size.
- Twenty-seven replay-budget/runtime/client-send/client-cursor tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- This caps event query cardinality, not all snapshot collections or their aggregate serialized size.

## Round 203: Reject Invalid Event Query Limits

- RuntimeStore.listEvents validates cursor and limit as non-negative safe integers before SQL, preventing negative LIMIT values from becoming unlimited SQLite reads and rejecting unsafe sequence comparisons.
- Tests cover negative/fractional/non-finite/unsafe inputs, zero-limit empty results and legitimate 100,000-event recovery-page requests. Goal recovery/lifecycle regressions remain passing.
- Twelve replay-budget/Goal recovery/lifecycle/runtime tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Valid internal large queries are intentionally not capped by this API; callers still own resource/page-size policy.

## Round 204: Page Goal No-Progress Recovery

- GoalController replaces its fixed first-100000-event recovery read with sequential 1000-event pages, so later durable no-progress counts are not silently omitted after long histories.
- Real database regression inserts more than one page with an older count and a later count of two, verifies page cursors and sizes, then confirms the next unchanged tick blocks at three.
- Thirty-one Goal recovery/lifecycle/runtime and replay-budget tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Recovery still scans historical events synchronously at startup; pagination bounds page allocation but does not eliminate history-dependent startup cost.

## Round 205: Persist Goal Resume Counter Resets

- Goal resume now atomically updates active status and records goal.resumed with noProgressCount zero. In-memory reset happens after commit; recovery replays this event alongside tick/evidence records.
- Real SQLite tests verify a controller restart after resume allows three fresh unchanged ticks before blocking, and injected reset-event failure rolls status back to paused. In-memory unit fixtures were updated for the transaction call without weakening production behavior.
- Thirty-three Goal recovery/lifecycle/runtime and replay-budget tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- This persists future resume resets; historical resumes without reset records cannot be reconstructed retroactively.

## Round 206: Commit Goal Evidence and Reset Events Atomically

- Evidence updates and goal.evidence reset events now commit in one immediate transaction. The in-memory no-progress counter resets only after durable commit succeeds.
- Real SQLite fault test fails evidence event insertion after field update, verifies full Goal rollback and no reset event, then confirms the next unchanged tick still reaches the existing no-progress blocker.
- Thirty-two Goal recovery/lifecycle/runtime/Host note tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.

## Round 207: Commit Goal Ticks Atomically

- Goal tick field/status updates and durable goal.tick events now share one immediate transaction. In-memory no-progress counts update only after successful commit, so failed event insertion cannot consume a continuation or silently alter protection state.
- Real SQLite injection verifies failed ticks preserve Goal fields and event history; retry consumes exactly one step, and reconstructed controller state reaches the no-progress blocker at the expected count.
- Thirty-three Goal recovery/lifecycle/runtime/Host note tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun. Budget thresholds are unchanged.

## Round 208: Commit Goal Run Attachments With Their Events

- Goal run attachment rows and goal.run.attached events now commit in one immediate transaction, preventing event-write failure from leaving an unexplained occupied concurrency slot.
- SQLite fault regression verifies no row/event survives failure, the same run can attach on retry, and the next run is still rejected by the configured concurrency budget after successful attachment.
- Thirty-four Goal recovery/lifecycle/runtime/Host note tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- The transaction covers local association/event persistence, not external model execution startup.

## Round 209: Commit Goal Progress Reports as One Unit

- recordRunProgress now wraps run metrics/status, progress events and resulting Goal transitions/ticks in one immediate transaction. On failure it restores the prior in-memory no-progress count as well as allowing SQLite to roll back durable changes.
- Failure injection at goal.run.progress and goal.tick verifies run/Goal/event rollback, successful retry with one continuation, and duplicate terminal report handling after controller reconstruction without a second tick.
- Thirty-six Goal recovery/runtime/lifecycle/Host note tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Atomicity covers local reporting state, not reversal of work already performed by the model or external tools.

## Round 210: Recover Failed Goal Runs Atomically

- Failed/cancelled attached-run recovery now commits its terminal association state together with the Goal pause/blocker update. A failed pause write cannot cause later recovery to skip an already-marked-terminal association.
- SQLite fault fixture injects the Goal update failure, verifies attached state remains active, retries to failed/paused with preserved metrics, and confirms another recovery pass makes no duplicate changes.
- Forty-one Goal recovery/lifecycle/runtime/long-horizon tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Runtime run terminal state is not undone; the transaction keeps local Goal recovery associations consistent with it.

## Round 211: Keep Reported Goal Usage Monotonic

- recordRunProgress retains the maximum recorded tokens and duration for each run when later reports supply smaller cumulative values. Omitted metrics still preserve prior values and terminal statuses remain closed.
- Regressions cover independently out-of-order token/time reports and a paused terminal run whose exhausted token budget must not be restored by a stale low report.
- Thirty-nine Goal runtime/recovery/lifecycle/Host note tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- This treats these fields as cumulative usage, not a manual correction API; intentional billing corrections would need a separate audited mechanism.

## Round 212: Reject Invalid Goal Usage Reports

- recordRunProgress validates optional token/duration values before starting a transaction, rejecting non-number/non-finite/negative/out-of-safe-range values. Finite non-negative fractions retain the existing floor normalization.
- Real SQLite regression exercises invalid values in both fields and verifies run, Goal and event history are unchanged after each rejection, then confirms valid fractional reports normalize correctly.
- Forty Goal recovery/runtime/lifecycle/Host note tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Existing corrupted database metrics are not repaired by input validation; legacy data diagnosis/migration remains separate.

## Round 213: Preserve Cumulative Goal Run Evidence

- Progress reporting now merges supplied evidence with the run's existing evidence instead of replacing it. Partial/empty later reports cannot erase earlier evidence; duplicate strings are retained only once in insertion order.
- Real Store/controller reconstruction regression covers incremental evidence, terminal completion, empty manual notes and repeated subsets, checking both run and Goal evidence and a single continuation tick.
- Forty-one Goal recovery/runtime/lifecycle/Host note tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Explicit evidence retraction/correction would require a separate interface; an empty progress-report array no longer implies deletion.

## Round 214: Do Not Reset Progress Guards With Unchanged Evidence

- Goal evidence submission returns the existing Goal without writes or counter reset when the exact evidence string is already present and progress already equals it.
- Real SQLite regression confirms duplicate submission leaves fields/event history unchanged and the next recovered unchanged tick blocks at three. New evidence still records a reset and permits continued progress.
- Forty-two Goal recovery/runtime/lifecycle/Host note tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Deduplication is exact-string based; semantic novelty or evidentiary validity is not inferred by this guard.

## Round 215: Require Nonblank Goal Completion Evidence

- Direct evidence submissions trim surrounding whitespace and reject blank text before persistence. Completion merges/normalizes existing and supplied evidence, ignores blank entries, and refuses completion when no nonblank evidence remains.
- SQLite regression verifies empty/space/newline submissions do not mutate state/events, legacy blank entries cannot satisfy completion, and valid text completes with deduplicated normalized evidence.
- Forty-three Goal recovery/runtime/lifecycle/Host note tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Nonblank text is a syntactic minimum, not proof that the cited evidence is true or acceptance criteria are fulfilled.

## Round 216: Normalize Evidence Across Goal Progress Paths

- Direct evidence, completion, ticks and run reports share trim/blank-filter/deduplication logic. Tick progress compares normalized old/new evidence counts, so whitespace-only additions cannot reset the guard.
- Real SQLite regression verifies blank and whitespace-variant tick evidence still reaches the no-progress blocker, while run reports store consistent normalized evidence in both run and Goal records.
- Forty-four Goal recovery/runtime/lifecycle/Host note tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- This standardizes evidence strings, not semantic proof validity; changes to progress descriptions retain their existing treatment.

## Round 217: Validate Recovered No-Progress Counts

- Goal recovery accepts noProgressCount only as a non-negative safe integer instead of clamping negatives to zero or flooring fractional historical values. Invalid records leave the last valid count intact.
- Real SQLite fixtures append negative, fractional and unsafe reset counters after a valid count of two, then verify reconstructed state blocks on the next tick with an exact count of three.
- Forty-six Goal recovery/runtime/lifecycle tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Invalid historical records are ignored for recovery, not deleted or retroactively repaired.

## Round 218: Refresh Full Integration and Compiled Runtime Evidence

- Complete Windows Electron-ABI product suite passed: 193 files, 966 tests passed, 3 skipped (969 total), exit 0, 167.26s. No new test timeout adjustments were needed.
- Global lint (351 files) and both TypeScript projects passed. After tests settled, build:electron regenerated runtime/preload/Vault artifacts, then verify:built-host passed with Electron 38.3.0 / ABI 139, authenticated IPC, Vault available and project/session restart recovery.
- Remaining skips are two OAuth loader/browser-flow tests excluded under Electron and one POSIX process-group test excluded on Windows. They remain unverified in this run.
- Renderer/browser staging was not rebuilt this round; their latest full build evidence is round 194. No installer/signing/clean-machine validation or OS sandbox was delivered, and reviewed real rg/fd resources remain absent.

## Round 219: Reject Negative and Overflowing Retry Hints

- retryAfterMs now preserves an optional numeric sign instead of swallowing minus signs as separators, so negative seconds/milliseconds are rejected. Millisecond conversion is checked for overflow as well as the original parsed number.
- Regression covers negative integer/fractional hints, seconds-to-ms overflow, oversized numeric literals, and valid signed fractional/zero values.
- Twenty-five retry-policy/Host reliability tests passed; typecheck and final global lint (351 files) passed. Full suite/rebuild not rerun.
- Invalid hints fall back to ordinary retry backoff; retry attempt and side-effect eligibility policies are unchanged.

## Round 220: Keep Retry Backoff Finite for Invalid Hints

- backoffDelayMs ignores negative/non-finite direct hints and uses ordinary jittered backoff instead. Zero-base policies avoid the 0-times-infinity exponent edge case for very large attempt indices.
- Regression covers NaN/infinite/negative hints, legitimate zero hints, capped huge attempts and zero-base huge attempts.
- Twenty-six retry-policy/Host reliability tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- These guarantees assume valid policy and random-source inputs; retry eligibility and attempt limits are unchanged.

## Round 221: Reject Unsupported Retry Sleep Delays

- sleep rejects negative/non-finite or above-2147483647ms delays before scheduling, avoiding Node's overflow-to-near-immediate timer behavior. Zero remains supported; ordinary fractional delays retain Node semantics.
- Controlled timers verify invalid delays schedule nothing, maximum supported delay cancels without leftovers, and zero delay completes.
- Twenty-seven retry-policy/Host reliability tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun. Default retry policy is unchanged.

## Round 222: Preserve Cumulative Usage During Failure Recovery

- Failed/cancelled Goal run recovery now takes the maximum of previously recorded and runtime token/duration totals, matching ordinary progress-report monotonicity rather than lowering usage on stale terminal summaries.
- Real SQLite cases cover failed and cancelled recovery with smaller runtime totals, verifying higher stored usage/evidence remain and Goal status pauses as before. Existing tests still cover updating from larger runtime totals.
- Forty-eight Goal recovery/runtime/lifecycle tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- This aligns normal cumulative values; it does not migrate legacy malformed metrics or provide manual accounting corrections.

## Round 223: Exercise Electron-Skipped OAuth Loader Cases Under Node

- Inspected the two skipped OAuth cases and ran them under ordinary Node without rebuilding native modules: packaged-resource loader precedence and bundled browser OAuth initialization followed by immediate cancellation both passed.
- Added npm run verify:oauth-loader as the focused complementary command. It reports 2 passed and 7 excluded by the name filter; those seven are not new skipped coverage gaps.
- Follow-up Electron-ABI OAuth/Store event tests passed 10 cases with the same 2 environment skips; native SQLite remained usable. Global lint (351 files) passed. No runtime source, credentials, GUI login or native ABI configuration changed.
- This proves loader selection and cancelled auth setup, not completed login/token exchange, clean-machine packaging or ASAR execution. The POSIX process-group skip still lacks coverage on this Windows runner. Full suite/rebuild not rerun.

## Round 224: Reject Late Credentials After Login Cancellation

- OAuth bridge rechecks its login AbortSignal after the loader resolves and before saving credentials, preventing loaders that ignore cancellation from reviving a cancelled login.
- Synthetic loader fixture emits an auth URL, cancellation occurs, then it returns credentials anyway. Regression verifies failure, no login_succeeded event and no persisted credential.
- Fourteen OAuth bridge/provider tests passed with two existing Electron environment skips; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Cancellation arriving after SecretStore persistence has already begun remains a separate write-ordering concern; no real account login occurred.

## Round 225: Preserve Authorization on Refresh Cancellation

- Refresh checks AbortSignal before loader work and again before credential persistence. Cancelled refresh errors return failure with current authorization status instead of setting invalidatedReason or emitting unauthorized.
- Synthetic loader waits for cancellation then deliberately returns new credentials. Regression verifies original secret content and authorized state remain, with no refreshed/unauthorized events.
- Fifteen OAuth bridge/provider tests passed with two existing Electron skips; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Cancellation during an already-started SecretStore write remains outside this pre-write guard; no real OAuth credential exchange occurred.

## Round 226: Isolate OAuth Event Observer Failures

- OAuth emit now catches synchronous observer throws and consumes asynchronous observer rejections without awaiting them. A failing login_started callback can no longer escape before cleanup and leave activeLogin occupied.
- Synthetic login fixtures exercise both observer failure modes, two consecutive successful logins with released slots, and logout credential removal, with no unhandled rejection.
- Seventeen OAuth bridge/provider tests passed with two existing Electron skips; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Observer UI failures are isolated rather than repaired or automatically reported through the same failing callback; no real user authentication occurred.

## Round 227: Cancel Pending Login When Logging Out

- OAuth logout aborts the active login before reading/removing stored credentials. The existing pre-save abort guard then rejects late loader results instead of restoring credentials after logout.
- Synthetic loader waits for cancellation and still returns a credential; regression verifies logout succeeds, login fails, the active slot clears, no login_succeeded event is emitted and no credential remains.
- Eighteen OAuth bridge/provider tests passed with two existing Electron skips; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Already-started credential persistence versus logout deletion remains a separate ordering concern; no real account login was performed.

## Round 228: Order Logout After In-Flight Login Persistence

- OAuth login tracks its credential save promise and rechecks cancellation after it settles before reporting success. Logout aborts active login and awaits any already-started login persistence (including failure) before deleting credentials.
- Delayed SecretStore.set fixture verifies logout does not delete early, then confirms cancelled login, successful logout, no success event and no stored credential after the write is released.
- Twenty-three OAuth/provider/secret-commit tests passed with two existing Electron skips; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- This orders active-login writes in one bridge instance; refresh/sync writes, cross-instance coordination and storage operations that never settle are separate concerns.

## Round 229: Prevent Refresh Writes From Undoing Logout

- Logout advances an authorization generation and waits for login/refresh credential writes already in flight before deleting. Refresh checks its captured generation before and after persistence and suppresses success/authorization invalidation from superseded work.
- Delayed refresh-save regression verifies deletion does not occur early, the stale refresh reports failure without refreshed success, and logout leaves no credential after the write completes.
- Twenty-four OAuth/provider/secret-commit tests passed with two existing Electron skips; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Generation/write tracking is per bridge instance. Engine syncCredential writes and independent instances/processes are not yet coordinated by this change.

## Round 230: Coordinate Engine Credential Sync With Logout

- syncCredential checks authorization generation around its credential read/write and ignores new synchronization while logout is active. In-flight sync save promises are tracked and included in logout's write barrier before deletion.
- Regression blocks a sync save, begins logout, verifies another sync does not write, releases the save and confirms logout leaves no credential or stale refreshed event.
- Twenty-five OAuth/provider/secret-commit tests passed with two existing Electron skips; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Coordination is per bridge; independent instances/processes and fresh login operations started concurrently with logout still require broader lifecycle policy.

## Round 231: Refuse New Authentication Work During Logout

- login and refresh now return an explicit logout-in-progress failure while the same bridge is exiting, preventing a new credential operation from racing an already-pending deletion.
- Blocked-delete fixture verifies both operations refuse without invoking the synthetic loader; after logout completes, a fresh login succeeds and persists its new credential.
- Twenty-six OAuth/provider/secret-commit tests passed with two existing Electron skips; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- The exclusion is instance-local; independent bridges/processes sharing credential storage remain a separate coordination problem.

## Round 232: Exclude Concurrent Login and Refresh

- Login refuses while a refresh is in flight, and refresh refuses while login is active. Concurrent refresh callers still share the existing refresh promise as before.
- Two-way delayed-persistence fixtures verify the other operation fails without a loader call, the original operation completes, and retry succeeds afterward. Existing shared-refresh regression remains passing.
- Twenty-eight OAuth/provider/secret-commit tests passed with two existing Electron skips; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Exclusion is local to one bridge instance, not a cross-process credential lock.

## Round 233: Validate OAuth Loader Credentials Before Saving

- Login and refresh now apply the existing runtime OAuth credential guard before persistence, rather than relying on the loader's TypeScript return contract. Invalid results return operation failure without replacing existing secrets.
- Synthetic fixtures cover null, missing fields, empty access and wrong expiration type for both operations, asserting no SecretStore.set calls, retained prior credentials and no success notifications.
- Thirty-two OAuth/provider/secret-commit tests passed with two existing Electron skips; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Structural validation does not prove the provider accepts a token or that a real login/token exchange succeeds.

## Round 234: Require Fresh Login and Refresh Outputs

- Login/refresh output validation now also rejects credentials already expired at the pre-save check, avoiding successful operation reports for immediately expired authorization. Reading stored expired credentials for renewal remains unchanged.
- Extended synthetic result fixtures verify expired outputs trigger no secret writes or success events and preserve prior credentials; existing expired-input refresh tests still pass.
- Thirty-three OAuth/provider/secret-commit tests passed with two existing Electron skips; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Freshness uses local time and does not prove remote token acceptance or account authorization validity.

## Round 235: Refresh OAuth Integration and Compiled Runtime Evidence

- Complete Windows Electron-ABI suite passed: 193 files, 987 tests passed, 3 skipped (990 total), exit 0, 167.18s. No timeout adjustments or native-module rebuilds were made.
- Node OAuth supplement passed the 2 loader/setup cases skipped under Electron; 23 other tests were excluded by its name filter, not new failures. The remaining POSIX process-group case cannot be exercised on this Windows runner.
- Global lint (351 files) and both TypeScript projects passed. After suite completion, build:electron regenerated runtime/preload/Vault and verify:built-host passed with authenticated IPC, Vault available and project/session restart persistence (Electron 38.3.0 / ABI 139).
- No fresh renderer/browser staging, installer, signing, real OAuth exchange or clean-machine packaging validation occurred. Reviewed real rg/fd binaries and OS isolation remain outstanding.

## Round 236: Reject Empty or Malformed OAuth State Values

- verifyCodexOAuthState now requires nonempty equal-length base64url values before byte comparison, preventing empty/empty acceptance and malformed Unicode replacement-byte equivalence.
- Tests cover generated valid state, equal-length mismatch, blanks, invalid padding characters and distinct unpaired surrogates that UTF-8 encodes identically.
- Thirty OAuth bridge/provider tests passed with two existing Electron skips; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Source search found no product call site for this exported helper; this is contract hardening, not proof of a fixed exploitable upstream Engine callback flaw.

## Round 237: Preserve Valid Credential Metadata During Engine Sync

- syncCredential rejects already-expired outputs and compares expiration/accountId as well as access/refresh strings before deciding an update is a no-op. Valid same-token metadata changes are no longer discarded.
- Regression verifies expired sync results make no writes, renewed metadata persists once, and an identical repeated sync emits no additional refreshed event.
- Thirty-three OAuth/provider/Engine credential-scrub tests passed with two existing Electron skips; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Metadata remains trusted loader/Engine input, not independent proof of remote account identity or token acceptance.

## Round 238: Serialize Engine Credential Sync Decisions

- Engine sync reports now run through one instance-local promise chain, checking the latest committed refresh token when executed rather than concurrently reading the same old credential. Each queued item retains its submission authorization generation; logout-time submissions remain immediate no-ops.
- Blocked-write regression queues a second stale rotation, verifies only the first writes, then confirms a later report referencing the new refresh token can update successfully.
- Thirty-six OAuth/provider/secret-commit tests passed with two existing Electron skips; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- This is per-bridge ordering, not cross-process locking or a bounded sync queue.

## Round 239: Bound Credential Sync Backlog

- OAuth bridge limits active plus queued Engine credential sync work to 32 operations. Excess submissions reject explicitly before joining the chain; settlement releases capacity through finally.
- Blocked first-write fixture fills the queue, verifies overflow rejection without another write, drains it, and confirms a fresh valid sync succeeds afterward.
- Thirty-seven OAuth/provider/secret-commit tests passed with two existing Electron skips; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- A stuck storage operation still occupies capacity until it settles; this bounds backlog rather than enforcing storage deadlines or cross-process coordination.

## Round 240: Verify Credential Sync Queue Recovery After Failure

- Added fault coverage for a rejected first credential save followed by another queued report against the unchanged prior refresh token. The first caller receives its error while the next report commits successfully.
- Regression verifies only successful writes emit refreshed, pending sync count returns to zero, and a further rotation remains usable.
- Thirty-eight OAuth/provider/secret-commit tests passed with two existing Electron skips; global lint (351 files) and both typecheck projects passed. No production code changed; full suite/rebuild not rerun.
- This verifies settled failure recovery, not behavior of permanently stalled storage or cross-instance queues.

## Round 241: Recheck Refresh Cancellation After Module Loading

- performRefresh now awaits the OAuth auth module separately and rechecks AbortSignal plus authorization generation before invoking the provider refresh function.
- Deferred-loader fixtures cancel or log out during loading, then release the module and verify zero refresh calls; cancellation preserves the original credential and logout leaves storage empty.
- Forty OAuth/provider/secret-commit tests passed with two existing Electron skips; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Module loading itself is not forcibly interrupted; these checks prevent subsequent provider work after it completes.

## Round 242: Safely Consume Invalid Pending-Update Markers

- takePendingInstall consumes a successfully read marker before parsing and validates a non-null object shape before destructuring. Invalid JSON/non-object payloads no longer throw during exit or remain pending for every later exit.
- Fixtures cover malformed JSON, null, arrays and scalars, checking undefined result, removed marker, unchanged installer bytes and safe repeat calls. Existing valid hash checks remain passing.
- Fifteen pending-update/security/manager/Host tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Failure to remove the marker still emits a warning; cross-process claiming and filesystem permission failures are not resolved here.

## Round 243: Refuse Installer Return When Marker Removal Fails

- takePendingInstall now returns undefined after warning if it cannot remove the pending marker, rather than authorizing an installer that could be returned again on every exit.
- Removal-failure injection verifies marker/artifact preservation and no installer return, followed by one successful consume after the failure is cleared and no result on a further call.
- Sixteen pending-update/security/manager/Host tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- This fixes failure ordering for one consumer, not atomic cross-process marker claiming.

## Round 244: Require Successful Pending-Marker Unlink

- Marker consumption uses strict unlink rather than force-removal. A marker already removed after reading returns undefined, so a losing reader cannot treat missing deletion as a successful claim; ENOENT is a quiet no-op.
- Read-boundary injection removes the marker as another consumer would and verifies no installer return or warning, with installer bytes unchanged. Existing removal-failure/retry tests now exercise unlink directly.
- Seventeen pending-update/security/manager/Host tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Replacing the path with a different new marker between read and unlink is still a race; this is not a complete cross-process transaction protocol.

## Round 245: Hash Pending Installers With a Fixed Buffer

- takePendingInstall checks regular-file status and hashes through a 64 KiB reusable synchronous buffer instead of reading the entire installer into memory. Opened handles are checked again and closed in finally.
- Multi-chunk fixture forbids whole-artifact readFileSync and still verifies the expected hash; read-error injection confirms no installer return and closed descriptor. Existing marker and integrity cases remain passing.
- Nineteen pending-update/security/manager/Host tests passed; global lint (351 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Hashing remains synchronous during before-quit and can take time for large artifacts; this is a memory improvement, not an exit-latency or file-immutability guarantee.

## Round 246: Validate Every Update Redirect Hop

- readUrl uses manual redirects, revalidates HTTPS/loopback-HTTP policy for each destination, resolves relative Location values, and rejects more than five redirects or missing Location headers. Redirect response bodies are cancelled before continuing.
- Mock-fetch fixtures verify HTTPS-to-remote-HTTP is rejected before a second request, valid relative redirects preserve content, and loops terminate. Existing real local update fixtures remain passing.
- Nine redirect/security/manager/Host tests passed; global lint (352 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- This is transport-scheme enforcement, not an HTTPS host allowlist, DNS rebinding defense or replacement for signature/hash verification.

## Round 247: Bound Update Response Bodies

- readUrl validates a byte budget, defaults artifacts to 512 MiB, and manifest reads use 1 MiB. Declared oversize is rejected before body consumption; streamed chunks are counted so omitted/understated Content-Length cannot bypass the cap.
- Oversized/read-failed streams are cancelled and reader locks released. Tests cover lying headers, declared oversize, exact-size acceptance and invalid budget rejection before fetch.
- Twelve redirect/security/manager/Host tests passed; global lint (352 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Accepted content is still buffered and concatenated for downstream hashing, so peak process memory can exceed the payload cap; streaming installer-to-disk and download deadlines remain separate work.

## Round 248: Bound Update Transfer Duration

- readUrl uses one validated timeout (default 120 seconds) and AbortController across the entire redirect chain and body read, with timer cleanup in finally. Redirects cannot restart the deadline.
- Controlled-clock mock fetch tests stall after a redirect at headers or body, verify shared signal identity, timeout rejection and zero residual timers. Existing real local update workflows remain passing.
- Fourteen redirect/security/manager/Host tests passed; global lint (352 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- The timeout covers each manifest/artifact read, not installation execution or server-side cancellation acknowledgment.

## Round 249: Publish Update State From Completed Temporary Files

- UpdateManager state writes now use exclusive owner-mode temporary handles, close the completed JSON, then rename it over the state file. Owned temporary files are removed on success/failure rather than directly truncating durable state.
- Rename-failure regression verifies the previous state remains readable, no temporary files remain, and a subsequent publication succeeds with the new state.
- Twenty update-manager/security/Host/pending-install tests passed; global lint (352 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- This is complete-file replacement, not cross-process update ordering or power-loss durability via fsync.

## Round 250: Validate Persisted Update State Shape

- UpdateManager.state now validates supported phase/currentVersion/timestamp, optional string metadata, migration status and rollback boolean rather than accepting any object with a string phase.
- Malformed/non-object/wrong-type states fall back to initial idle without changing the source file. Regression verifies diagnostic file preservation and a valid rollback-required state round-trip.
- Twenty-one update-manager/security/Host/pending-install tests passed; global lint (352 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Schema validity does not establish path trust, successful migration or verified installer provenance.

## Round 251: Validate Manifest Shape and Safe Version Components

- Manifest parsing narrows unknown JSON to an object before field access, rejects unsafe numeric version segments, and requires optional notes/signature fields to be strings before use.
- Real local HTTP fixtures cover non-object values, unsafe/overflowing version parts and malformed optional fields, verifying a consistent invalid-manifest failure instead of availability. Existing signed-manifest acceptance/tamper checks remain passing.
- Twenty-three update-security/manager/Host/redirect tests passed; global lint (352 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Version support remains three numeric components; prerelease/full SemVer ordering is not introduced here.

## Round 252: Cancel Failed Update HTTP Response Bodies

- Non-success non-redirect HTTP responses now cancel their unconsumed body before returning the status error. Cancellation failures are contained so they do not hide the original HTTP code.
- Stream fixtures verify cancellation occurs on HTTP 503 and the same HTTP error is returned even when cancellation itself rejects.
- Twenty-five update-redirect/security/manager/Host tests passed; global lint (352 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Cancelling the local response stream is not a guarantee that remote processing has stopped.

## Round 253: Share Concurrent Update Downloads

- UpdateManager now shares one in-flight download promise per instance, avoiding duplicate artifact fetches and same-instance temporary path races. The operation slot clears on settlement, including precondition failure.
- Real local HTTP fixture verifies two concurrent callers produce one artifact request and identical ready states, then a later download performs a fresh request; a prior no-manifest failure does not wedge the slot.
- Twenty-five update-manager/security/Host/redirect tests passed; global lint (352 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- This does not serialize check/clear/backup against downloads or coordinate separate manager instances/processes.

## Round 254: Clean Up Unique Installer Staging Files

- Downloaded installers now use UUID-named exclusive 0600 temporary handles, close before publication, and remove owned temporary files on success/failure. Fixed per-process temporary-name collisions are avoided.
- Real HTTP download fixture injects artifact rename failure while permitting state writes, verifies failed status with prior artifact bytes unchanged and no temporary residue, then retries successfully to ready.
- Twenty-eight update-manager/security/Host/pending-install tests passed; global lint (352 files) and both typecheck projects passed. Full suite/rebuild not rerun.
- Unique staging does not provide cross-instance final-state ordering, power-loss durability or atomic coordination with installation launch.

## Round 255: Refresh Complete Validation and Build Evidence

- Complete Windows Electron-ABI suite passed: 194 files, 1023 tests passed, 3 skipped (1026 total), exit 0, 170.32s. Node OAuth supplement independently passed its 2 selected loader/setup cases; the other 30 cases were excluded by that command's filter.
- Global lint (352 files) and both TypeScript projects passed. Full npm run build then regenerated renderer/Electron/preload/Vault and staged Chromium 1169, exit 0. Vite still warns about large main/editor chunks; warnings were not suppressed.
- verify:built-host passed on Electron 38.3.0 / ABI 139 with authenticated IPC, Vault available and project/session persistence across restart. No native modules were rebuilt and no user GUI was launched.
- Release prerequisite check found TSUNAMI_SEARCH_TOOLS_SOURCE and TSUNAMI_UPDATE_PUBLIC_KEY_FILE both unset. No installer/signing, real OAuth token exchange, clean-machine deployment, OS isolation or task-quality evaluation is claimed.

## Round 256: Prepare the Release Handoff at the Continuation Cap

- Added [release handoff](<docs/RELEASE_HANDOFF.md>) with reproducible commands, latest measured evidence, required reviewed search/public-key inputs, clean-machine acceptance steps and explicit remaining engineering/security work.
- Verified all seven referenced local files exist. This round changed documentation only; it does not claim new runtime tests or supersede round 255 counts.
- Automatic continuation reached 256/256. The objective remains incomplete: no signed installer, reviewed real rg/fd deployment, clean-machine acceptance, OS isolation or agreed task-quality evaluation has been delivered. The goal is not marked complete or generically blocked, because further useful work remains.

## Next Work
1. Verify packaging of rg/fd and PowerShell discovery on a clean offline machine. Successful tool schema registration does not prove binary packaging.
2. Consolidate compatibility tools only after tests prove no required paths depend on them.
3. Add durable executable plans and verification evidence; improve checkpoints/review and PR/CI integration.
4. Refactor UI incrementally with existing flow tests; repair navigation and first-run experience without rewriting unrelated user changes.
5. Add repository indexing, stronger collaboration coordination, effect receipts/recovery, diagnostic redaction, signed release verification and task evaluations.
6. Enterprise/cloud capabilities require a separate deployment and policy design; do not equate adding UI fields with implementing them.

## Release Status

Latest full renderer/browser/Electron/preload/Vault build passed in round 255; isolated compiled Host restart smoke passed (Electron 38.3.0, ABI 139, authenticated IPC, Vault available, project/session persistence). Latest complete Windows Electron-ABI product regression passed in round 255: 194 files passed; 1023 tests passed, 3 skipped (1026 total), exit 0. Global lint (352 files) and both TypeScript checks passed. The two Electron-skipped OAuth loader/setup cases passed separately under Node in round 255; the POSIX process-group case remains unverified on this runner. Vite large-chunk warnings remain. Reviewed search-tool source and update public-key environment settings are unset. No installer was built and no running GUI update is claimed. Real rg/fd runtime resources, clean-machine packaging, signed release, OS sandbox, full task evaluation and upstream Engine validation remain outstanding; passing tests does not establish commercial readiness.
