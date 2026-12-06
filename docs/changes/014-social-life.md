# Pass 014 — Social Life

## Summary
Implemented the Social Life module (`SocialModule`) with PostgreSQL tables (`people`, `social_entries`, `social_plans`), people management (create, edit, archive, single optional Home pin, manual stage/rating), atomic multi-action interactions (journal entry + optional follow-up completion + optional plan creation with cross-person rollback), people-by-week read model, Home summary, privacy-mode redaction, and overall calendar integration without altering study capacity.

## Files Added or Modified
- `src/database/schema.ts` & `drizzle/0006_panoramic_shaman.sql` (modified/added): Added `people` (partial unique index `people_single_home_pin_idx`), `social_entries`, and `social_plans` (`idea`, `promise`, `waiting_reply`, `tentative`, `confirmed`).
- `src/social/social.schemas.ts` (added): Zod schemas for people, plans, atomic interactions, and people-by-week queries.
- `src/social/social.service.ts` (added): Business logic for people CRUD/archiving, plan updates (move/cancel/confirm/complete), idempotent transactional `logInteraction()` with cross-person ownership validation and redaction of journal text from `change_events`, `getPeopleByWeek()`, and `getHomeSummary()` with privacy mode.
- `src/social/social.controller.ts` & `src/social/social.module.ts` (added): Authenticated endpoints (`POST/PATCH/GET /social/people`, `GET /social/people/:id`, `POST/PATCH /social/plans`, `POST /social/interactions`, `GET /social/people-by-week`, `GET /social/home`).
- `src/planning/planning.schemas.ts`, `src/planning/planning.repository.ts`, `src/planning/planning.service.ts` (modified): Added `socialItems` (confirmed plans & labelled follow-up deadlines) and `privacy` redaction to `GET /calendar` without affecting study capacity (`usedUnits` / `remainingUnits`).
- `src/app.module.ts` (modified): Registered `SocialModule`.

## Checks & Results
- `npm run db:generate`: Generated `drizzle/0006_panoramic_shaman.sql`.
- `npm run db:migrate` & `npm run db:migrate -- dockstation_test`: Applied cleanly to both `dockstation` and `dockstation_test`.
- `npm run build`: Passed.
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm test`: Passed (2/2 suites, 4/4 tests).

## Git Diff Stat (Implementation Files)
```text
 drizzle/0006_panoramic_shaman.sql   |   43 +
 drizzle/meta/0006_snapshot.json     | 2586 +++++++++++++++++++++++++++++++++++
 drizzle/meta/_journal.json          |    7 +
 src/app.module.ts                   |    2 +
 src/database/schema.ts              |   89 ++
 src/planning/planning.repository.ts |   27 +
 src/planning/planning.schemas.ts    |    4 +
 src/planning/planning.service.ts    |   51 +-
 src/social/social.controller.ts     |  105 ++
 src/social/social.module.ts         |   12 +
 src/social/social.schemas.ts        |   78 ++
 src/social/social.service.ts        |  445 ++++++
 12 files changed, 3439 insertions(+), 10 deletions(-)
```

## Pending
- Pass 015: Full E2E verification of Placement Prep and Social Life workflows against `dockstation_test`.
