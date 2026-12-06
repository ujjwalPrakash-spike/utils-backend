# Pass 012 — Review Phase 3 and Correct Confirmed Gaps

## Branch & Baseline
- `main` is at `2264ab6` (`setup done`) and does not include Phases 1–3.
- Created `feat/04-placement-social` from verified `feat/03-ce-prep` tip `a8f2c3c`.

## Confirmed Gaps & Corrections

### 1. Pass 011 Walkthrough vs. 17/25 Completion Enforcement
- **Finding**: `CeService.confirmFirstPassCompletion()` already enforces `completedCount >= targetCount` (`400 Bad Request` showing remaining items), whereas `docs/changes/011-ce-verification.md` omitted the remaining 8 workbook questions (`17/25 → 25/25`) in its operator walkthrough.
- **Correction**: Added an explicit E2E assertion verifying `17/25` is rejected with `400 Bad Request` (`Compaction Workbook (17/25)`). Corrected walkthrough step:
  ```bash
  # Finish remaining 8 workbook questions before confirming completion
  curl -b "$COOKIE_JAR" -X POST http://127.0.0.1:3000/ce/sessions \
    -H 'Content-Type: application/json' \
    -d '{"chapterId":"<CHAPTER_ID>","actualDate":"2026-12-15","clientRequestId":"burst-finish","items":[{"assignmentId":"<WB_ID>","inputMode":"delta","value":8}]}'
  ```

### 2. Completing an Approved Revision & Advancing `first_revision` Coverage
- **Finding**: `ce_revisions` had no `'completed'` status or completion endpoint, and `getReadinessLevels()` counted `'approved'` revisions instead of completed revisions.
- **Fix**:
  - Added `'completed'` status and `completed_on` column to `ce_revisions` (`drizzle/0004_omniscient_purifiers.sql`).
  - Added `POST /ce/revisions/:id/complete` (`CeService.completeRevision()`) with idempotent retry, marking the linked revision milestone completed and recording `ce_revision_completed` in `change_events`.
  - Updated `getReadinessLevels()` so `first_revision` advances only on `'completed'` revisions.

### 3. Revision Feasibility Against Remaining Capacity & Competing Revisions
- **Finding**: `confirmFirstPassCompletion()` checked total `day_capacity.capacityUnits` rather than remaining capacity after existing `allocatedDays`, and `approveProposal()` did not revalidate `pendingAdditions` against remaining capacity.
- **Fix**:
  - Added `PlanningService.getRemainingCapacityHalfUnitsMap(snapshot)` subtracting scheduled `allocatedDays` from usable capacity.
  - Updated `confirmFirstPassCompletion()` to select only dates with sufficient remaining capacity.
  - Updated `PlanningService.approveProposal()` to revalidate `pendingAdditions` against remaining capacity and reject with `409 Conflict` (marking the competing proposal `'stale'`) if a date is now full.

### 4. Older Session Correction in `cumulative` Mode
- **Finding**: `CeService.correctStudySession()` subtracted `existingItem.quantityDelta` from total `assignment.completedCount` (including later sessions), causing `cumulative` corrections on older sessions to miscalculate `newDelta`.
- **Fix**: Computed `initialBaseline + priorSessionSum` strictly from sessions earlier than the corrected session, preserving later sessions' deltas and latest `manualConfidence`.

## Files Changed
- `src/database/schema.ts` & `drizzle/0004_omniscient_purifiers.sql` (modified/added): Added `completed_on` and `'completed'` status to `ce_revisions`.
- `src/planning/planning.service.ts` (modified): Added `getRemainingCapacityHalfUnitsMap()` and remaining-capacity revalidation in `approveProposal()`.
- `src/ce/ce.schemas.ts`, `src/ce/ce.controller.ts`, `src/ce/ce.service.ts` (modified): Added `POST /ce/revisions/:id/complete`, updated `first_revision` readiness, used remaining capacity in `confirmFirstPassCompletion()`, and fixed `cumulative` older-session correction.
- `test/ce.e2e-spec.ts` (modified): Added regression test covering `17/25` rejection, older `cumulative` correction, competing revisions (`200` vs `409`), and idempotent revision completion.

## Checks & Results
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm test`: Passed (2/2 suites, 4/4 tests).
- `npm run test:e2e`: Passed (4/4 suites, 21/21 tests against `dockstation_test`).

## Git Diff Stat (Implementation Files)
```text
 drizzle/0004_omniscient_purifiers.sql |    3 +
 drizzle/meta/0004_snapshot.json       | 1866 +++++++++++++++++++++++++++++++++
 drizzle/meta/_journal.json            |    7 +
 src/ce/ce.controller.ts               |   13 +
 src/ce/ce.schemas.ts                  |    7 +
 src/ce/ce.service.ts                  |  136 ++-
 src/database/schema.ts                |    3 +-
 src/planning/planning.service.ts      |   53 +-
 test/ce.e2e-spec.ts                   |  201 ++++
 9 files changed, 2272 insertions(+), 17 deletions(-)
```

## Pending
- Pass 013: Placement Prep module (`src/placement/`).
- Pass 014: Social Life module (`src/social/`).
- Pass 015: Full E2E verification of both flows.
