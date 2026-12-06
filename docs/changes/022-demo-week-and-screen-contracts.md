# Pass 022 — Consistent Demo Week and Screen-to-API Matrix

## Summary
Created a repeatable fictional demo-week generator (`scripts/generate-demo-week.ts`) running against isolated `dockstation_test` via the real authenticated HTTP API, exported the unified response bundle (`docs/design/demo-week.json` and `docs/design/demo-week.js`), and documented the complete `screen-to-api-matrix.md`.

## Files Added
- `scripts/generate-demo-week.ts` (added): Repeatable isolated fixture script seeding and capturing real API responses for Base/Current Plan (with Dec 15 buffer-absorbed delay), `CE-GEO-04` (corrected burst `4/4` lectures, `17/25` workbook, `Q18` next, confidence `4`), `CE-GEO-05` (completed with 1 pending revision on `2026-12-18`), Striver 50-problem fixture (quiet week 2, `5/wk` pace, `6/wk` required, `DBMS-CORE` companion), Rhea (Home-pinned, idea, completed promise, confirmed Sunday lunch) & Isha (open promise, tentative Sunday walk), Weekly Review, Hagen (`alreadyFree` Thursday vs move-needed Friday with `fake-gemini-adapter-prose` clearly labelled), and a separate `protectedTargetAtRiskExample` (`runwayLostDays: 2`).
- `docs/design/demo-week.json` & `docs/design/demo-week.js` (added): Sanitized real API snapshot bundle for the static prototype.
- `docs/design/screen-to-api-matrix.md` (added): Full screen-to-API mapping covering Sign-In, Home, CE Prep, Calendar/CE Calendar, Placement Prep, Social Life, and Hagen/Weekly Review, including empty/pending/stale/failed states and non-blocking gaps.

## Checks & Results
- `npx ts-node -r tsconfig-paths/register scripts/generate-demo-week.ts`: Exited 0, generated `docs/design/demo-week.json` (44K) and `docs/design/demo-week.js` (44K).
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).

## Git Diff Stat (Implementation Files)
```text
 docs/design/demo-week.js           | 1317 ++++++++++++++++++++++++++++++++++++
 docs/design/demo-week.json         | 1317 ++++++++++++++++++++++++++++++++++++
 docs/design/screen-to-api-matrix.md|   90 +++
 scripts/generate-demo-week.ts      |  495 ++++++++++++++
 4 files changed, 3219 insertions(+)
```

## Pending
- Pass 023: Static HTML/CSS desktop and phone design prototype under `docs/design/`.
- Pass 024: Prototype walkthrough verification and Phase 7 handoff.
