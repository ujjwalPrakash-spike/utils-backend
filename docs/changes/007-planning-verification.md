# Pass 007 — Prove the Cascade and Handoff

## Summary
Proved the Dec 2026 A→B→C→D cascade fixture and all scheduling/concurrency invariants end-to-end through the real HTTP API against isolated `dockstation_test` PostgreSQL. Fixed a competing-approval lock edge case discovered during concurrent E2E testing (`404` → `409 Conflict` when a competing approval flips `is_current` to `false` under `READ COMMITTED`) and serialized E2E test suites via `--runInBand`.

## Files Added or Modified
- `test/planning.e2e-spec.ts` (added): Full HTTP E2E verification suite against `dockstation_test` covering:
  - Anonymous `401` rejection across all planning endpoints and `Cache-Control: no-store` headers.
  - Dec 2026 cascade (`A` due `2026-12-08`, finishes EOD `2026-12-09`; `B` moves `2026-12-09..12` → `2026-12-10..13`; `C` moves `2026-12-13..14` → `2026-12-14..15`; `D` stays `2026-12-16`; `1` contingency buffer day `2026-12-15` consumed).
  - Pre-approval calendar isolation, post-approval calendar update, immutable Base Plan comparison, and persistence across NestJS restart.
  - Half-day (`0.5`) DSA batch co-scheduling without double-counting capacity, partial chapter progress (`1.5` remaining), duplicate logging idempotency & `409` conflict, stale preview (`409`) on changed estimate/availability, competing approvals (`[200, 409]` with single `is_current` head), and infeasible fixed baseline (`422`).
- `src/planning/planning.service.ts` (modified): Locked `proposal.basePlanVersionId` (`FOR UPDATE`) in `approveProposal()` so competing approvals return `409 Conflict` rather than `404` when `is_current` flips concurrently.
- `package.json` (modified): Added `--runInBand` to `test:e2e` so DB-backed E2E suites do not race on `dockstation_test`.

## Observed Before/After Dates (Dec 2026 Fixture)
| Milestone | Base Plan (Immutable) | Current Plan (After Approval) |
|---|---|---|
| A | `2026-12-07` .. `2026-12-08` | `2026-12-07` .. `2026-12-09` (completed EOD 9 Dec) |
| B | `2026-12-09` .. `2026-12-12` | `2026-12-10` .. `2026-12-13` |
| C | `2026-12-13` .. `2026-12-14` | `2026-12-14` .. `2026-12-15` (consumes `2026-12-15` contingency) |
| D | `2026-12-16` .. `2026-12-16` | `2026-12-16` .. `2026-12-16` |

## Checks & Results
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm test`: Passed (2/2 suites, 4/4 tests).
- `npm run test:e2e`: Passed (3/3 suites, 16/16 tests against `dockstation_test`).

## Git Diff Stat (Implementation Files)
```text
 package.json                     |   2 +-
 src/planning/planning.service.ts |  40 ++-
 test/planning.e2e-spec.ts        | 576 +++++++++++++++++++++++++++++++++++++++
 3 files changed, 606 insertions(+), 12 deletions(-)
```

## Operator Walkthrough
```bash
# 1. Start PostgreSQL & apply migrations (dev + test)
docker compose up -d --wait
npm run db:migrate
npm run db:migrate -- dockstation_test

# 2. Provision owner password & start NestJS
npm run owner:provision
npm run start:dev

# 3. Run full verification suite
npm run build
npm run lint
npm test
npm run test:e2e
```

## Pending
- None for Phase 2 (Planning Engine and Calendar). Branch `feat/02-planning-engine` is ready for review.
