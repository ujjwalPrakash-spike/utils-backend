# Pass 006 — Private API, Calendar, and Approval

## Summary
Implemented the private planning API behind the global `AuthGuard` (`Cache-Control: no-store` enforced automatically), transactional progress logging with idempotent `clientRequestId` + `inputHash` conflict detection, deterministic cascade preview (`POST /plans/preview`), concurrency-safe and idempotent proposal approval (`POST /plans/proposals/:id/approve`), Base vs. Current comparison (`GET /plans/compare`), capacity updates (`PATCH /plans/current/capacity`), and approved date-range calendar queries (`GET /calendar`).

## Files Added or Modified
- `src/planning/planning.schemas.ts` (added): Zod validation schemas for `createBasePlan`, `logProgress`, `updateCapacity`, `approveProposal`, and `calendarQuery` (validating `YYYY-MM-DD` local dates and 0.5-day increments).
- `src/planning/planning.repository.ts` (added): Drizzle persistence helpers for loading Base/Current snapshots, calendar ranges, progress entries, proposals, and `change_events` audit entries.
- `src/planning/planning.service.ts` (added): Transactional planning business logic:
  - `createBasePlan()`: Validates baseline via `computeSchedule({ mode: 'baseline' })` and persists immutable Base Plan (`versionNumber = 1`, `isCurrent = true`) + `base_plan_created` audit event.
  - `logProgress()`: Idempotent via `(clientRequestId, inputHash)`, updates milestone status/completedOn/completedUnits and `milestone_schedule.remainingEstimateDays` atomically with `change_events`.
  - `updateCurrentCapacity()`: Updates `day_capacity` on the Current Plan and records `capacity_updated` audit event.
  - `previewCascade()`: Computes `computeSchedule({ mode: 'forecast' })` and persists a `pending` `schedule_proposals` record with `factRevision` without altering approved dates.
  - `approveProposal()`: Locks `plan_versions` (`isCurrent = true FOR UPDATE`) and `schedule_proposals` (`FOR UPDATE`), checks `approvalIdempotencyKey` + `approvalInputHash`, verifies `basePlanVersionId` and `factRevision` are not stale, re-runs `computeSchedule`, flips `is_current`, creates `versionNumber + 1`, and records `schedule_approved`.
  - `getCalendar()`: Derives date-based schedule items and remaining capacity from the approved Current Plan.
- `src/planning/planning.controller.ts` (added): Thin HTTP endpoints (`POST /plans/base`, `GET /plans/base`, `GET /plans/current`, `GET /plans/compare`, `POST /progress`, `PATCH /plans/current/capacity`, `POST /plans/preview`, `POST /plans/proposals/:id/approve`, `GET /calendar`), all private by default.
- `src/planning/planning.module.ts` (added) & `src/app.module.ts` (modified): Wired `PlanningModule` into `AppModule`.

## Checks & Results
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm test`: Passed (2/2 suites, 4/4 tests).

## Git Diff Stat (Implementation Files)
```text
 src/app.module.ts                   |   2 +
 src/planning/planning.controller.ts |  94 ++++
 src/planning/planning.module.ts     |  11 +
 src/planning/planning.repository.ts | 192 +++++++
 src/planning/planning.schemas.ts    | 123 +++++
 src/planning/planning.service.ts    | 977 ++++++++++++++++++++++++++++++++++++
 6 files changed, 1399 insertions(+)
```

## Pending
- Pass 007: Full E2E verification against `dockstation_test` proving the Dec 2026 cascade and all invariants.
