# 028 — Live E2E Verification Fixes (`SdkGeminiAdapter`, Planning Commit, Proposal Superseding)

- **Date:** 2026-12-07
- **Repository:** `utils` (branch `feat/10-hagen-sdk-langgraph`)

## What Changed
1. **Constrained `responseSchema` & Array/OptionNotes Guard (`src/hagen/gemini.adapter.ts`, `src/hagen/hagen.graph.ts`)**
   - Passed `responseSchema` (`Type.OBJECT` with required `summary` and `recommendation` string fields) in `SdkGeminiAdapter.generateStructured` so `@google/genai` constrained decoding never emits bare strings or arrays.
   - Normalized `optionNotes` in `geminiOutputSchema` when non-object values are returned and added a 1-element object-array unwrap fallback in `generateJson`.
2. **Early Completion Date Guard (`src/planning/planning.service.ts`)**
   - Guarded `commitApprovedPlanVersionInTx` so `startDate` is clamped to `dueDate` if an early completion sets `dueDate < startDate`, preventing `milestone_schedule_dates_check` (`23514`) violations on subsequent plan approvals.
3. **Preserve Parent Proposal on Option Preview (`src/hagen/hagen.service.ts`)**
   - Only superseded `parentRunId` pending proposals when the child run actually produced replacement options (`result.options.length > 0`), preventing `select_proposal_option` (`"Take the first option."`) from superseding the proposal it is previewing.

## Why
Discovered during live end-to-end verification against `@google/genai` (`gemini-3.5-flash-lite`) and PostgreSQL (`dockstation_test`) through the authenticated frontend proxy.

## Verification
- **Mocked E2E (`dockstation_test`):** `npm run build` and `POSTGRES_DB=dockstation_test npm run test:e2e -- test/hagen-weekly-review.e2e-spec.ts test/hagen-intents.e2e-spec.ts test/planning.e2e-spec.ts` — 3 suites, 14/14 tests passed.
- **Live SDK E2E (`dockstation_test` + `gemini-3.5-flash-lite` via `http://127.0.0.1:3002/api` -> `http://127.0.0.1:3006`):** Verified weekly review, delayed-chapter logging, read-only Friday skip simulation, `"Can I keep Friday free?"` proposal, `"Take the first option."` follow-up, and `POST /hagen/proposals/:id/approve` (`v2` -> `v3`).
