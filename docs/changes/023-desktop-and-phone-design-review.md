# Pass 023 — Desktop and Phone Design Prototype

## Summary
Built a static, credential-free HTML/CSS/JS prototype under `docs/design/` populated from `docs/design/demo-week.js` (captured from the real authenticated API in Pass 022). Implemented the approved visual system (`#F4EEFF`, `#DCD6F7`, `#A6B1E1`, `#424874`, editorial serif headings, engineering & café SVG illustrations) and a built-in viewport switcher (`Desktop`, `Phone 390px`, `Phone 360px`) plus `Privacy`, `Empty State`, and `Sim (normal / retry_wait / stale)` toggles.

## Files Added
- `docs/design/index.html` (added): Static prototype entry point loading `demo-week.js` and `app.js` (works directly over `file://` or HTTP).
- `docs/design/styles.css` (added): Responsive styling with `#F4EEFF`/`#DCD6F7`/`#A6B1E1`/`#424874` tokens, `>= 40px` tap targets, date-agenda calendar cards, and `360px`/`390px` phone layouts.
- `docs/design/app.js` (added): Interactive prototype covering Sign-In, Home ("The Week Ahead"), CE Prep & Revision, Calendar & CE Calendar, Placement Prep, Social Life, and Hagen Briefing & Plan Review.

## Design Decisions
- **Date Agenda over Hourly Grid**: Calendar renders per-date cards in `Asia/Kolkata` showing `purpose` (`study`, `contingency`, `protected_revision`, `unavailable`), `usedUnits`/`capacityUnits`, milestone deadlines, and social items.
- **Phone-First Hierarchy (`360px`/`390px`)**: Next action and EOD deadline sit at the top; detailed scope, audit history, and Base-vs-Current comparisons live inside collapsible `<details>` disclosures.
- **Honest AI & Forecast States**: Hagen's deterministic Weekly Briefing renders before any model output; `[Fake-Adapter Prose]` is explicitly labelled; Placement shows `insufficient_history` when empty.

## Git Diff Stat (Implementation Files)
```text
 docs/design/app.js     | 452 +++++++++++++++++++++++++++++++++++++++++++++++++
 docs/design/index.html |  16 ++
 docs/design/styles.css | 260 ++++++++++++++++++++++++++++
 3 files changed, 728 insertions(+)
```

## Pending
- Pass 024: Walkthrough verification across desktop/phone, contrast/tap-target/privacy/retry checks, and final Phase 7 handoff.
