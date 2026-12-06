# Pass 017 — Build the Weekly Briefing from Real Data

## Summary
Implemented the private `GET /weekly-review` endpoint backed by `weekly_reviews`, returning immediate deterministic verdicts and supporting evidence across CE Prep, Placement Prep, Social Life, and Overall (usable slack, carry-over work, completed-late vs. still-open vs. deliberately-postponed, and next decision), cached by `(asOfDate, privacy, factsHash)` so unchanged opens reuse the stored briefing and newly overdue milestones invalidate the cache automatically.

## Files Added or Modified
- `src/database/schema.ts` & `drizzle/0007_marvelous_gamma_corps.sql` (modified/added): Added `weekly_reviews` with unique cache index `weekly_reviews_cache_key_idx` on `(as_of_date, privacy, facts_hash)`.
- `src/common/clock.service.ts` & `src/database/database.module.ts` (added/modified): Added injectable `ClockService` (`now()`, `todayKolkata()`) exported globally from `DatabaseModule`.
- `src/weekly-review/weekly-review.service.ts` (added): Computes workspace verdicts, revision runway, placement pace/forecast, social open promises/waiting/confirmed plans (omitting journal text and private reflections), overall slack/carry-over/decision, and caches by `(asOfDate, privacy, factsHash)`.
- `src/weekly-review/weekly-review.controller.ts` & `src/weekly-review/weekly-review.module.ts` (added): Private `GET /weekly-review?asOf=YYYY-MM-DD&privacy=true|false` behind global `AuthGuard`.
- `src/app.module.ts` (modified): Registered `WeeklyReviewModule`.

## Checks & Results
- `npm run db:generate`: Generated `drizzle/0007_marvelous_gamma_corps.sql`.
- `npm run db:migrate` & `npm run db:migrate -- dockstation_test`: Applied cleanly to both `dockstation` and `dockstation_test`.
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm test`: Passed (2/2 suites, 4/4 tests).

## Git Diff Stat (Implementation Files)
```text
 drizzle/0007_marvelous_gamma_corps.sql        |   14 +
 drizzle/meta/0007_snapshot.json               | 2690 +++++++++++++++++++++++++
 drizzle/meta/_journal.json                    |    7 +
 src/app.module.ts                             |    2 +
 src/common/clock.service.ts                   |   13 +
 src/database/database.module.ts               |    5 +-
 src/database/schema.ts                        |   35 +
 src/weekly-review/weekly-review.controller.ts |   31 +
 src/weekly-review/weekly-review.module.ts     |   14 +
 src/weekly-review/weekly-review.service.ts    |  357 ++++
 10 files changed, 3166 insertions(+), 2 deletions(-)
```

## Pending
- Pass 018: LangGraph, memory, and the Gemini adapter.
- Pass 019: Durable retries, worker lease/fencing, and approval.
- Pass 020: Full E2E verification.
