# TSUNAMI Harness Completion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Complete the missing harness capabilities identified in the repository audit while keeping the existing Pi/Vault runtime and Windows-first product behavior working.

**Architecture:** Preserve the Runtime Host as the only owner of persistence, credentials, processes, and external tools. Add durable, typed service boundaries for MCP, Goal, scheduling, plugin capabilities, approvals, and diagnostics; expose those boundaries through the existing Host IPC and renderer. Keep every new behavior covered by deterministic fixtures before claiming completion.

**Tech Stack:** TypeScript, Electron, React, Vitest, better-sqlite3, Pi RPC, official MCP TypeScript SDK, Playwright, NSIS.

**Spec:** `BUILD_SPEC.md`, `REQUIREMENTS.md`, and the current audit findings in the preceding task.

## Global Constraints

- Renderer never reads SQLite, credentials, or executes commands directly.
- All external processes and model-directed tools remain owned by Runtime Host.
- Approval records must include tool, args, cwd/target, risk, source agent, mode, decision, and timestamps.
- No feature may claim external OAuth, signing, publishing, or remote service verification without credentials and evidence.
- Preserve existing Pi/Vault reference repositories; change only the TSUNAMI product layer.
- Tests must distinguish Node ABI 137 from Electron ABI 139 and must not require a live provider key.
- Existing dirty working-tree changes are part of the current product state and must not be discarded.

## Review Focus

- A Host restart while an approval is pending must leave a recoverable approval and must not silently resume a side effect.
- MCP add/remove/toggle must use one request schema from UI through Host to persisted configuration.
- MCP tools must be visible to the Agent tool registry, not only to an isolated manager fixture.
- Goal and scheduler runs must preserve model, permission, budget, and unique run-key information.
- Plugin timeout/cancellation must terminate or quarantine the underlying work instead of only racing the returned promise.

### Task 1: Reproducible test/build baseline

**Files:**
- Modify: `package.json`, `tests/slash-commands.test.ts`
- Create: `scripts/verify-node.mjs`, `scripts/verify-electron.mjs`
- Modify: `README.md`, `REQUIREMENTS.md`

**Interfaces:**
- `npm run verify:node` runs Node-ABI tests after `rebuild:node`.
- `npm run verify:electron` runs packaged/Electron checks after `rebuild:electron`.

- [ ] Write failing checks for the two verification modes and the formatter issue.
- [ ] Run the focused checks and confirm they fail for the current baseline.
- [ ] Add explicit scripts and fix only the formatting error.
- [ ] Run typecheck, lint, focused tests, and both verification scripts.

### Task 2: MCP lifecycle and Agent tool bridge

**Files:**
- Modify: `src/runtime/mcp.ts`, `src/runtime/host.ts`, `src/shared/contracts.ts`
- Create: `tests/mcp-host-lifecycle.test.ts`, `src/runtime/mcp-tool-bridge.ts`

**Interfaces:**
- `McpConfigCommand` supports `add`, `update`, `remove`, `toggle`, `connect`, and `disconnect`.
- `McpToolBridge.listTools()` returns Pi-compatible tool schemas and `callTool()` preserves cancellation and structured results.
- Persisted configs are redacted but reconnectable through credential references.

- [ ] Add failing tests for UI-shaped config commands, persisted restart reconnect, auth redaction, and tool bridge calls.
- [ ] Run the MCP tests and confirm the current `configureMcp` action/id mismatch fails.
- [ ] Implement the command dispatcher, config persistence, startup reconnect, and bridge.
- [ ] Run MCP fixtures plus the host lifecycle tests.

### Task 3: Goal runtime and durable approval continuation

**Files:**
- Modify: `src/runtime/goal-controller.ts`, `src/runtime/store.ts`, `src/runtime/host.ts`, `src/shared/contracts.ts`
- Create: `tests/goal-runtime.test.ts`, `src/runtime/approval-service.ts`

**Interfaces:**
- `ApprovalService.resume(id, allowed)` resolves a pending approval after Host restart only when the run is still resumable.
- `GoalController.attachRun`, `recordRunProgress`, and `recordRunEvidence` bind runs to durable goals and consume step/token/time budgets.

