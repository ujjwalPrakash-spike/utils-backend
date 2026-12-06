# Pass 008 — Review Phase 2 Before Adding CE Writes

## Branch & Baseline
- `main` is at `2264ab6` (`setup done`) and does not include Phase 1 or Phase 2.
- Created `feat/03-ce-prep` from verified `feat/02-planning-engine` tip `b4c1421`.

## Confirmed Gaps & Corrections

### 1. Base Plan Immutability Across Capacity Mutations & Snapshot Distinction
- **Finding**: While `version 1` (`kind = 'base'`) was still `isCurrent = true`, `updateCurrentCapacity()` updated `day_capacity` rows directly on `version 1`. Also, `formatSnapshot()` mixed live milestone actuals with immutable snapshot fields.
- **Fix**:
  - Updated `updateCurrentCapacity()` in `src/planning/planning.service.ts` to fork a new `approved` `plan_versions` head (copying schedules, dependencies, and capacities) whenever `currentVersion.kind === 'base'` before mutating `day_capacity`.
  - Added explicit `liveActuals` object in `formatSnapshot()` to distinguish live actuals (`status`, `completedOn`, `completedUnits`) from immutable snapshot inputs (`startDate`, `dueDate`, `originalEstimateDays`, `allocatedDays`, `capacities`).

### 2. Late-Completion vs. Postponement Distinction
- **Finding**: `compareCurrentWithBase()` did not explicitly answer "What deadline had I agreed to?", "Was it late?", and "Was it actually postponed?".
- **Fix**: Extended `compareCurrentWithBase()` to compute and return `agreedDeadline`, `completedOn`, `completedLate`, `daysLate`, `postponementCount` (from `change_events WHERE action = 'postponement'`), and `wasPostponed`.

### 3. Genuine Progress Correction Semantics & Reusable Helper
- **Finding**: `logProgress()` only supported additive deltas or direct overrides, not correcting a mistaken `progress_entries` log.
- **Fix**:
  - Extracted `applyMilestoneProgressInTx(tx, input)` in `src/planning/planning.service.ts` for shared transactional reuse by `PlanningService` and `CeService`.
  - Added `correctProgress(progressEntryId, input)` and `POST /progress/:id/correct` (`correctProgressSchema`), updating `completedUnits` and `remainingEstimateDays` by the delta difference, recording a `correction` entry with idempotent `clientRequestId`, logging `progress_corrected` in `change_events`, and invalidating affected pending previews.

## Files Changed
- `src/planning/planning.schemas.ts` (modified): Added `correctProgressSchema`.
- `src/planning/planning.controller.ts` (modified): Added `POST /progress/:id/correct`.
- `src/planning/planning.service.ts` (modified): Extracted `applyMilestoneProgressInTx()`, added `correctProgress()`, protected Base Plan `day_capacity` in `updateCurrentCapacity()`, added `liveActuals` in `formatSnapshot()`, and added late-vs-postponed fields in `compareCurrentWithBase()`.
- `test/planning.e2e-spec.ts` (modified): Added regression test proving Base Plan immutability, late-completion distinction, and progress correction + preview invalidation.

## Checks & Results
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm test`: Passed (2/2 suites, 4/4 tests).
- `npm run test:e2e`: Passed (3/3 suites, 17/17 tests against `dockstation_test`).

## Git Diff Stat (Implementation Files)
```text
 src/planning/planning.controller.ts |  11 +
 src/planning/planning.schemas.ts    |  10 +
 src/planning/planning.service.ts    | 405 +++++++++++++++++++++++++++++-------
 test/planning.e2e-spec.ts           | 135 ++++++++++++
 4 files changed, 491 insertions(+), 70 deletions(-)
```

## Pending
- Pass 009: CE chapters, assignments, resources, mock evidence, and 5-level readiness.
