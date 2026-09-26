# Task 4: Panel localization

Added optional `labels` and `copy` props to MCP, goals, scheduler, memory, and browser panels. Each panel merges supplied strings over exported English defaults, preserving existing callback APIs. Common visible controls, headings, empty states, prompts, accessibility labels, and unsupported-operation copy now come through the copy objects.

Tests cover English defaults for MCP/scheduler and localized render copy for all five panels. Existing memory/browser utility tests remain in place.

Verification:
- `npx vitest run tests/panel-localization.test.tsx tests/memory-browser-surfaces.test.tsx --config vitest.config.ts` — 7 passed.
- `npm run typecheck` — passed.
- `npx biome check --write ... --error-on-warnings` on the seven touched component/test files — passed.

App wiring is intentionally deferred; this change exposes the copy APIs for App to pass later.
