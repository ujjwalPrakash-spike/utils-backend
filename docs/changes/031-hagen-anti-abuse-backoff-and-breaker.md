# 031 — Anti-Abuse Backoff, Max Retry Cap & Rate-Limit Cooldown

- **Date:** 2026-12-12
- **Repository:** `utils` (branch `feat/10-hagen-sdk-langgraph`)

## What Changed
1. **Exponential Backoff, Max Attempts & Cooldown (`src/hagen/hagen.service.ts`)**
   - Replaced flat 2s retry delays with exponential backoff (`baseMs * 2^(attemptCount - 1)`, capped at `60s`, honoring larger provider `Retry-After` values).
   - Added a hard `maxRetryAttempts = 5` cap so failed transient/rate-limit runs stop cleanly as `failed` instead of looping indefinitely.
   - Added an in-memory `providerCooldownUntilMs` circuit breaker on `429 rate_limit` (`>= 15s`) so queued runs pause instead of piling onto a rate-limited key.
2. **Safe Single-Fallback Guard (`src/hagen/gemini.adapter.ts`)**
   - Limited fallback to at most one alternate model on `503`/`404` and stopped immediately on `429 rate_limit` or `401`/`403` `credential` errors so rate-limited requests never multiply across fallback models.

## Verification
- `npm run build` and `POSTGRES_DB=dockstation_test npm run test:e2e -- test/hagen-intents.e2e-spec.ts test/hagen-weekly-review.e2e-spec.ts`.
- Deployed via `dockstation update` and verified live against `http://127.0.0.1:43170`.
