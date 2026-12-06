# Pass 004 — Review and Correct Phase 1

## Branch & History Verification
- `main` is at `2264ab6` (`setup done`) and does not include Phase 1.
- `feat/01-owner-auth` is at `0352f67` (`2837bfe` → `9d3d578` → `0352f67`) and matches `origin/feat/01-owner-auth`.
- Created `feat/02-planning-engine` from `0352f67` (`feat/01-owner-auth`).

## Confirmed Gaps & Corrections

### 1. Missing `Cache-Control: no-store` on Authenticated Responses
- **Linked report**: `docs/changes/002-single-owner-auth.md`
- **Finding**: `AuthGuard` and `AuthController` did not set `Cache-Control: no-store`, leaving authenticated JSON responses cacheable by intermediaries or browsers.
- **Fix**:
  - Updated `src/auth/guards/auth.guard.ts` to set `Cache-Control: no-store` on every authenticated response (covering `/auth/*` and all future planning endpoints).
  - Added `@Header('Cache-Control', 'no-store')` to `login`, `me`, and `logout` in `src/auth/auth.controller.ts`.

### 2. Race Condition Between Password Verification, Session Creation, and Password Reset
- **Linked report**: `docs/changes/002-single-owner-auth.md`
- **Finding**: `AuthService.login()` verified Argon2id outside a transaction and then called `AuthRepository.createSession()` separately. A concurrent `resetOwnerPassword()` could finish between verification and `createSession()`, leaving a valid session created from the old credential.
- **Fix**:
  - Replaced `AuthRepository.createSession()` with `createSessionIfCredentialUnchanged()` in `src/auth/auth.repository.ts`, running inside a transaction that locks `owner_credentials` (`FOR SHARE`) and verifies `passwordHash` and `updatedAt` still match before inserting the session.
  - Updated `AuthService.login()` in `src/auth/auth.service.ts` to reject with `401 Unauthorized` if the credential changed concurrently.

### 3. Operator Runbook & Test Database Cleanup Guard
- **Linked report**: `docs/changes/003-auth-verification.md`
- **Finding**: The operator runbook omitted `.env` creation (`cp .env.example .env`) and `npm run db:migrate -- dockstation_test` before running `npm run test:e2e`, and E2E test cleanup lacked an explicit guard refusing to clean non-test databases.
- **Fix**:
  - Added `test/test-db.helper.ts` (`resolveTestDatabaseName`, `assertTestDatabase`) requiring `*_test` database names before `DELETE` cleanup in `test/auth.e2e-spec.ts`.
  - Updated fresh-setup runbook below:
    ```bash
    cp .env.example .env   # set POSTGRES_PASSWORD
    docker compose up -d --wait
    npm run db:migrate
    npm run db:migrate -- dockstation_test
    npm run owner:provision
    npm run start:dev
    ```

## Files Changed
- `src/auth/guards/auth.guard.ts` (modified): Sets `Cache-Control: no-store` on authenticated responses.
- `src/auth/auth.controller.ts` (modified): Adds `@Header('Cache-Control', 'no-store')` to auth endpoints.
- `src/auth/auth.repository.ts` (modified): Adds `createSessionIfCredentialUnchanged()` with `FOR SHARE` row lock on `owner_credentials`.
- `src/auth/auth.service.ts` (modified): Uses `createSessionIfCredentialUnchanged()` and rejects stale login attempts.
- `test/test-db.helper.ts` (added): Enforces `*_test` database guard for test cleanup.
- `test/auth.e2e-spec.ts` (modified): Added regression tests for `Cache-Control: no-store`, concurrent login vs. reset, and `assertTestDatabase('dockstation')` rejection.

## Checks & Results
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm test`: Passed (1/1 suites, 1/1 tests).
- `npm run test:e2e`: Passed (2/2 suites, 12/12 tests against `dockstation_test`).

## Git Diff Stat (Implementation Files)
```text
 src/auth/auth.controller.ts   |  4 +++
 src/auth/auth.repository.ts   | 44 ++++++++++++++++++++-------
 src/auth/auth.service.ts      | 17 +++++++----
 src/auth/guards/auth.guard.ts |  3 ++
 test/auth.e2e-spec.ts         | 70 +++++++++++++++++++++++++++++++++++++++++--
 test/test-db.helper.ts        | 13 ++++++++
 6 files changed, 133 insertions(+), 18 deletions(-)
```

## Pending
- Pass 005: Planning schema, migrations, and pure deterministic TypeScript scheduler.
