# Pass 005 — Base Plan and Scheduler

## Summary
Implemented the PostgreSQL planning schema and Drizzle migration (`goals`, `plan_versions`, `milestones`, `milestone_schedule`, `milestone_dependencies`, `day_capacity`, `progress_entries`, `change_events`, and `schedule_proposals`) along with a pure, deterministic TypeScript scheduling engine (`computeSchedule`) using `Asia/Kolkata` local dates and exact half-day study units.

## Files Added or Modified
- `src/database/schema.ts` (modified): Added `goals`, `plan_versions` (with partial unique indexes enforcing at most one `base` plan and one `is_current = true` head), `milestones`, `milestone_schedule`, `milestone_dependencies`, `day_capacity`, `progress_entries` (unique `client_request_id` + `input_hash`), `change_events`, and `schedule_proposals`.
- `drizzle/0001_condemned_paladin.sql` & `drizzle/meta/*` (added): Generated SQL migration for all planning tables, foreign keys, check constraints, and partial unique indexes.
- `src/planning/date-utils.ts` (added): Pure `YYYY-MM-DD` local-date validation, `Asia/Kolkata` today helper, deterministic day-count arithmetic, and exact half-day unit conversions (`toHalfUnits` / `fromHalfUnits`).
- `src/planning/scheduler.ts` (added): Pure `computeSchedule()` function supporting baseline validation and forecast cascades, cycle detection, deterministic topological tie-breaking (`startDate`, `dueDate`, `fixed` before `movable`, `code`), EOD prerequisite handoffs, shared half-day capacity accounting, contingency consumption, protected revision/goal enforcement, and explicit conflict reporting.
- `src/planning/scheduler.spec.ts` (added): Unit tests proving the Dec 2026 A→B→C→D cascade, half-day DSA batch co-scheduling, cycle rejection, and protected goal runway-loss reporting.

## Decisions & Migrations
- **Single Current Head & Immutable Base**: Enforced in PostgreSQL via partial unique indexes `plan_versions_single_current_idx` and `plan_versions_single_base_idx`.
- **Half-Day Precision**: Capacity and estimates are converted to integer half-units internally (`0.5` day increments) so small tasks never round up to a full day and floating-point drift is avoided.
- **Deterministic Tie-Breaking**: Ready nodes in Kahn's topological sort are ordered by `(startDate asc, dueDate asc, fixed before movable, code asc)`.
- **Contingency & Protected Revision**: Contingency days stay reserved in `baseline` mode and are consumed in `forecast` mode only when a milestone is pushed to/past its due date. `protected_revision` days are reserved for `kind === 'revision'` milestones.

## Checks & Results
- `npm run db:generate`: Generated `drizzle/0001_condemned_paladin.sql`.
- `npm run db:migrate` & `npm run db:migrate -- dockstation_test`: Applied cleanly to both `dockstation` and `dockstation_test`.
- `npm test`: Passed (2/2 suites, 4/4 tests).
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).

## Git Diff Stat (Implementation Files)
```text
 drizzle/0001_condemned_paladin.sql |  137 +++++
 drizzle/meta/0001_snapshot.json    | 1105 ++++++++++++++++++++++++++++++++++++
 drizzle/meta/_journal.json         |    7 +
 src/database/schema.ts             |  320 +++++++++++
 src/planning/date-utils.ts         |   89 +++
 src/planning/scheduler.spec.ts     |  271 +++++++++
 src/planning/scheduler.ts          |  555 ++++++++++++++++++
 7 files changed, 2484 insertions(+)
```

## Pending
- Pass 006: Private planning API, repository transactions, calendar queries, and idempotent/concurrency-safe proposal approval.
- Pass 007: Full E2E cascade verification and handoff.
