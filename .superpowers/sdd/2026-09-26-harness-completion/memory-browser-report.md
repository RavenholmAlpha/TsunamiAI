# Memory and Browser renderer surfaces

Implemented isolated `MemoryPanel` and `BrowserPanel` components plus focused renderer tests.

## Verification

- Focused Vitest run with a temporary config including `.tsx`: **4 tests passed**.
- `npx biome check src/renderer/MemoryPanel.tsx src/renderer/BrowserPanel.tsx tests/memory-browser-surfaces.test.tsx --error-on-warnings`: **passed**.
- `npm run typecheck`: **passed**.
- Full `npm test`: existing environment failures (56 failed, 128 passed, 3 skipped), primarily `better-sqlite3` native module ABI mismatch (`NODE_MODULE_VERSION 139`, current Node requires 137). The new focused test passed in that run.

## Files

- `src/renderer/MemoryPanel.tsx`
- `src/renderer/BrowserPanel.tsx`
- `tests/memory-browser-surfaces.test.tsx`
