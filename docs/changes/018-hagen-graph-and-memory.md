# Pass 018 — LangGraph, Memory, and the Gemini Adapter

## Summary
Added Hagen's PostgreSQL tables (`hagen_runs`, `hagen_proposals`, `hagen_memory`), environment configuration, isolated terminal Gemini CLI adapter (`TerminalGeminiAdapter`), memory service (`HagenMemoryService`), compact privacy-safe context & deterministic schedule evaluator (`HagenContextService`), and LangGraph TypeScript workflow (`buildHagenLangGraph`).

## Files Added or Modified
- `src/database/schema.ts` & `drizzle/0008_cloudy_mandrill.sql` (modified/added): Added `hagen_runs` (durable state, retry scheduling, `lease_owner`/`lease_expires_at`/`lease_token` fencing, `token_usage`, `validated_output`), `hagen_proposals` (`options`, `status`, `schedule_proposal_id`), and `hagen_memory` (`preference` vs `observation`, `evidence_refs`, `confirmation_status`).
- `src/config/env.schema.ts`, `src/config/app-config.service.ts`, `.env.example` (modified): Added optional `GEMINI_API_KEY`, `GEMINI_CLI_PATH`, `GEMINI_MODEL`, `GEMINI_TIMEOUT_MS`, `HAGEN_RETRY_BASE_MS`, and `HAGEN_LEASE_MS`.
- `src/hagen/gemini.adapter.ts` (added): `TerminalGeminiAdapter` invoking `gemini` CLI via `spawn` in `os.tmpdir()` with minimal env, stdin JSON payload, timeout + `SIGKILL` cleanup, Zod output validation, and typed error classification (`transient`, `rate_limit`, `credential`, `malformed_output`).
- `src/hagen/hagen-memory.service.ts` (added): Persists durable preferences and tentative observations with evidence references, supports correction/retirement, and computes postponement counts from `change_events`.
- `src/hagen/hagen-context.service.ts` (added): Resolves target dates (including follow-up constraints), evaluates `computeSchedule` for keeping requested dates free (returning `alreadyFree: true` with no needless proposal when already free), and builds compact privacy-safe context omitting social journals, person names, and credentials.
- `src/hagen/hagen.graph.ts` (added): `@langchain/langgraph` `StateGraph` (`prepare` → `schedule` → `explain`) with bounded malformed-output repair (`MAX_REPAIR_ATTEMPTS = 2`) and deterministic bypass for `chapter_completed` structured events.
- `package.json` & `package-lock.json` (modified): Installed `@langchain/langgraph` and `@langchain/core`.

## Checks & Results
- `npm run db:generate`: Generated `drizzle/0008_cloudy_mandrill.sql`.
- `npm run db:migrate` & `npm run db:migrate -- dockstation_test`: Applied cleanly to both `dockstation` and `dockstation_test`.
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm test`: Passed (2/2 suites, 4/4 tests).

## Git Diff Stat (Implementation Files)
```text
 .env.example                       |    8 +
 drizzle/0008_cloudy_mandrill.sql   |   63 +
 drizzle/meta/0008_snapshot.json    | 3095 ++++++++++++++++++++++++++++++++++++
 drizzle/meta/_journal.json         |    7 +
 package-lock.json                  |  249 ++-
 package.json                       |    2 +
 src/config/app-config.service.ts   |   17 +
 src/config/env.schema.ts           |    6 +
 src/database/schema.ts             |  131 ++
 src/hagen/gemini.adapter.ts        |  215 +++
 src/hagen/hagen-context.service.ts |  328 ++++
 src/hagen/hagen-memory.service.ts  |   99 ++
 src/hagen/hagen.graph.ts           |  100 ++
 13 files changed, 4318 insertions(+), 2 deletions(-)
```

## Pending
- Pass 019: Durable retry worker with 2-second backoff, lease fencing, credential pause/resume, cancellation, and transactional proposal approval.
- Pass 020: Full E2E verification of Hagen and Weekly Review.
