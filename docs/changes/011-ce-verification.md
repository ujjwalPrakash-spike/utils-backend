# Pass 011 — Prove the CE User Journey

## Summary
Proved the full Civil Engineering (CE) Prep user journey end-to-end against isolated `dockstation_test` PostgreSQL, exercising the "Shear Strength of Soils" fixture from chapter opening through burst logging, idempotent retry, session correction, late first-pass completion, revision suggestion, approval, calendar consistency, restart persistence, and atomic rollback. Fixed `computeFactRevision()` in `PlanningService` to filter to scheduled milestones so unapproved revision `milestones` rows do not invalidate their own pending proposal.

## Files Added or Modified
- `test/ce.e2e-spec.ts` (added): E2E test suite verifying:
  - Unauthenticated `401` rejection and `Cache-Control: no-store` headers.
  - Opening "Shear Strength of Soils" (`CE-GEO-04`) at `3/4` lectures and `13/25` workbook questions with approved deadline `2026-12-14`.
  - Burst log (`+1` lecture, `+5` workbook) → `4/4`, `18/25`, `nextSequentialItem: "Q19"`; identical retry returns `idempotent: true` with unchanged totals.
  - Session correction (`5` → `4` questions) → `17/25`, `nextSequentialItem: "Q18"`, auditable `ce_session_corrected` event (`quantityDelta: 5` in `beforePayload`), and approved deadline preserved at `2026-12-14`.
  - Completion on `2026-12-15` → `approvedDeadline: "2026-12-14"`, `firstPassCompletedOn: "2026-12-15"`, `pendingRevisionCount: 1`, `suggestedDate: "2026-12-18"`, `syllabus_completion` at `100%`, and exam readiness (`gate_psu`) at `insufficient_evidence`.
  - Revision approval → `GET /calendar?workspace=ce` and `GET /calendar` both show `2026-12-18` with identical `milestoneId`; retry is idempotent; persists once across app restart.
  - Atomic rollback on invalid multi-item session (`400` leaves lecture count unchanged at `3`).
- `src/planning/planning.service.ts` (modified): Filtered `computeFactRevision()` to scheduled milestones on the current snapshot.

## Checks & Results
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm test`: Passed (2/2 suites, 4/4 tests).
- `npm run test:e2e`: Passed (4/4 suites, 20/20 tests against `dockstation_test`).

## Git Diff Stat (Implementation Files)
```text
 src/planning/planning.service.ts |   2 +
 test/ce.e2e-spec.ts              | 493 +++++++++++++++++++++++++++++++++++++++
 2 files changed, 495 insertions(+)
```

## Operator Walkthrough (Log Burst → Correct → Approve Revision → Read Back)
```bash
# Assumes PostgreSQL is running, migrations applied, and owner logged in (COOKIE_JAR=/tmp/ds.cookies)

# 1. Log a study burst
curl -b "$COOKIE_JAR" -X POST http://127.0.0.1:3000/ce/sessions \
  -H 'Content-Type: application/json' \
  -d '{"chapterId":"<CHAPTER_ID>","actualDate":"2026-12-14","clientRequestId":"burst-1","items":[{"assignmentId":"<LEC_ID>","inputMode":"delta","value":1},{"assignmentId":"<WB_ID>","inputMode":"delta","value":5}]}'

# 2. Correct the session
curl -b "$COOKIE_JAR" -X PATCH http://127.0.0.1:3000/ce/sessions/<SESSION_ID> \
  -H 'Content-Type: application/json' \
  -d '{"clientRequestId":"corr-1","items":[{"assignmentId":"<WB_ID>","inputMode":"delta","value":4}]}'

# 3. Confirm first-pass completion (creates pending revision + proposalId)
curl -b "$COOKIE_JAR" -X POST http://127.0.0.1:3000/ce/chapters/<CHAPTER_ID>/complete \
  -H 'Content-Type: application/json' \
  -d '{"actualDate":"2026-12-15","intervalDays":3}'

# 4. Approve the revision proposal
curl -b "$COOKIE_JAR" -X POST http://127.0.0.1:3000/plans/proposals/<PROPOSAL_ID>/approve \
  -H 'Content-Type: application/json' \
  -d '{"idempotencyKey":"approve-rev-1","approvalReason":"Schedule revision"}'

# 5. Read back on CE Calendar & Home
curl -b "$COOKIE_JAR" 'http://127.0.0.1:3000/calendar?from=2026-12-18&to=2026-12-18&workspace=ce'
curl -b "$COOKIE_JAR" http://127.0.0.1:3000/ce/home
```

## Pending
- None for Phase 3 (CE Prep). Branch `feat/03-ce-prep` is ready for review.
