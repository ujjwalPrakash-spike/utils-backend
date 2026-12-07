# 029 — Calendar-Ordered CE Chapter Selection, Whole-Chapter Resource Formatting & Ordinal Date Ranges

- **Date:** 2026-12-07
- **Repository:** `utils` (branch `feat/10-hagen-sdk-langgraph`, commits `359f905`, `63d4ab1`)

## What Changed
1. **Calendar-Driven Chapter Selection (`src/ce/ce.service.ts`)**
   - Ordered `listChapters()` by earliest `approvedStartDate` on the active approved calendar (`Asia/Kolkata`), then `chapterOrder`.
   - Updated `getHomeReadModel()` to select the active in-progress chapter, or the first uncompleted chapter scheduled on/before today (`Asia/Kolkata`), or the next upcoming chapter flagged with `isUpNext: true` and `approvedStartDate`.
   - Stopped synthesizing `Q1` / `L1` in `computeNextSequentialItem()` for whole-chapter (`targetCount <= 1`) assignments without an explicit bookmark; set zero-log `nextAction` to `'Start chapter'`.
2. **Ordinal Date-Range Resolution (`src/hagen/hagen-intent.ts`)**
   - Extended `resolveMentionedDates()` to parse ordinal date ranges such as `"till 12th"`, `"until 12th"`, and `"from 8th to 12th"` in `Asia/Kolkata`.
3. **JSON Body Limit (`src/main.ts`, commit `e4e2083`)**
   - Raised JSON/urlencoded body limit to `2mb` for base plan (`01-base-plan.json`) and placement sheet imports.

## Verification
- `npm run build` and `POSTGRES_DB=dockstation_test npm run test:e2e -- test/ce.e2e-spec.ts test/hagen-intents.e2e-spec.ts` — 2 suites, 8/8 passed.
