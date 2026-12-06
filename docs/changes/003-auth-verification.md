# Pass 3 — Verification and Handoff

## Summary
Verified the single-owner authentication system end-to-end against isolated `dockstation_test` PostgreSQL. All build, lint, migration, unit test, and E2E test checks passed.

## Files Added or Modified
- `test/app.e2e-spec.ts` (modified): Updated starter route E2E test to verify `GET /` is protected by default and returns `401` for anonymous requests, targeting `dockstation_test`.
- `test/auth.e2e-spec.ts` (added): End-to-end test suite exercising real HTTP entry points against `dockstation_test`:
  - Locked/unprovisioned installation (`401` on `POST /auth/login`, `GET /auth/me`, `GET /`, zero sessions created).
  - Concurrent provisioning enforcement (`OwnerAlreadyProvisionedError` on second attempt, 1 row in `owner_credentials`).
  - Incorrect password rejection (`401`, no session/cookie) and valid login opening `GET /auth/me` and `GET /` with `HttpOnly` + `SameSite=Lax` cookie.
  - Two-device isolation (laptop and phone sessions; logging out laptop invalidates laptop cookie while phone stays signed in).
  - Atomic password reset revoking all active sessions and rejecting the old password while accepting the new one.
  - Disallowed cross-origin mutation rejection (`403` on `Origin: https://evil.example`).
  - Session expiry rejection (`401` when `expires_at` is in the past).
  - Session persistence across Nest application restart (`app.close()` + fresh `createTestApp()`).
  - Login throttling (`429 Too Many Requests` after exceeding `LOGIN_THROTTLE_LIMIT`).
- `test/jest-e2e.json` (modified): Configured `transformIgnorePatterns` so `ts-jest` transforms `@nestjs/config`.

## Commands Run & Results
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm run db:migrate`: Applied migrations to `dockstation`.
- `npm run db:migrate -- dockstation_test`: Applied migrations to `dockstation_test`.
- `npm test`: Passed (1/1 suites, 1/1 tests).
- `npm run test:e2e`: Passed (2/2 suites, 9/9 tests against `dockstation_test`).

## Git Diff Stat (Implementation Files)
```text
 test/app.e2e-spec.ts  |  14 +--
 test/auth.e2e-spec.ts | 288 ++++++++++++++++++++++++++++++++++++++++++++++++++
 test/jest-e2e.json    |   5 +-
 3 files changed, 300 insertions(+), 7 deletions(-)
```

## Operator Runbook
```bash
# 1. Start PostgreSQL
docker compose up -d --wait

# 2. Apply migrations
npm run db:migrate

# 3. Provision your owner password (interactive hidden prompt)
npm run owner:provision

# 4. Start NestJS locally
npm run start:dev

# 5. Run checks
npm run build
npm run lint
npm test
npm run test:e2e
```

## Pending
- None for Milestone 1 (single-owner authentication). Branch `feat/01-owner-auth` is ready for review before merging into `main`.
