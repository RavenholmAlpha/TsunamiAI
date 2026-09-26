# Task 3 report: First-run and Composer hierarchy

## Changes
- Replaced the first-run slogan with a compact, bilingual three-step setup flow for model connection, project selection, and first task.
- Moved attachments, files, mode, permission, and model controls into an expandable Composer row. Input and Send remain primary; context meter, slash commands, IME handling, and Host callbacks remain intact.
- Added five focused tests for setup states, control grouping, and Send disabled/ready behavior.

## Verification
- `npm test -- tests/ui-onboarding-composer.test.tsx`: 5 passed.
- `npm run typecheck`: passed.
- `npx biome check src/renderer/App.tsx tests/ui-onboarding-composer.test.tsx --error-on-warnings`: passed.
- `npm run build:renderer`: passed.
- `npm test`: 140 passed, 55 failed, 3 skipped. The failures all stem from the existing `better-sqlite3` native module being compiled for Node module version 139 while the current Node requires 137. This is outside the Task 3 renderer changes.

## Scope
- Changed only `src/renderer/App.tsx`, `tests/ui-onboarding-composer.test.tsx`, and this report.
