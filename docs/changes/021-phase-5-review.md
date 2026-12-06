# Pass 021 — Review Hagen Before Designing Around It

## Branch & Baseline
- `main` is at `2264ab6` (`setup done`) and does not contain Phases 1–5.
- Created `feat/06-design-review` from verified `feat/05-hagen-weekly-review` tip `ca9db5d`.
- Inspected `dockstation-frontend` sibling directory: fresh Next.js scaffold with no Stitch exports present (only default SVG icons); visual design relies on the approved palette (`#F4EEFF`, `#DCD6F7`, `#A6B1E1`, `#424874`), editorial serif headings, and written briefs.

## Confirmed Gaps & Corrections

### 1. Ambiguous Free-Text Requests Falsely Returned `alreadyFree: true`
- **Finding**: In `HagenContextService.prepareAndEvaluateFreeText()`, when `targetDates.length === 0` (no weekday or `YYYY-MM-DD` date in the prompt), `alreadyFree` evaluated to `true`.
- **Fix**: Added `needsClarification` + `clarificationQuestion: "Which date or weekday would you like to keep free?"` in `src/hagen/hagen-context.service.ts` and short-circuited `HagenService.executeClaimedRun()` without calling Gemini or creating a proposal. Plain-text `"Can I keep Friday free?"` (without `targetDates`) resolves `2026-12-11` from Monday `2026-12-07`.

### 2. Consolidated Approval Transaction Helper
- **Finding**: `HagenService.approveProposal()` duplicated the `plan_versions` / `milestone_schedule` / `milestone_dependencies` / `day_capacity` insertion logic from `PlanningService.approveProposal()`.
- **Fix**: Extracted `PlanningService.commitApprovedPlanVersionInTx()` in `src/planning/planning.service.ts` and reused it from both `PlanningService.approveProposal()` and `HagenService.approveProposal()`.

### 3. Durable Automatic Trigger on CE Chapter Completion
- **Finding**: `CeService.confirmFirstPassCompletion()` created `ce_revisions` and `schedule_proposals`, but did not insert a `hagen_runs` row (`trigger: 'chapter_completed'`).
- **Fix**: Added transactional `hagen_runs` insertion (`onConflictDoNothing` on `clientRequestId`) inside `CeService.confirmFirstPassCompletion()` in `src/ce/ce.service.ts`, surviving app restart and reusing Phase 3's `schedule_proposals` without calling Gemini.

### 4. Fixed Walkthrough Polling Step
```bash
# Poll GET /hagen/runs/:id until status is terminal (completed, failed, cancelled, paused_credential)
while true; do
  STATUS_JSON=$(curl -s -b "$COOKIE_JAR" "http://127.0.0.1:3000/hagen/runs/$RUN_ID")
  STATUS=$(echo "$STATUS_JSON" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.run.status)")
  echo "Run status: $STATUS"
  if [ "$STATUS" = "completed" ] || [ "$STATUS" = "failed" ] || [ "$STATUS" = "cancelled" ] || [ "$STATUS" = "paused_credential" ]; then
    break
  fi
  sleep 2
done
```

### 5. Live Gemini CLI Status
- `which gemini`: not installed on `PATH` in this environment; all deterministic tests ran against `FakeGeminiAdapter`. Live CLI verification remains the single unverified live check.

## Files Changed
- `src/hagen/hagen-context.service.ts` (modified): Added `needsClarification` / `clarificationQuestion`.
- `src/planning/planning.service.ts` (modified): Extracted `commitApprovedPlanVersionInTx()`.
- `src/hagen/hagen.service.ts` (modified): Reused `commitApprovedPlanVersionInTx()` and handled `needsClarification`.
- `src/ce/ce.service.ts` (modified): Durably inserts `hagen_runs` (`chapter_completed`) in `confirmFirstPassCompletion()`.
- `test/hagen-weekly-review.e2e-spec.ts` (modified): Added regression tests for plain-text Friday resolution, ambiguous clarification, and durable CE completion trigger across restart.

## Checks & Results
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm test`: Passed (2/2 suites, 4/4 tests).
- `npm run test:e2e`: Passed (6/6 suites, 30/30 tests against `dockstation_test`).

## Git Diff Stat (Implementation Files)
```text
 src/ce/ce.service.ts                 |  19 +++
 src/hagen/hagen-context.service.ts   |  15 ++-
 src/hagen/hagen.service.ts           |  99 +++++-----------
 src/planning/planning.service.ts     | 222 ++++++++++++++++++++---------------
 test/hagen-weekly-review.e2e-spec.ts |  95 +++++++++++++++
 5 files changed, 288 insertions(+), 162 deletions(-)
```

## Pending
- Pass 022: Consistent demo week fixture in isolated DB + screen-to-API matrix.
- Pass 023: Navigable desktop & phone static HTML/CSS prototype under `docs/`.
- Pass 024: Prototype verification and Phase 7 handoff.
