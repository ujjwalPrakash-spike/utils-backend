import 'dotenv/config';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DatabaseService } from '../src/database/database.service';
import { getDbOptionsFromEnv, runMigrations } from '../src/database/migrate';
import {
  changeEvents,
  dsaAttempts,
  dsaProblems,
  dsaSessions,
  dsaSheets,
  goals,
  ownerCredentials,
  people,
  planVersions,
  sessions,
  socialEntries,
  socialPlans,
} from '../src/database/schema';
import { assertTestDatabase, resolveTestDatabaseName } from './test-db.helper';

const TEST_DB = resolveTestDatabaseName();
process.env.POSTGRES_DB = TEST_DB;
process.env.NODE_ENV = 'test';

const OWNER_PASSWORD = 'dockstation-phase4-pass-015';

async function createTestApp(): Promise<INestApplication<App>> {
  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleFixture.createNestApplication();
  app.use(helmet());
  app.use(cookieParser());
  await app.init();
  return app;
}

describe('Placement Prep and Social Life (e2e)', () => {
  let app: INestApplication<App>;
  let database: DatabaseService;
  let authCookie: string;

  beforeAll(async () => {
    await runMigrations(getDbOptionsFromEnv(TEST_DB));
  });

  beforeEach(async () => {
    assertTestDatabase(process.env.POSTGRES_DB);
    app = await createTestApp();
    database = app.get(DatabaseService);
    const authService = app.get(AuthService);

    await database.db.delete(socialPlans);
    await database.db.delete(socialEntries);
    await database.db.delete(people);
    await database.db.delete(dsaAttempts);
    await database.db.delete(dsaSessions);
    await database.db.delete(dsaProblems);
    await database.db.delete(dsaSheets);
    await database.db.delete(changeEvents);
    await database.db.delete(planVersions);
    await database.db.delete(goals);
    await database.db.delete(sessions);
    await database.db.delete(ownerCredentials);

    await authService.provisionOwner(OWNER_PASSWORD);
    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ password: OWNER_PASSWORD })
      .expect(200);
    authCookie = (loginRes.headers['set-cookie'] as string[])[0].split(';')[0];

    // Seed Base Plan with placement DBMS companion milestone and Dec 12-14 capacities
    await request(app.getHttpServer())
      .post('/plans/base')
      .set('Cookie', authCookie)
      .send({
        approvalReason: 'Phase 4 Base Plan',
        goals: [
          {
            workspace: 'placement',
            title: 'Placement Readiness',
            outcome: 'dsa_4m',
            targetDate: '2027-02-01',
            isProtected: false,
          },
        ],
        milestones: [
          {
            code: 'DBMS-CORE',
            title: 'DBMS Core Revision',
            goalIndex: 0,
            kind: 'study',
            startDate: '2026-12-12',
            dueDate: '2026-12-14',
            estimateDays: 1,
            policy: 'movable',
          },
        ],
        dependencies: [],
        capacities: [
          { date: '2026-12-12', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-13', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-14', capacityUnits: 1, purpose: 'study' },
        ],
      })
      .expect(201);
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }
  });

  it('rejects anonymous callers and sets Cache-Control: no-store on placement & social endpoints', async () => {
    await request(app.getHttpServer()).get('/placement/summary').expect(401);
    await request(app.getHttpServer()).get('/social/people').expect(401);
    await request(app.getHttpServer()).get('/social/home').expect(401);

    const authed = await request(app.getHttpServer())
      .get('/social/home')
      .set('Cookie', authCookie)
      .expect(200);
    expect(authed.headers['cache-control']).toBe('no-store');
  });

  it('proves Placement burst, idempotency, attempt correction, import dedupe, quiet-week 4-month forecast, and unknown new-user forecast', async () => {
    // 1. Load 10-problem Striver fixture sheet (P1..P4 solved initially; P1 flagged for revisit)
    const sheetRes = await request(app.getHttpServer())
      .post('/placement/sheets')
      .set('Cookie', authCookie)
      .send({
        code: 'striver-fixture-1',
        title: 'Striver Sheet (Test Fixture)',
        sourceLabel: 'Striver Sheet (Test Fixture)',
        isFixture: true,
        startDate: '2026-12-01',
        targetDate: '2027-04-01',
        problems: Array.from({ length: 10 }, (_, idx) => ({
          problemCode: `STR-${idx + 1}`,
          section: 'Arrays',
          position: idx + 1,
          title: `Problem ${idx + 1}`,
          sourceUrl: `https://example.com/striver/${idx + 1}`,
          flaggedForRevisit: idx === 0,
        })),
      })
      .expect(201);
    const sheetId = (sheetRes.body as { sheet: { id: string } }).sheet.id;

    // New user with 0 solves gets unknown finish date (no invented finish date)
    const newUserSummary = await request(app.getHttpServer())
      .get(`/placement/summary?sheetId=${sheetId}&asOf=2026-12-02`)
      .set('Cookie', authCookie)
      .expect(200);
    expect(
      newUserSummary.body as {
        forecastStatus: string;
        estimatedFinishDate: string | null;
      },
    ).toMatchObject({
      forecastStatus: 'insufficient_history',
      estimatedFinishDate: null,
    });

    // Seed 4 initial unique solves (STR-1..STR-4)
    await request(app.getHttpServer())
      .post('/placement/sessions')
      .set('Cookie', authCookie)
      .send({
        sheetId,
        actualDate: '2026-12-05',
        clientRequestId: 'dsa-seed-4',
        attempts: [
          { problemCode: 'STR-1', outcome: 'solved_with_help' },
          { problemCode: 'STR-2', outcome: 'solved_independently' },
          { problemCode: 'STR-3', outcome: 'solved_independently' },
          { problemCode: 'STR-4', outcome: 'solved_independently' },
        ],
      })
      .expect(200);

    // Burst: 2 new solves (STR-5, STR-6), 1 flagged revisit (STR-1), 1 attempted (STR-7)
    const burstPayload = {
      sheetId,
      actualDate: '2026-12-10',
      clientRequestId: 'dsa-burst-1',
      attempts: [
        { problemCode: 'STR-5', outcome: 'solved_independently' },
        { problemCode: 'STR-6', outcome: 'solved_with_help' },
        {
          problemCode: 'STR-1',
          outcome: 'solved_independently',
          isRevisit: true,
        },
        { problemCode: 'STR-7', outcome: 'attempted' },
      ],
    };

    const burstRes = await request(app.getHttpServer())
      .post('/placement/sessions')
      .set('Cookie', authCookie)
      .send(burstPayload)
      .expect(200);
    const burstBody = burstRes.body as {
      idempotent: boolean;
      attempts: Array<{ id: string; outcome: string }>;
      summary: {
        uniqueSolvedCount: number;
        qualifyingRevisitCount: number;
        totalAttemptsCount: number;
        nextCompanionMilestone: { code: string } | null;
      };
    };
    expect(burstBody.idempotent).toBe(false);
    expect(burstBody.summary.uniqueSolvedCount).toBe(6);
    expect(burstBody.summary.qualifyingRevisitCount).toBe(1);
    expect(burstBody.summary.totalAttemptsCount).toBe(8);
    expect(burstBody.summary.nextCompanionMilestone?.code).toBe('DBMS-CORE');

    // Retry identical burst -> unchanged totals
    const retryRes = await request(app.getHttpServer())
      .post('/placement/sessions')
      .set('Cookie', authCookie)
      .send(burstPayload)
      .expect(200);
    expect((retryRes.body as { idempotent: boolean }).idempotent).toBe(true);

    // Correct STR-5 attempt to 'attempted' -> 5 unique solves
    const str5AttemptId = burstBody.attempts[0].id;
    const corrRes = await request(app.getHttpServer())
      .patch(`/placement/attempts/${str5AttemptId}`)
      .set('Cookie', authCookie)
      .send({ outcome: 'attempted', note: 'Needed editorial' })
      .expect(200);
    expect(
      (corrRes.body as { summary: { uniqueSolvedCount: number } }).summary
        .uniqueSolvedCount,
    ).toBe(5);

    // Import deduplication + manual matching
    const importRes = await request(app.getHttpServer())
      .post('/placement/imports')
      .set('Cookie', authCookie)
      .send({
        sheetId,
        items: [
          {
            problemCode: 'STR-5',
            actualDate: '2026-12-10',
            outcome: 'attempted',
            importSource: 'leetcode',
            externalRef: 'lc-5',
            matchExistingAttemptId: str5AttemptId,
          },
          {
            problemCode: 'STR-8',
            actualDate: '2026-12-11',
            outcome: 'solved_independently',
            importSource: 'leetcode',
            externalRef: 'lc-8',
          },
          {
            problemCode: 'STR-8',
            actualDate: '2026-12-11',
            outcome: 'solved_independently',
            importSource: 'leetcode',
            externalRef: 'lc-8',
          },
        ],
      })
      .expect(200);
    expect(importRes.body).toMatchObject({
      importedCount: 1,
      deduplicatedCount: 1,
      matchedCount: 1,
    });

    // 2. Forecast test: 50 problems, 20 solved across 4 weeks (including a quiet week), 30 remaining, 5 weeks until target
    const forecastSheet = (
      await request(app.getHttpServer())
        .post('/placement/sheets')
        .set('Cookie', authCookie)
        .send({
          code: 'striver-forecast-50',
          title: 'Striver 50 Forecast Fixture',
          isFixture: true,
          startDate: '2026-12-01',
          targetDate: '2027-02-01',
          problems: Array.from({ length: 50 }, (_, idx) => ({
            problemCode: `F50-${idx + 1}`,
            section: 'All',
            position: idx + 1,
            title: `F50 Problem ${idx + 1}`,
            sourceUrl: `https://example.com/f50/${idx + 1}`,
          })),
        })
        .expect(201)
    ).body as { sheet: { id: string } };

    // Week 1 (Dec 2): 10 solves; Week 2: quiet week (0 solves); Week 3 (Dec 16): 5 solves; Week 4 (Dec 23): 5 solves = 20 solves in 28 days = 5/week
    await request(app.getHttpServer())
      .post('/placement/sessions')
      .set('Cookie', authCookie)
      .send({
        sheetId: forecastSheet.sheet.id,
        actualDate: '2026-12-02',
        clientRequestId: 'f50-w1',
        attempts: Array.from({ length: 10 }, (_, i) => ({
          problemCode: `F50-${i + 1}`,
          outcome: 'solved_independently',
        })),
      })
      .expect(200);

    await request(app.getHttpServer())
      .post('/placement/sessions')
      .set('Cookie', authCookie)
      .send({
        sheetId: forecastSheet.sheet.id,
        actualDate: '2026-12-16',
        clientRequestId: 'f50-w3',
        attempts: Array.from({ length: 5 }, (_, i) => ({
          problemCode: `F50-${i + 11}`,
          outcome: 'solved_independently',
        })),
      })
      .expect(200);

    await request(app.getHttpServer())
      .post('/placement/sessions')
      .set('Cookie', authCookie)
      .send({
        sheetId: forecastSheet.sheet.id,
        actualDate: '2026-12-23',
        clientRequestId: 'f50-w4',
        attempts: Array.from({ length: 5 }, (_, i) => ({
          problemCode: `F50-${i + 16}`,
          outcome: 'solved_independently',
        })),
      })
      .expect(200);

    const forecastRes = await request(app.getHttpServer())
      .get(
        `/placement/summary?sheetId=${forecastSheet.sheet.id}&asOf=2026-12-28`,
      )
      .set('Cookie', authCookie)
      .expect(200);

    expect(forecastRes.body).toMatchObject({
      uniqueSolvedCount: 20,
      remainingProblems: 30,
      recentPacePerWeek: 5,
      requiredPacePerWeek: 6,
      estimatedWeeksToFinish: 6,
      forecastStatus: 'projected',
    });
  });

  it('proves Social transactional interaction, cross-person rollback, calendar sync, moving/cancelling, archiving, privacy mode, and restart persistence', async () => {
    const rhea = (
      await request(app.getHttpServer())
        .post('/social/people')
        .set('Cookie', authCookie)
        .send({ name: 'Rhea', stage: 'close', rating: 5, pinnedToHome: true })
        .expect(201)
    ).body as { id: string };

    const isha = (
      await request(app.getHttpServer())
        .post('/social/people')
        .set('Cookie', authCookie)
        .send({ name: 'Isha' })
        .expect(201)
    ).body as { id: string };

    const rheaBook = (
      await request(app.getHttpServer())
        .post('/social/plans')
        .set('Cookie', authCookie)
        .send({
          personId: rhea.id,
          kind: 'promise',
          scheduledDate: '2026-12-12',
          description: 'Send the book',
        })
        .expect(201)
    ).body as { id: string };

    await request(app.getHttpServer())
      .post('/social/plans')
      .set('Cookie', authCookie)
      .send({
        personId: isha.id,
        kind: 'tentative',
        scheduledDate: '2026-12-13',
        description: 'Sunday walk',
      })
      .expect(201);

    // Cross-person rollback: Isha trying to complete Rhea's follow-up fails 400 and saves no journal
    await request(app.getHttpServer())
      .post('/social/interactions')
      .set('Cookie', authCookie)
      .send({
        personId: isha.id,
        actualDate: '2026-12-12',
        experience: 'Should roll back',
        completePlanId: rheaBook.id,
        clientRequestId: 'soc-cross-fail',
      })
      .expect(400);

    const ishaDetailAfterFail = await request(app.getHttpServer())
      .get(`/social/people/${isha.id}`)
      .set('Cookie', authCookie)
      .expect(200);
    expect(
      (ishaDetailAfterFail.body as { entries: unknown[] }).entries,
    ).toHaveLength(0);

    // One save for Rhea: record "Sent the book", complete follow-up, confirm Sunday lunch
    const interactionPayload = {
      personId: rhea.id,
      actualDate: '2026-12-12',
      experience: 'Sent the book',
      privateReflection: 'Keep private reflection out of logs',
      completePlanId: rheaBook.id,
      newPlan: {
        kind: 'confirmed',
        scheduledDate: '2026-12-13',
        description: 'Sunday lunch',
      },
      clientRequestId: 'soc-rhea-1',
    };

    const interRes = await request(app.getHttpServer())
      .post('/social/interactions')
      .set('Cookie', authCookie)
      .send(interactionPayload)
      .expect(200);
    const lunchPlanId = (interRes.body as { createdPlan: { id: string } })
      .createdPlan.id;

    // Retry identical interaction -> idempotent
    const interRetry = await request(app.getHttpServer())
      .post('/social/interactions')
      .set('Cookie', authCookie)
      .send(interactionPayload)
      .expect(200);
    expect((interRetry.body as { idempotent: boolean }).idempotent).toBe(true);

    // People-by-week: Rhea dueFollowUpCount is 0; Isha's tentative walk stays on Isha's row
    const pbw = await request(app.getHttpServer())
      .get('/social/people-by-week?from=2026-12-12&to=2026-12-14')
      .set('Cookie', authCookie)
      .expect(200);
    const pbwPeople = (
      pbw.body as {
        people: Array<{
          personId: string;
          dueFollowUpCount: number;
          days: Array<{ date: string; items: Array<{ description: string }> }>;
        }>;
      }
    ).people;
    expect(
      pbwPeople.find((p) => p.personId === rhea.id)?.dueFollowUpCount,
    ).toBe(0);
    expect(
      pbwPeople.find((p) => p.personId === isha.id)?.days[0].items[0]
        .description,
    ).toBe('Sunday walk');

    // Overall calendar shows Sunday lunch once and study capacity remains unchanged
    const cal13 = await request(app.getHttpServer())
      .get('/calendar?from=2026-12-13&to=2026-12-13')
      .set('Cookie', authCookie)
      .expect(200);
    const day13 = (
      cal13.body as {
        days: Array<{
          usedUnits: number;
          remainingUnits: number;
          socialItems: Array<{ planId: string; description: string }>;
        }>;
      }
    ).days[0];
    expect(day13.socialItems).toHaveLength(1);
    expect(day13.socialItems[0].description).toBe('Sunday lunch');
    expect(day13.usedUnits).toBe(0);
    expect(day13.remainingUnits).toBe(1);

    // Privacy mode redacts names and descriptions
    const privCal = await request(app.getHttpServer())
      .get('/calendar?from=2026-12-13&to=2026-12-13&privacy=true')
      .set('Cookie', authCookie)
      .expect(200);
    expect(
      (
        privCal.body as {
          days: Array<{
            socialItems: Array<{ personName: string; description: string }>;
          }>;
        }
      ).days[0].socialItems[0],
    ).toMatchObject({
      personName: 'Private Contact',
      description: '[Redacted]',
    });

    // Move Sunday lunch to Dec 14 -> updates same record
    await request(app.getHttpServer())
      .patch(`/social/plans/${lunchPlanId}`)
      .set('Cookie', authCookie)
      .send({ scheduledDate: '2026-12-14' })
      .expect(200);

    const cal13Moved = await request(app.getHttpServer())
      .get('/calendar?from=2026-12-13&to=2026-12-14')
      .set('Cookie', authCookie)
      .expect(200);
    const movedDays = (
      cal13Moved.body as {
        days: Array<{ date: string; socialItems: unknown[] }>;
      }
    ).days;
    expect(movedDays[0].socialItems).toHaveLength(0);
    expect(movedDays[1].socialItems).toHaveLength(1);

    // Archive Rhea -> journal still readable via /social/people/:id
    await request(app.getHttpServer())
      .patch(`/social/people/${rhea.id}`)
      .set('Cookie', authCookie)
      .send({ archived: true })
      .expect(200);

    // Restart app -> archived journal & moved plan persist
    await app.close();
    app = await createTestApp();
    const afterRestartRhea = await request(app.getHttpServer())
      .get(`/social/people/${rhea.id}`)
      .set('Cookie', authCookie)
      .expect(200);
    expect(
      (afterRestartRhea.body as { entries: Array<{ experience: string }> })
        .entries[0].experience,
    ).toBe('Sent the book');
  });

  it('excludes future attempts from asOfDate, ignores pre-window re-solves in recent pace, reports no_recent_solves when window is empty, and filters social items out of workspace=ce', async () => {
    const sheetRes = await request(app.getHttpServer())
      .post('/placement/sheets')
      .set('Cookie', authCookie)
      .send({
        code: 'striver-p16',
        title: 'Striver P16',
        isFixture: true,
        startDate: '2026-11-01',
        targetDate: '2027-03-01',
        problems: Array.from({ length: 5 }, (_, idx) => ({
          problemCode: `P16-${idx + 1}`,
          section: 'Arrays',
          position: idx + 1,
          title: `P16 ${idx + 1}`,
          sourceUrl: `https://example.com/p16/${idx + 1}`,
        })),
      })
      .expect(201);
    const sheetId = (sheetRes.body as { sheet: { id: string } }).sheet.id;

    // Historical solve on Nov 10 (before 28-day window for asOf=2026-12-20)
    await request(app.getHttpServer())
      .post('/placement/sessions')
      .set('Cookie', authCookie)
      .send({
        sheetId,
        actualDate: '2026-11-10',
        clientRequestId: 'p16-hist',
        attempts: [{ problemCode: 'P16-1', outcome: 'solved_independently' }],
      })
      .expect(200);

    // Re-solve P16-1 inside the window (Dec 10) + future solve on Dec 25
    await request(app.getHttpServer())
      .post('/placement/sessions')
      .set('Cookie', authCookie)
      .send({
        sheetId,
        actualDate: '2026-12-10',
        clientRequestId: 'p16-resovle',
        attempts: [
          {
            problemCode: 'P16-1',
            outcome: 'solved_independently',
            isRevisit: true,
          },
        ],
      })
      .expect(200);

    await request(app.getHttpServer())
      .post('/placement/sessions')
      .set('Cookie', authCookie)
      .send({
        sheetId,
        actualDate: '2026-12-25',
        clientRequestId: 'p16-future',
        attempts: [{ problemCode: 'P16-2', outcome: 'solved_independently' }],
      })
      .expect(200);

    const summary = await request(app.getHttpServer())
      .get(`/placement/summary?sheetId=${sheetId}&asOf=2026-12-20`)
      .set('Cookie', authCookie)
      .expect(200);
    expect(summary.body).toMatchObject({
      uniqueSolvedCount: 1,
      recentPacePerWeek: 0,
      estimatedFinishDate: null,
      forecastStatus: 'no_recent_solves',
    });

    // Confirmed social plan appears on overall calendar, excluded from workspace=ce
    const rhea = (
      await request(app.getHttpServer())
        .post('/social/people')
        .set('Cookie', authCookie)
        .send({ name: 'Rhea' })
        .expect(201)
    ).body as { id: string };
    await request(app.getHttpServer())
      .post('/social/plans')
      .set('Cookie', authCookie)
      .send({
        personId: rhea.id,
        kind: 'confirmed',
        scheduledDate: '2026-12-13',
        description: 'Coffee',
      })
      .expect(201);

    const ceCal = await request(app.getHttpServer())
      .get('/calendar?from=2026-12-13&to=2026-12-13&workspace=ce&privacy=true')
      .set('Cookie', authCookie)
      .expect(200);
    expect(
      (ceCal.body as { days: Array<{ socialItems: unknown[] }> }).days[0]
        .socialItems,
    ).toHaveLength(0);
  });

  it('GET /placement/sheets returns [] when empty and lists sheets once created', async () => {
    const emptyRes = await request(app.getHttpServer())
      .get('/placement/sheets')
      .set('Cookie', authCookie)
      .expect(200);
    expect((emptyRes.body as { sheets: unknown[] }).sheets).toEqual([]);

    const created = (
      await request(app.getHttpServer())
        .post('/placement/sheets')
        .set('Cookie', authCookie)
        .send({
          code: 'STRIVER-LIST-TEST',
          title: 'Striver List Test',
          sourceLabel: 'Test Fixture',
          isFixture: true,
          startDate: '2026-12-01',
          targetDate: '2027-04-01',
          problems: [
            {
              problemCode: 'DSA-01',
              section: 'Arrays',
              position: 1,
              title: 'Two Sum',
              sourceUrl: 'https://example.com/dsa-01',
            },
          ],
        })
        .expect(201)
    ).body as { sheet: { id: string; code: string } };

    const listRes = await request(app.getHttpServer())
      .get('/placement/sheets')
      .set('Cookie', authCookie)
      .expect(200);
    expect((listRes.body as { sheets: Array<{ id: string }> }).sheets).toEqual([
      expect.objectContaining({ id: created.sheet.id, code: 'STRIVER-LIST-TEST' }),
    ]);
  });
});
