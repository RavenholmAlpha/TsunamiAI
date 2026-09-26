# Task 4 scheduler core report

- Implemented `src/runtime/scheduler-service.ts` with pure schedule parsing and evaluation APIs.
- Added interval expressions (`every 15m`, compound units) and five-field cron parsing.
- Cron evaluation scans absolute UTC minutes while formatting in IANA timezones, so DST gaps/repeated hours and clock changes are handled without local timer assumptions.
- Added bounded misfire catch-up (`skip`, `once`, `limited`), stable task/scheduled-time run keys, and capped exponential retry delays with injectable jitter.
- Focused tests cover parsing, interval next-run, timezone cron, DOM/DOW OR behavior, catch-up bounds, run keys, and retry policy.

## Verification

- `npx vitest run tests/scheduler-service.test.ts --config vitest.config.ts` — 6 passed.
- `npx tsc --noEmit --target ES2022 --module ESNext --moduleResolution Bundler --strict --skipLibCheck src/runtime/scheduler-service.ts` — passed.

## Concerns / integration notes

- Cron syntax is intentionally five-field numeric cron (no names, seconds, or macros); this keeps behavior deterministic and easy to validate at the Host boundary.
- `getDueOccurrences` is deliberately bounded by policy and does not infer unlimited replay after restart.
- Run keys use task id plus ISO scheduled instant; Host persistence should enforce uniqueness for idempotence.
