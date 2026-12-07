# 030 — Two-Tier LLM Intent Router, Chapter Reordering & General Advice

- **Date:** 2026-12-07
- **Repository:** `utils` (branch `feat/10-hagen-sdk-langgraph`)

## What Changed
1. **Two-Tier `understand` Node (`src/hagen/hagen-context.service.ts`, `src/hagen/hagen-intent.ts`)**
   - Kept `classifyHagenIntentDeterministic()` as the fast path for unambiguous commands.
   - Added `routeWithLlmFallback()` using `SdkGeminiAdapter.generateJson()` (`@google/genai`, `gemini-3.5-flash-lite`) with strict Zod + `Type.OBJECT` `responseSchema` and a compact safe catalog (`Asia/Kolkata` date, CE chapter codes/subjects/titles, pending proposal presence; social journals excluded).
2. **`reorder_chapters` & `general_advice` Primitives (`src/hagen/hagen-context.service.ts`)**
   - Added `reorder_chapters` (with abbreviation aliases such as `som` → `Strength of Materials` and `dynamics` / `engineering dynamics` → `Engineering Mechanics`), producing a reviewable **Compare schedule options** proposal (`opt_reorder` vs `opt_keep_current`) compatible with `POST /hagen/proposals/:id/approve`.
   - Added `general_advice` retrieving Weekly Review, current CE chapter, Placement summary, and upcoming 14-day Calendar (without social journals) so open-ended questions are answered directly from real data.

## Verification
- `npm run build` and `POSTGRES_DB=dockstation_test npm run test:e2e -- test/hagen-intents.e2e-spec.ts test/hagen-weekly-review.e2e-spec.ts test/ce.e2e-spec.ts test/planning.e2e-spec.ts` — 4 suites, 18/18 passed.