- [ ] Add failing tests for approval recovery, goal run binding, budget exhaustion, and evidence-based completion.
- [ ] Verify the tests fail against the current in-memory approval resolver and manual-only Goal API.
- [ ] Implement durable approval state and Goal run accounting.
- [ ] Run goal, host reliability, and recovery tests.

### Task 4: Scheduler completion

**Files:**
- Modify: `src/runtime/store.ts`, `src/runtime/host.ts`, `src/shared/contracts.ts`
- Create: `tests/scheduler-runtime.test.ts`

**Interfaces:**
- `ScheduleSummary` includes expression, timezone, model/provider, permission mode, budget, retry policy, and last run status.
- Host methods support create/update/delete/toggle/run and persist a unique run key.

- [ ] Add failing tests for cron/timezone, edit/delete/toggle, retries, budget propagation, approval waiting, sleep/restart, and clock jumps.
- [ ] Implement the durable scheduler contract and bounded catch-up logic.
- [ ] Run scheduler and host reliability tests.

### Task 5: Plugin capability enforcement and cancellation

**Files:**
- Modify: `src/runtime/plugins.ts`, `src/runtime/host.ts`, `src/shared/contracts.ts`
- Create: `tests/plugin-capabilities.test.ts`, `src/runtime/plugin-capabilities.ts`

**Interfaces:**
- Plugin manifests declare capabilities that are checked before invocation.
- Plugin invocation receives a real abort signal and a capability-scoped context.
- Timeout terminates a worker process or marks the plugin invocation quarantined.

- [ ] Add failing tests for denied capabilities, allowed capabilities, cancellation, timeout cleanup, and config schema validation.
- [ ] Implement capability checks and worker lifecycle handling.
- [ ] Run plugin lifecycle and security tests.

### Task 6: Renderer product surfaces

**Files:**
- Modify: `src/renderer/App.tsx`, `src/renderer/styles.css`, `src/desktop/preload.ts`
- Create: `src/renderer/McpSettings.tsx`, `src/renderer/GoalPanel.tsx`, `src/renderer/SchedulePanel.tsx`, `src/renderer/ArtifactPanel.tsx`
- Create: `tests/renderer-completion.test.tsx`

**Interfaces:**
- MCP, Goal, Scheduler, Memory, Browser, Attachment, Plugin, and Multi-Agent controls call typed Host methods.
- UI shows waiting approvals, resumed runs, artifacts, diagnostics, and incomplete/external-blocked states.

- [ ] Add failing renderer tests for MCP add/remove/toggle, Goal lifecycle, schedule edit/toggle, attachment preview, and plugin capability errors.
- [ ] Implement focused panels and wire them through preload.
- [ ] Run renderer tests and Electron smoke checks at 1280×800 and 1440×900.

### Task 7: Observability, artifacts, and update completion

**Files:**
- Modify: `src/runtime/store.ts`, `src/runtime/update-manager.ts`, `src/runtime/host.ts`, `src/shared/contracts.ts`
- Create: `src/runtime/diagnostics.ts`, `tests/diagnostics-update.test.ts`

**Interfaces:**
- Diagnostics export is redacted and includes run/tool/approval/provider metadata without secrets.
- Runtime stats include provider/model/goal/agent dimensions and retry/tool timing.
- Update preparation records migration, rollback, signature status, and installer handoff explicitly.

- [ ] Add failing tests for redaction, log rotation, stats dimensions, tamper rejection, rollback marker, and migration failure.
- [ ] Implement diagnostics and update state transitions.
- [ ] Run diagnostics, update, and packaged-host tests.

### Task 8: Integration and release verification

**Files:**
- Modify: `README.md`, `REQUIREMENTS.md`, `VERIFICATION.md`
- Create: `tests/parallel-completion.ts`

- [ ] Run the complete Node suite with ABI 137.
- [ ] Run Electron/packaged checks with ABI 139.
- [ ] Run MCP, Goal, scheduler, plugin, browser, attachment, background, crash-recovery, and update fixtures.
- [ ] Resolve integration failures without weakening tests.
- [ ] Update the acceptance matrix with verified, fixture-verified, and external-blocked evidence.

