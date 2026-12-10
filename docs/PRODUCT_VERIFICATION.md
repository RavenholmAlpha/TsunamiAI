# Product Verification

## Fast Checks

```powershell
npm run lint
npm run typecheck
npm run verify:product
```

`verify:product` runs the root Vitest suite with the installed Electron executable in Node mode, two workers by default, and inherited output/exit status. It does not rebuild native modules. This suits a checkout whose better-sqlite3 and node-pty modules were built for Electron.

A single test or selection can be passed through:

```powershell
npm run verify:product -- tests/subagent-merge.test.ts
npm run verify:product -- tests/markdown-copy.test.ts -t clipboard
```

Headless Electron has no OS safeStorage service. The runner sets `TSUNAMI_ALLOW_INSECURE_SECRETS=1` only for its fixture child process, to store synthetic temporary test credentials. It does not establish production credential security. Never use that environment override to launch the real application or to store real credentials.

If native ABI errors occur, identify which runtime the modules were built for. Do not blindly run rebuild commands against an active desktop application's dependencies. The existing `verify:node` and `verify:electron` scripts rebuild modules and have different side effects; they are not aliases for `verify:product`.

## Build and Compiled Host

```powershell
npm run build
node node_modules/tsx/dist/cli.mjs tests/compiled-host-smoke.ts
```

The renderer build has an explicit 6GB Node heap budget because the language-worker/editor graph exceeded the default heap on the development machine. A successful build does not prove low-memory-machine suitability or acceptable startup latency.

The compiled Host smoke launches a real Electron Host with a fresh temporary data directory, verifies IPC, embedded Vault, and OS-backed encryption of a synthetic credential, then terminates only that test process tree and removes its temporary data. It currently targets Windows and does not launch the installed application or a full desktop UI.

## Installer Acceptance Is Separate

- Stage reviewed Windows x64 rg/fd binaries using the offline search-tool instructions; synthetic PE fixtures are not release assets.
- Build/sign the installer and validate integrity/signature policy.
- Test offline search on a clean machine without rg/fd in PATH.
- Exercise real desktop launch, editor/terminal/browser, approval denial, crash/restart, update recovery and data retention.
- Verify sandbox behavior separately. Approval prompts and environment filtering are not an OS sandbox.

Root product tests are not the entire upstream Engine suite, a real-model task-success evaluation, or production GitHub/MCP account acceptance. Skipped tests must be reported rather than counted as passing.
