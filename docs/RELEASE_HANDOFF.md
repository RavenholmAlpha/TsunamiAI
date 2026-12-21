# TSUNAMI Release Handoff

## Status

The objective "complete improvement" is NOT complete. The automatic continuation budget reached round 256/256. This is a verified development checkpoint, not a release approval or a commercial-readiness declaration.

No installer, signed release or update to the user's running GUI was produced. Do not replace missing reviewed binaries or release keys with synthetic fixtures. Do not treat the passing test count as evidence of OS isolation, task quality, or clean-machine installation.

Detailed history and corrections to earlier overstatements: [progress log](<docs/COMMERCIAL_READINESS_PROGRESS.md>).

## Current Evidence

| Gate | Latest evidence | Scope |
| --- | --- | --- |
| Full product suite | Round 255: 194 files passed; 1023 tests passed, 3 skipped, 1026 total; exit 0 | Windows, installed Electron ABI, local fixtures |
| OAuth loader supplement | Round 255: 2 selected tests passed under Node | Loader precedence and cancelled authorization setup, not real token exchange |
| TypeScript | Round 255: both projects passed | Static contracts |
| Lint | Round 255: 352 source/test files passed | Static checks |
| Full local build | Round 255: renderer, Electron/preload, Vault and Chromium staging passed | Build artifacts only, no installer |
| Compiled Host smoke | Round 255: Electron 38.3.0 / ABI 139, authenticated IPC, Vault available, project/session restart recovery | Isolated temporary data, not packaged ASAR or GUI acceptance |

The Electron suite skips two OAuth loader cases independently covered by the Node supplement, plus one POSIX process-group test not executable on this Windows runner. Do not rewrite the historical suite count as if the three cases ran in that process.

Vite retains large-chunk warnings: roughly 798 kB main JavaScript and 4.03 MB editor JavaScript after minification. Performance acceptance remains open.

## Reproduce Without Rebuilding Native Modules

Run from the workspace root, sequentially when generated artifacts could overlap:

```powershell
npm run typecheck
npm run lint
npm run verify:product
npm run verify:oauth-loader
npm run build
npm run verify:built-host
```

Commands are defined in [package.json](<package.json>). The [product runner](<scripts/verify-product.mjs>) uses Electron's Node ABI. The [compiled Host runner](<scripts/verify-built-host.mjs>) uses temporary data and explicitly reports that it is not an installer test. Both headless credential fallbacks are fixture-process settings, not permission to enable fallback secrets in production.

Do not run rebuild:node or rebuild:electron casually in the current workspace. The package pipeline intentionally rebuilds Electron native modules; plan and verify that ABI change when preparing an actual package.

## Inputs Needed for Packaging

At round 255, both of these environment settings were unset:

1. `TSUNAMI_SEARCH_TOOLS_SOURCE`: a reviewed Windows x64 rg/fd bundle. The [staging script](<scripts/stage-search-tools.mjs>) requires a platform/architecture manifest with SHA-256 entries for the executables and license text. Record upstream versions, sources, licenses, and actual executable behavior. The tests use explicitly non-executable fixtures and are not evidence that real rg/fd runs.
2. `TSUNAMI_UPDATE_PUBLIC_KEY_FILE`: the reviewed Ed25519 update-verification PUBLIC key. The [key staging script](<scripts/stage-update-key.mjs>) rejects private/RSA material. Keep the signing private key outside this workspace/chat. Establish a release-signing procedure separately; update-manifest signing is distinct from Windows installer code signing.

After inputs are reviewed, run build:search-tools and build:update-key, then inspect staged resources before invoking the package pipeline. Existing checks are not a substitute for provenance review. This handoff does not provide or generate release credentials.

## Release Acceptance Work

1. Build the actual Windows package in a controlled environment. Verify bundled resources resolve inside ASAR/extraResources, native modules load, and required search/browser binaries are present. The [package check](<tests/packaged-check.ts>), which runs before an installer is built, is only one check, not full installation acceptance.
2. On a clean standard-user Windows machine or VM, test installation, launch, project creation, real rg/fd search, terminal discovery, browser operations, restart recovery, upgrade and explicit uninstall-data policy. Record exact artifact hashes, OS version and failures.
3. Exercise signed update acceptance and tamper rejection with a real release artifact. Test failed download, partial persistence, rollback, and crash boundaries. Review marker claim and artifact replacement races before claiming exactly-once installation.
4. Run POSIX process-group tests on an appropriate runner. Do not infer Unix permission or process-tree correctness from Windows results.
5. Define a threat model and implement/review OS-level isolation and Windows endpoint/file ACLs. Environment scrubbing, Node flags, realpath checks, process groups and timers are not an OS sandbox.
6. Evaluate end-to-end agent task quality on representative repositories and real provider/Engine versions, including cancellation, permission denial, long runs, recovery and duplicate side effects. Agree acceptance thresholds before declaring readiness.
7. Perform GUI acceptance on the actual built app and measure startup/editor costs. A successful renderer build and browser fixtures do not prove the running application was updated or that all packaged assets render correctly.

## Known Technical Follow-Up

- Several path validations still have check-to-use windows. Root/parent replacement and cross-process coordination are not uniformly protected.
- OAuth write ordering is primarily per bridge instance. Independent instances/processes and permanently stalled storage still need explicit lifecycle/locking policy.
- Update check/clear/backup versus download ordering is not a complete transaction; marker path replacement and installer immutability between verification and launch remain concerns.
- Update payloads are bounded but buffered before hashing; peak memory can exceed payload size. Installer hashing during before-quit is synchronous.
- Snapshot event replay is bounded, but other snapshot collections can still exceed the transport cap. Plan paginated state loading rather than silently increasing transport limits.
- HostClient has bounded pending work and initialization deadlines; ordinary unanswered method requests may occupy slots until disconnect. Avoid automatic retry of mutations whose outcome is unknown.
- Cursor persistence is best effort and primarily instance-local. Multiple clients sharing one cursor and historical replay after persistence failure are not exactly-once guarantees.
- Goal recovery scans historical events in bounded pages but still has history-dependent startup cost. Persisted counters/derived state could reduce that cost with migration and recovery tests.

These are follow-up areas, not an exhaustive security audit or a claim that every remaining defect is listed.

## Next Session

Start with the current source and this evidence, preserve unrelated workspace edits, and choose a concrete acceptance target. The most direct release path needs the reviewed search bundle, public update key, signing process and clean-machine environment. Code hardening and evaluations can continue independently; missing packaging inputs do not make the entire objective complete or universally blocked.

A new human instruction is required to extend/rearm automatic continuation beyond its configured cap. The goal should remain incomplete until the agreed product and release acceptance criteria are actually met.
