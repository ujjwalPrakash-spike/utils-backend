# 027 — LangGraph Intent Coordinator, Conversational Memory, and Domain Dispatch

- **Date:** 2026-12-07
- **Repository:** `utils` (branch `feat/10-hagen-sdk-langgraph`)

## What Changed
1. **Intent Classification & Asia/Kolkata Date Boundaries (`src/hagen/hagen-intent.ts`)**
   - Added structured intent classification supporting:
     - `weekly_review_past` ("How was my week?")
     - `weekly_review_current` ("How am I doing this week?")
     - `date_completions` ("What did I finish on Friday?")
     - `readiness_check` ("Am I on track for SSC JE?")
     - `log_completion` ("Finished Soil Mechanics yesterday. The sheet took longer than expected.")
     - `simulate_skip` ("What happens if I skip Friday?")
     - `free_day` ("Can I keep Friday free?")
     - `select_proposal_option` ("Take the second option.")
     - `social_person_query` (explicitly naming a person)
     - `clarify_ambiguous`
   - Added `Asia/Kolkata` Monday–Sunday week boundary helpers (`getLastCompletedWeekRange`, `getCurrentWeekRange`, `resolveMentionedDates`).
   - Kept the original wording alongside the interpreted intent so read-only simulations never silently mutate the calendar.

2. **4-Node LangGraph Coordinator (`src/hagen/hagen.graph.ts`)**
   - Upgraded the LangGraph workflow to explicit nodes: `understand → retrieve → dispatch → compose`.

3. **Domain Retrieval, Social Isolation & Undo (`src/hagen/hagen-context.service.ts`, `src/hagen/hagen.service.ts`, `src/hagen/hagen.controller.ts`, `src/hagen/hagen.module.ts`)**
   - Imported `WeeklyReviewModule`, `CeModule`, `PlacementModule`, and `SocialModule` into `HagenModule`.
   - Implemented intent-scoped context retrieval:
     - Missing base plan guard returns `"I don't have a plan for that date yet."` instead of `"You're free."`.
     - Chapter completion matching with title-first disambiguation (`needsClarification` when multiple chapters match), observation recording, revision generation, and `POST /hagen/runs/:id/undo` (`undoRunAction`).
     - Read-only `simulate_skip` forecast without creating an approval proposal.
     - `select_proposal_option` resolves the prior proposal via `parentRunId`, checks `factRevision` freshness (recalculating if stale), and returns `selectedOptionPreview` requiring explicit approval.
     - Social journals remain isolated unless the user explicitly asks about a specific person (`social_person_query`).

## Why
To give Hagen a real LangGraph decision flow grounded in dockstation's domain services, calendar arithmetic, conversational carry-over, and strict social-context isolation.

## Verification
- `npm run build` — passed.
- `POSTGRES_DB=dockstation_test npm run test:e2e -- test/hagen-weekly-review.e2e-spec.ts test/hagen-intents.e2e-spec.ts test/planning.e2e-spec.ts` — 3 suites, 14/14 tests passed (uses mocked Gemini adapter in E2E tests).

## Unverified
- End-to-end UI flow against `dockstation-frontend` (covered in Pass 3 & Pass 4).
