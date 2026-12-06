# Pass 019 — Durable Retries and Approval

## Summary
Implemented Hagen's durable run acceptance, single-worker bounded-concurrency execution loop with recoverable lease fencing (`lease_token`), 2-second retry scheduling (`HAGEN_RETRY_BASE_MS`, honoring longer provider `retryAfterMs`), credential-pause/resume (`paused_credential`), cancellation, delayed-proposal fact-revision checks, and transactional proposal approval.

## Files Added or Modified
- `src/hagen/hagen.schemas.ts` (added): Zod schemas for `createHagenRun`, `approveHagenProposal`, `createHagenMemory`, and `updateHagenMemory`.
- `src/hagen/hagen.service.ts` (added):
  - `createRun()`: Persists `hagen_runs` (`status = 'queued'`, `lastStep = 'accepted'`) before returning, with `clientRequestId` idempotency.
  - `claimNextEligibleRun()` + `executeClaimedRun()`: Atomic `FOR UPDATE SKIP LOCKED` lease acquisition with monotonic `lease_token` fencing, short DB transactions released before Gemini invocation, reuse of saved `prepared` step on retries, and `chapter_completed` reuse of Phase 3's revision proposal without prompt rewrite.
  - `handleFailureWithFence()`: Schedules `retry_wait` at `max(2000ms, retryAfterMs)` on `transient`/`rate_limit`, pauses on `credential` errors (`paused_credential`), and guards all writes with `WHERE lease_token = ... AND status = 'running'`.
  - `approveProposal()`: Supports `keep_current` dismissal, delegation to `PlanningService.approveProposal()` for `scheduleProposalId`, and transactional application of free-text schedule options with `factRevision` recheck and `idempotencyKey` idempotency.
- `src/hagen/hagen.controller.ts` & `src/hagen/hagen.module.ts` (added): Private endpoints (`POST /hagen/runs`, `GET /hagen/runs/:id`, `POST /hagen/runs/:id/cancel`, `POST /hagen/runs/:id/resume`, `GET /hagen/proposals/:id`, `POST /hagen/proposals/:id/approve`, `POST/GET/PATCH /hagen/memory`).
- `src/app.module.ts` (modified): Registered `HagenModule`.

## Checks & Results
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm test`: Passed (2/2 suites, 4/4 tests).

## Git Diff Stat (Implementation Files)
```text
 src/app.module.ts             |   2 +
 src/hagen/hagen.controller.ts | 106 +++++
 src/hagen/hagen.module.ts     |  23 +
 src/hagen/hagen.schemas.ts    |  48 +++
 src/hagen/hagen.service.ts    | 954 ++++++++++++++++++++++++++++++++++++++++++
 5 files changed, 1133 insertions(+)
```

## Pending
- Pass 020: Full E2E verification of Weekly Review, `"Can I keep Friday free?"`, 2-second retries, worker restart/lease recovery, credential repair, context privacy, and handoff.
