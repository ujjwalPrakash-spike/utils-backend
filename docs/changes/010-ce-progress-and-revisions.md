# Pass 010 — Log a Burst, Correct It, and Plan Revision

## Summary
Implemented atomic multi-item CE study burst logging (`POST /ce/sessions`), session correction (`PATCH /ce/sessions/:id`) with consequence detection, first-pass completion confirmation with configurable revision interval policy (`POST /ce/chapters/:id/complete`), narrow extension of `PlanningService.approveProposal()` to schedule `pendingAdditions` into a new approved `plan_versions` head, and concise read models for Home (`GET /ce/home`) and CE-filtered Calendar (`GET /calendar?workspace=ce`).

## Files Added or Modified
- `src/ce/ce.schemas.ts` (modified): Added `logCeSessionSchema` (explicit `inputMode: 'delta' | 'cumulative'`), `correctCeSessionSchema`, and `confirmChapterCompletionSchema`.
- `src/ce/ce.service.ts` (modified): Added `logStudyBurst()`, `correctStudySession()`, `confirmFirstPassCompletion()`, and `getHomeReadModel()`.
- `src/ce/ce.controller.ts` (modified): Added `POST /ce/sessions`, `PATCH /ce/sessions/:id`, `POST /ce/chapters/:id/complete`, and `GET /ce/home`.
- `src/planning/planning.schemas.ts` & `src/planning/planning.repository.ts` (modified): Added optional `workspace` filter to `GET /calendar`.
- `src/planning/planning.service.ts` (modified): Exposed `computeFactRevision()`, filtered `toSchedulerInput()` to scheduled milestones, and extended `approveProposal()` to insert `pendingAdditions` and mark linked `ce_revisions` as `'approved'`.

## Decisions
- **Atomic Burst & Idempotency**: `POST /ce/sessions` validates all items (chapter ownership, pass match, target bounds) inside one transaction and reuses `clientRequestId` + `inputHash` idempotency.
- **Session Correction**: `PATCH /ce/sessions/:id` recomputes `completedCount` and sequential `bookmark` (`Q19` → `Q18`), preserves `manualConfidence` and later sessions, records `ce_session_corrected` in `change_events`, and marks any undermined completion/pending revision explicitly.
- **Revision Policy**: Configurable `+intervalDays` (default `+3` days from actual finish date) snapped to the earliest usable `study` / `protected_revision` capacity date. Pending revisions stay in `ce_revisions` + `schedule_proposals` until approved via `POST /plans/proposals/:id/approve`.

## Checks & Results
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm test`: Passed (2/2 suites, 4/4 tests).

## Git Diff Stat (Implementation Files)
```text
 src/ce/ce.controller.ts             |  37 ++
 src/ce/ce.schemas.ts                |  56 ++-
 src/ce/ce.service.ts                | 697 +++++++++++++++++++++++++++++++++++-
 src/planning/planning.repository.ts |  12 +-
 src/planning/planning.schemas.ts    |   1 +
 src/planning/planning.service.ts    |  80 +++--
 6 files changed, 855 insertions(+), 28 deletions(-)
```

## Pending
- Pass 011: Full E2E verification of the "Shear Strength of Soils" user journey against `dockstation_test`.
