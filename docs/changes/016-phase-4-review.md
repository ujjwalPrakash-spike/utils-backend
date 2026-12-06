# Pass 016 — Review the Facts Hagen Will Trust

## Branch & Baseline
- `main` is at `2264ab6` (`setup done`) and does not contain Phases 1–4.
- Created `feat/05-hagen-weekly-review` from verified `feat/04-placement-social` tip `5b024a6`.

## Confirmed Gaps & Corrections

### 1. Placement `asOfDate` Filtering & Honest `no_recent_solves` Forecast
- **Finding**: `PlacementService.computeSummaryInTx()` did not filter `attempts` and `sessions` by `actualDate <= asOfDate`, allowing future attempts to leak into fixed-`asOf` summaries. Also, when historical solves existed prior to the 28-day window and `0` new solves occurred inside the window, `forecastStatus` returned `'projected'` alongside `estimatedFinishDate: null`.
- **Fix**:
  - Filtered `attempts` and `sessions` to `actualDate <= asOfDate` in `src/placement/placement.service.ts` (while inline mutation summaries pass `maxDate(todayInKolkata(), actualDate)`).
  - Added explicit `forecastStatus: 'no_recent_solves'` when `hasSufficientHistory && windowUniqueSolves === 0`, keeping `estimatedFinishDate: null`.

### 2. Workspace Filtering + Privacy Redaction
- **Verified**: `GET /calendar?workspace=ce&privacy=true` excludes `socialItems` while keeping CE milestones; overall `GET /calendar?privacy=true` includes confirmed social plans with `personName: "Private Contact"` and `description: "[Redacted]"`.

### 3. Reproducible Phase 4 Operator Walkthrough (No Placeholders)
```bash
COOKIE_JAR=/tmp/dockstation.cookies
curl -s -c "$COOKIE_JAR" -X POST http://127.0.0.1:3000/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"password":"your-owner-password"}'

# Placement: load fixture sheet, log burst, read summary
SHEET_ID=$(curl -s -b "$COOKIE_JAR" -X POST http://127.0.0.1:3000/placement/sheets \
  -H 'Content-Type: application/json' \
  -d '{"code":"striver-demo","title":"Striver Demo","isFixture":true,"startDate":"2026-12-01","targetDate":"2027-04-01","problems":[{"problemCode":"DEMO-1","section":"Arrays","position":1,"title":"Two Sum","sourceUrl":"https://example.com/1"},{"problemCode":"DEMO-2","section":"Arrays","position":2,"title":"Max Subarray","sourceUrl":"https://example.com/2"}]}' | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.sheet.id)")

curl -s -b "$COOKIE_JAR" -X POST http://127.0.0.1:3000/placement/sessions \
  -H 'Content-Type: application/json' \
  -d "{\"sheetId\":\"$SHEET_ID\",\"actualDate\":\"2026-12-07\",\"clientRequestId\":\"demo-burst-1\",\"attempts\":[{\"problemCode\":\"DEMO-1\",\"outcome\":\"solved_independently\"}]}"

curl -s -b "$COOKIE_JAR" "http://127.0.0.1:3000/placement/summary?sheetId=$SHEET_ID&asOf=2026-12-07"

# Social: create person + promise, log interaction, read people-by-week & calendar
RHEA_ID=$(curl -s -b "$COOKIE_JAR" -X POST http://127.0.0.1:3000/social/people \
  -H 'Content-Type: application/json' -d '{"name":"Rhea"}' | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.id)")
PLAN_ID=$(curl -s -b "$COOKIE_JAR" -X POST http://127.0.0.1:3000/social/plans \
  -H 'Content-Type: application/json' -d "{\"personId\":\"$RHEA_ID\",\"kind\":\"promise\",\"scheduledDate\":\"2026-12-12\",\"description\":\"Send the book\"}" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.id)")

curl -s -b "$COOKIE_JAR" -X POST http://127.0.0.1:3000/social/interactions \
  -H 'Content-Type: application/json' \
  -d "{\"personId\":\"$RHEA_ID\",\"actualDate\":\"2026-12-12\",\"experience\":\"Sent the book\",\"completePlanId\":\"$PLAN_ID\",\"newPlan\":{\"kind\":\"confirmed\",\"scheduledDate\":\"2026-12-13\",\"description\":\"Sunday lunch\"},\"clientRequestId\":\"demo-soc-1\"}"

curl -s -b "$COOKIE_JAR" 'http://127.0.0.1:3000/social/people-by-week?from=2026-12-12&to=2026-12-14'
```

## Files Changed
- `src/placement/placement.service.ts` (modified): Filtered attempts/sessions by `actualDate <= asOfDate`, added `no_recent_solves` status.
- `test/placement-social.e2e-spec.ts` (modified): Added regression test for future-attempt exclusion, pre-window re-solve pace isolation, `no_recent_solves`, and `workspace=ce&privacy=true`.

## Checks & Results
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm test`: Passed (2/2 suites, 4/4 tests).
- `npm run test:e2e`: Passed (5/5 suites, 25/25 tests against `dockstation_test`).

## Git Diff Stat (Implementation Files)
```text
 src/placement/placement.service.ts |  50 ++++++++++++++----
 test/placement-social.e2e-spec.ts  | 102 +++++++++++++++++++++++++++++++++++++
 2 files changed, 143 insertions(+), 9 deletions(-)
```

## Pending
- Pass 017: Weekly Briefing from real data (`weekly_reviews`).
- Pass 018–020: LangGraph, Memory, Gemini Adapter, Durable Retries, and Verification.
