# Pass 015 — Prove Both Flows (Placement Prep & Social Life)

## Summary
Proved both everyday workflows end-to-end through the real HTTP API against isolated `dockstation_test` PostgreSQL, alongside all earlier auth, planning, and CE Prep suites.

## Files Added
- `test/placement-social.e2e-spec.ts` (added): Full HTTP E2E verification suite covering:
  - Anonymous `401` rejection and `Cache-Control: no-store` headers on Placement & Social endpoints.
  - **Placement burst**: 4 initial solves → burst (`+2` new solves, `+1` flagged revisit, `+1` attempt) → `uniqueSolvedCount: 6`, `qualifyingRevisitCount: 1`, `totalAttemptsCount: 8`, `nextCompanionMilestone: DBMS-CORE`; identical retry returns `idempotent: true`; attempt correction (`solved_independently` → `attempted`) drops `uniqueSolvedCount` to `5`; import deduplication & manual matching (`importedCount: 1, deduplicatedCount: 1, matchedCount: 1`).
  - **Placement forecast**: 50-problem fixture with 20 unique solves across 4 weeks (including a quiet week), 30 remaining, 5 weeks until `2027-02-01` → `recentPacePerWeek: 5`, `requiredPacePerWeek: 6`, `estimatedWeeksToFinish: 6`; brand-new user with 0 solves returns `forecastStatus: "insufficient_history"` and `estimatedFinishDate: null`.
  - **Social transactional interaction**: Rhea (book follow-up) & Isha (tentative Sunday walk) → cross-person rollback (`400` saves no journal entry); Rhea one-save interaction (`"Sent the book"` + complete follow-up + confirm Sunday lunch) drops `dueFollowUpCount` `1 → 0`, keeps Isha's tentative walk on Isha's row, shows Sunday lunch once on `GET /calendar` without altering study capacity (`usedUnits: 0, remainingUnits: 1`), supports moving/cancelling, archived journal reads, `?privacy=true` redaction, and restart persistence.

## Checks & Results
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm test`: Passed (2/2 suites, 4/4 tests).
- `npm run test:e2e`: Passed (5/5 suites, 24/24 tests against `dockstation_test`).

## Git Diff Stat (Implementation Files)
```text
 test/placement-social.e2e-spec.ts | 560 ++++++++++++++++++++++++++++++++++++++
 1 file changed, 560 insertions(+)
```

## Operator Walkthrough
```bash
# Setup
cp .env.example .env   # set POSTGRES_PASSWORD
docker compose up -d --wait
npm run db:migrate && npm run db:migrate -- dockstation_test
npm run owner:provision
npm run start:dev

# Placement: load sheet, log burst, read summary
curl -b "$COOKIE_JAR" -X POST http://127.0.0.1:3000/placement/sheets -H 'Content-Type: application/json' -d '<SHEET_JSON>'
curl -b "$COOKIE_JAR" -X POST http://127.0.0.1:3000/placement/sessions -H 'Content-Type: application/json' -d '<BURST_JSON>'
curl -b "$COOKIE_JAR" 'http://127.0.0.1:3000/placement/summary?sheetId=<SHEET_ID>'

# Social: create person, log interaction (journal + complete follow-up + confirm plan), read people-by-week & calendar
curl -b "$COOKIE_JAR" -X POST http://127.0.0.1:3000/social/people -H 'Content-Type: application/json' -d '{"name":"Rhea"}'
curl -b "$COOKIE_JAR" -X POST http://127.0.0.1:3000/social/interactions -H 'Content-Type: application/json' -d '<INTERACTION_JSON>'
curl -b "$COOKIE_JAR" 'http://127.0.0.1:3000/social/people-by-week?from=2026-12-12&to=2026-12-14'
curl -b "$COOKIE_JAR" 'http://127.0.0.1:3000/calendar?from=2026-12-12&to=2026-12-14'
```

## Pending
- None for Phase 4 (Placement Prep and Social Life). Branch `feat/04-placement-social` is ready for review.
