# Pass 020 — Prove the Owner Journey and Recovery

## Summary
Verified Weekly Review caching/invalidation, Hagen's free-text scheduling flow (`"Can I keep Friday free?"` + `"Keep Sunday free as well"` follow-up supersession), already-free short-circuiting, transactional proposal approval, 2-second transient retries across worker restart, longer provider-specified waits, cancellation, expired-lease fencing, credential pause/repair, stale-fact detection, and context privacy isolation against isolated `dockstation_test` PostgreSQL using `FakeClockService` and `FakeGeminiAdapter`.

## Live Gemini CLI Check
- `which gemini`: not installed on `PATH` in this environment. All deterministic tests ran against `FakeGeminiAdapter`.
- Remaining live check once `gemini` CLI is installed and authenticated:
  ```bash
  echo '{"systemInstruction":"Return JSON","userPrompt":"Hello","context":{}}' | gemini -m gemini-2.5-flash --output-format json
  ```

## Files Added
- `test/hagen-weekly-review.e2e-spec.ts` (added): Full HTTP E2E suite verifying:
  - Anonymous `401` rejection and `Cache-Control: no-store` headers.
  - Weekly Review immediate verdicts, cache reuse (`cached: true`, 0 Gemini calls), and cache invalidation when `FakeClockService` advances past `CE-M1` due date (`stillOpenOverdue`).
  - Context privacy inspection: private social journal text, private reflections, person names, and `GEMINI_API_KEY` are absent from Gemini context.
  - `"Can I keep Thursday free?"` (already free → `alreadyFree: true`, 0 proposals) vs `"Can I keep Friday free?"` → follow-up `"Keep Sunday free as well"` superseding prior proposal → idempotent approval updating calendar.
  - 2-second transient retry scheduling (`nextRetryAt = now + 2000ms`), worker restart during wait reusing `prepared`/`scheduled` state, longer provider wait (`7000ms`), cancellation, credential pause/resume, expired-lease fencing, and stale-facts rejection.

## Checks & Results
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm test`: Passed (2/2 suites, 4/4 tests).
- `npm run test:e2e`: Passed (6/6 suites, 29/29 tests against `dockstation_test`).

## Git Diff Stat (Implementation Files)
```text
 test/hagen-weekly-review.e2e-spec.ts | 666 +++++++++++++++++++++++++++++++++++
 1 file changed, 666 insertions(+)
```

## End-to-End Walkthrough (Login → Briefing → Request → Recovery → Approval → Calendar)
```bash
COOKIE_JAR=/tmp/dockstation.cookies
curl -s -c "$COOKIE_JAR" -X POST http://127.0.0.1:3000/auth/login \
  -H 'Content-Type: application/json' -d '{"password":"your-owner-password"}'

# 1. Open Weekly Review
curl -s -b "$COOKIE_JAR" http://127.0.0.1:3000/weekly-review

# 2. Ask Hagen to keep Friday free (returns run.id immediately)
RUN_ID=$(curl -s -b "$COOKIE_JAR" -X POST http://127.0.0.1:3000/hagen/runs \
  -H 'Content-Type: application/json' \
  -d '{"trigger":"free_text","originalRequest":"Can I keep Friday free?","targetDates":["2026-12-11"]}' \
  | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.run.id)")

# 3. Poll run status & get proposalId once completed (or after 2s retry recovery)
PROPOSAL_ID=$(curl -s -b "$COOKIE_JAR" "http://127.0.0.1:3000/hagen/runs/$RUN_ID" \
  | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.proposals[0].id)")

# 4. Approve opt_free_days and read back on calendar
curl -s -b "$COOKIE_JAR" -X POST "http://127.0.0.1:3000/hagen/proposals/$PROPOSAL_ID/approve" \
  -H 'Content-Type: application/json' \
  -d '{"optionId":"opt_free_days","idempotencyKey":"walkthrough-app-1","approvalReason":"Keep Friday free"}'

curl -s -b "$COOKIE_JAR" 'http://127.0.0.1:3000/calendar?from=2026-12-11&to=2026-12-12'
```

## Pending
- Live `gemini` CLI smoke test when `gemini` CLI binary is installed locally.
