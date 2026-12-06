# Pass 2 — Single-Owner Authentication

## Summary
Implemented single-owner password authentication with Argon2id hashing, opaque expiring device sessions stored as SHA-256 digests in PostgreSQL, global default-private `AuthGuard`, `POST /auth/login`, `GET /auth/me`, `POST /auth/logout`, HttpOnly/SameSite cookies, CSRF origin validation for state-changing requests, login throttling, startup config validation, and hidden-prompt local CLI commands for provisioning and resetting the owner password.

## Files Added or Modified
- `src/config/env.schema.ts` & `src/config/app-config.service.ts` (added): Zod-based startup environment validation and typed configuration accessor.
- `src/database/database.service.ts` & `src/database/database.module.ts` (added): Global NestJS module managing the `pg.Pool` and Drizzle ORM instance with clean shutdown.
- `src/auth/auth.constants.ts` (added): Auth constants (`IS_PUBLIC_KEY`, `OWNER_SINGLETON_ID`, `MIN_PASSWORD_LENGTH`, `DEVICE_LABEL_MAX_LENGTH`).
- `src/auth/decorators/public.decorator.ts` & `src/auth/decorators/current-session.decorator.ts` (added): `@Public()` metadata decorator and `@CurrentSession()` parameter decorator.
- `src/auth/password.service.ts` (added): Password policy enforcement (12+ chars) and Argon2id hashing/verification via `argon2`.
- `src/auth/auth.repository.ts` (added): Drizzle persistence for singleton owner provisioning (`onConflictDoNothing`), atomic password reset + all-session revocation transaction, and session creation/lookup/touch/revocation.
- `src/auth/auth.service.ts` (added): Authentication business logic, opaque 32-byte token generation, SHA-256 token digesting, and shared credential provisioning/reset methods.
- `src/auth/guards/auth.guard.ts` (added): Global `CanActivate` guard rejecting anonymous requests with `401` unless `@Public()` is set.
- `src/auth/middleware/csrf.middleware.ts` (added): Rejects state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) whose `Origin` or `Referer` origin is not in `ALLOWED_ORIGINS` with `403`.
- `src/auth/auth.controller.ts` & `src/auth/auth.module.ts` (added): Thin HTTP controller for `POST /auth/login` (`@Public()`, `@UseGuards(ThrottlerGuard)`), `GET /auth/me`, and `POST /auth/logout`.
- `src/cli/hidden-prompt.ts`, `src/cli/provision-owner.ts`, `src/cli/reset-owner.ts` (added): Local interactive CLI commands (`owner:provision`, `owner:reset`) using hidden terminal input and reusing `AuthService`.
- `src/app.module.ts` (modified): Registered `ConfigModule`, `ThrottlerModule`, `DatabaseModule`, `AuthModule`, global `APP_GUARD` (`AuthGuard`), and `CsrfMiddleware`. Starter route `GET /` remains undecorated and is now protected by default.
- `src/main.ts` (modified): Added `helmet()`, `cookieParser()`, shutdown hooks, and `AppConfigService` port binding.
- `.env.example`, `package.json`, `package-lock.json` (modified): Added `argon2`, `@nestjs/config`, `@nestjs/throttler`, `cookie-parser`, `helmet`, `zod`, `@types/cookie-parser`, throttle env placeholders, and `owner:provision` / `owner:reset` scripts.

## Configuration & Library Choices
- **`argon2`**: Argon2id (`memoryCost: 65536`, `timeCost: 3`, `parallelism: 1`).
- **`@nestjs/config` + `zod`**: Fail-fast startup validation of all required environment variables.
- **`@nestjs/throttler`**: Rate-limits `POST /auth/login` (`LOGIN_THROTTLE_LIMIT` / `LOGIN_THROTTLE_TTL_MS`).
- **`cookie-parser` + `helmet`**: HttpOnly, `SameSite=Lax`, `Secure` (in production) session cookies and standard HTTP security headers.

## Commands Run & Results
- `npm run build`: Passed.
- `npm run lint`: Passed with 0 errors and 0 warnings.
- `npm test`: Passed (`src/app.controller.spec.ts`, 1/1 tests).

## Git Diff Stat (Implementation Files)
```text
 .env.example                                     |   2 +
 package-lock.json                                | 223 ++++++++++++++++++++++-
 package.json                                     |  13 +-
 src/app.module.ts                                |  43 ++++-
 src/auth/auth.constants.ts                       |   4 +
 src/auth/auth.controller.ts                      | 102 +++++++++++
 src/auth/auth.module.ts                          |  20 ++
 src/auth/auth.repository.ts                      | 138 ++++++++++++++
 src/auth/auth.service.ts                         |  96 ++++++++++
 src/auth/decorators/current-session.decorator.ts |  17 ++
 src/auth/decorators/public.decorator.ts          |   4 +
 src/auth/guards/auth.guard.ts                    |  46 +++++
 src/auth/middleware/csrf.middleware.ts           |  42 +++++
 src/auth/password.service.ts                     |  35 ++++
 src/cli/hidden-prompt.ts                         |  57 ++++++
 src/cli/provision-owner.ts                       |  37 ++++
 src/cli/reset-owner.ts                           |  40 ++++
 src/config/app-config.service.ts                 |  63 +++++++
 src/config/env.schema.ts                         |  34 ++++
 src/database/database.module.ts                  |  10 +
 src/database/database.service.ts                 |  29 +++
 src/main.ts                                      |  19 +-
 22 files changed, 1058 insertions(+), 16 deletions(-)
```

## Pending
- Pass 3: End-to-end verification against isolated `dockstation_test` PostgreSQL and final handoff.
