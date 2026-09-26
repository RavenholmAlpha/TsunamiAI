# Task 6 renderer product surfaces report

Status: complete

Implemented:
- Added `McpSettings`, `GoalPanel`, `SchedulePanel`, and `ArtifactPanel` focused renderer surfaces.
- MCP add/update lifecycle uses the Host `action + config` schema; toggle/connect/disconnect/remove route through typed Host methods.
- Goal panel exposes start/pause/resume/cancel, evidence, completion, run attachment, progress recording, and durable run listing.
- Scheduler panel exposes run/edit/toggle/delete using the newly available Host methods and displays expression/timezone when supplied.
- Attachment panel lists and previews Host metadata; removal is clearly disabled because no `removeAttachment` Host method is exposed.
- Added artifact side panel entry and goals navigation in the existing App.
- Preload normalizes omitted request params through a typed Host boundary helper.
- Added renderer completion tests for MCP schema, goal lifecycle mapping, scheduler capability, and attachment preview.

Verification:
- `npm test -- --run tests/renderer-completion.test.ts` (4 passed)
- `npm run typecheck -- --pretty false` (passed)
- `npm run build:renderer` (passed)
- Biome check passes on all Task 6 files and focused tests.

Notes:
- `tests/renderer-completion.test.tsx` is included for the requested TSX path; Vitest's current include pattern only discovers `.test.ts`, so the same focused checks also live in `tests/renderer-completion.test.ts`.
- App.tsx/styles.css already contained substantial concurrent renderer work from earlier tasks; the Task 6 changes were layered on top without resetting unrelated edits.
