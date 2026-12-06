# Pass 1 — PostgreSQL and Migrations

## Summary
Established the PostgreSQL 17 Docker Compose foundation, Drizzle ORM schema and migration tooling, and initial migrations for `owner_credentials` and `sessions`. Verified container startup, healthcheck, migration execution on both `dockstation` and `dockstation_test`, singleton owner enforcement, and data persistence across a container restart.

## Files Added or Modified
- `.env.example` (added): Environment variable template for PostgreSQL connection, test database name, and application/session settings. Actual secrets are kept in gitignored `.env`.
- `docker-compose.yml` (added): Defines `postgres` service (`postgres:17-alpine`), named volume `dockstation_postgres_data`, `pg_isready` healthcheck, loopback port binding `127.0.0.1:${POSTGRES_PORT:-5432}:5432`, and init script mount.
- `docker/postgres/01-create-test-db.sh` (added): Container init script ensuring the isolated `dockstation_test` database is created alongside `dockstation`.
- `drizzle.config.ts` (added): Drizzle Kit configuration pointing at `src/database/schema.ts` and outputting SQL migrations to `drizzle/`.
- `src/database/schema.ts` (added): Defines `owner_credentials` (singleton `id smallint PRIMARY KEY DEFAULT 1` with `CHECK (id = 1)`) and `sessions` (`id` UUID, unique `token_digest`, `device_label`, `created_at`, `expires_at`, `revoked_at`, `last_seen_at`, plus `expires_at` index).
- `src/database/migrate.ts` (added): Programmatic migration runner supporting an optional target database argument (`dockstation` by default, or `dockstation_test`).
- `drizzle/0000_conscious_apocalypse.sql` & `drizzle/meta/*` (added): Generated initial SQL migration and Drizzle metadata snapshot.
- `package.json` & `package-lock.json` (modified): Added `drizzle-orm`, `pg`, `dotenv`, `drizzle-kit`, `@types/pg`, and `db:generate` / `db:migrate` scripts.

## Configuration & Library Choices
- **Database**: `postgres:17-alpine` with a named volume (`dockstation_postgres_data`) and loopback-only port binding (`127.0.0.1:5432`).
- **ORM & Migrations**: `drizzle-orm` + `pg` + `drizzle-kit`. Generates plain, reviewable SQL migrations, provides typed queries and explicit transaction boundaries, and avoids runtime magic.
- **Singleton Owner Enforcement**: `owner_credentials` uses `id smallint PRIMARY KEY DEFAULT 1` combined with `CHECK (id = 1)`. PostgreSQL rejects any second row or non-1 ID even under concurrent provisioning. An empty `owner_credentials` table represents a valid, locked installation.

## Commands Run & Results
- `npm run db:generate`: Generated `drizzle/0000_conscious_apocalypse.sql`.
- `docker compose up -d --wait`: Started `dockstation-postgres` (`postgres:17-alpine`), became healthy in ~5.2s on `127.0.0.1:5432`.
- `npm run db:migrate`: Applied migrations to `dockstation` (empty/locked).
- `npm run db:migrate -- dockstation_test`: Applied migrations to `dockstation_test`.
- Singleton & persistence verification against `dockstation_test`:
  - `INSERT` with `id = 1` succeeded.
  - `INSERT` with `id = 2` failed with `ERROR: new row for relation "owner_credentials" violates check constraint "owner_credentials_singleton_check"`.
  - `docker compose restart postgres`: Row `(1, test_hash_marker)` remained present after restart; test row was then deleted.
- `npm run build` & `npm run lint`: Build passed; lint passed with 0 errors (1 pre-existing floating-promise warning in `src/main.ts`).

## Git Diff Stat (Implementation Files)
```text
 .env.example                          |    14 +
 docker-compose.yml                    |    26 +
 docker/postgres/01-create-test-db.sh  |     7 +
 drizzle.config.ts                     |    24 +
 drizzle/0000_conscious_apocalypse.sql |    20 +
 drizzle/meta/0000_snapshot.json       |   146 +
 drizzle/meta/_journal.json            |    13 +
 package-lock.json                     | 11169 ++++++++++++++++++--------------
 package.json                          |     9 +-
 src/database/migrate.ts               |    61 +
 src/database/schema.ts                |    54 +
 11 files changed, 6853 insertions(+), 4690 deletions(-)
```

## Pending
- Pass 2: Single-owner authentication, global guard, cookies/CSRF/throttling, and CLI provisioning/reset commands.
- Pass 3: End-to-end verification and handoff.
