import 'dotenv/config';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { eq } from 'drizzle-orm';
import helmet from 'helmet';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DatabaseService } from '../src/database/database.service';
import { getDbOptionsFromEnv, runMigrations } from '../src/database/migrate';
import {
  changeEvents,
  goals,
  ownerCredentials,
  planVersions,
  progressEntries,
  scheduleProposals,
  sessions,
} from '../src/database/schema';
import { assertTestDatabase, resolveTestDatabaseName } from './test-db.helper';

const TEST_DB = resolveTestDatabaseName();
process.env.POSTGRES_DB = TEST_DB;
process.env.NODE_ENV = 'test';

const OWNER_PASSWORD = 'dockstation-planning-pass-007';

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

function buildDec2026BasePayload() {
  const capacities: Array<{
    date: string;
    capacityUnits: number;
    purpose: 'study' | 'contingency';
  }> = [];
  for (let d = 7; d <= 18; d++) {
    capacities.push({
      date: `2026-12-${String(d).padStart(2, '0')}`,
      capacityUnits: 1,
      purpose: d === 15 ? 'contingency' : 'study',
    });
  }

  return {
    approvalReason: 'Dec 2026 Base Plan',
    goals: [
      {
        workspace: 'ce',
        title: 'Syllabus Finish',
        outcome: 'initial_syllabus',
        targetDate: '2026-12-20',
        isProtected: true,
      },
      {
        workspace: 'ce',
        title: 'GATE / ESE Exam',
        outcome: 'exam_readiness',
        targetDate: '2027-02-15',
        isProtected: true,
      },
    ],
    milestones: [
      {
        code: 'A',
        title: 'Chapter A',
        goalIndex: 0,
        kind: 'study',
        startDate: '2026-12-07',
        dueDate: '2026-12-08',
        estimateDays: 2,
        policy: 'movable',
      },
      {
        code: 'B',
        title: 'Chapter B',
        goalIndex: 0,
        kind: 'study',
        startDate: '2026-12-09',
        dueDate: '2026-12-12',
        estimateDays: 4,
        policy: 'movable',
      },
      {
        code: 'C',
        title: 'Chapter C',
        goalIndex: 0,
        kind: 'study',
        startDate: '2026-12-13',
        dueDate: '2026-12-14',
        estimateDays: 2,
        policy: 'movable',
      },
      {
        code: 'D',
        title: 'Chapter D',
        goalIndex: 0,
        kind: 'study',
        startDate: '2026-12-16',
        dueDate: '2026-12-16',
        estimateDays: 1,
        policy: 'movable',
      },
    ],
    dependencies: [
      { predecessorCode: 'A', successorCode: 'B' },
      { predecessorCode: 'B', successorCode: 'C' },
      { predecessorCode: 'C', successorCode: 'D' },
    ],
    capacities,
  };
}

describe('Planning Engine and Calendar (e2e)', () => {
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

    await database.db.delete(scheduleProposals);
    await database.db.delete(changeEvents);
    await database.db.delete(progressEntries);
    await database.db.delete(planVersions);
    await database.db.delete(goals);
    await database.db.delete(sessions);
    await database.db.delete(ownerCredentials);

    await authService.provisionOwner(OWNER_PASSWORD);
    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ password: OWNER_PASSWORD })
      .expect(200);
    const setCookie = loginRes.headers['set-cookie'] as string[];
    authCookie = setCookie[0].split(';')[0];
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }
  });

  it('rejects anonymous callers on every planning endpoint with 401', async () => {
    await request(app.getHttpServer()).post('/plans/base').send({}).expect(401);
    await request(app.getHttpServer()).get('/plans/base').expect(401);
    await request(app.getHttpServer()).get('/plans/current').expect(401);
    await request(app.getHttpServer()).get('/plans/compare').expect(401);
    await request(app.getHttpServer()).post('/progress').send({}).expect(401);
    await request(app.getHttpServer())
      .patch('/plans/current/capacity')
      .send({})
      .expect(401);
    await request(app.getHttpServer()).post('/plans/preview').expect(401);
    await request(app.getHttpServer())
      .post('/plans/proposals/00000000-0000-0000-0000-000000000000/approve')
      .send({})
      .expect(401);
    await request(app.getHttpServer())
      .get('/calendar?from=2026-12-07&to=2026-12-16')
      .expect(401);
  });

  it('proves the Dec 2026 A->B->C->D cascade, calendar isolation, Base Plan immutability, and restart persistence', async () => {
    const baseRes = await request(app.getHttpServer())
      .post('/plans/base')
      .set('Cookie', authCookie)
      .send(buildDec2026BasePayload())
      .expect(201);
    expect(baseRes.headers['cache-control']).toBe('no-store');

    // A finishes at EOD on 9 Dec 2026
    await request(app.getHttpServer())
      .post('/progress')
      .set('Cookie', authCookie)
      .send({
        milestoneCode: 'A',
        kind: 'completion',
        actualDate: '2026-12-09',
        unitsDelta: 2,
        completed: true,
        clientRequestId: 'prog-a-complete',
      })
      .expect(200);

    // Preview cascade
    const previewRes = await request(app.getHttpServer())
      .post('/plans/preview')
      .set('Cookie', authCookie)
      .expect(200);

    const previewBody = previewRes.body as {
      proposalId: string;
      preview: {
        ok: boolean;
        bufferDaysConsumed: number;
        consumedContingencyDates: string[];
        milestones: Array<{
          code: string;
          startDate: string;
          dueDate: string;
          moved: boolean;
        }>;
      };
    };

    expect(previewBody.preview.ok).toBe(true);
    expect(previewBody.preview.bufferDaysConsumed).toBe(1);
    expect(previewBody.preview.consumedContingencyDates).toEqual([
      '2026-12-15',
    ]);

    const previewByCode = new Map(
      previewBody.preview.milestones.map((m) => [m.code, m]),
    );
    expect(previewByCode.get('B')).toMatchObject({
      startDate: '2026-12-10',
      dueDate: '2026-12-13',
    });
    expect(previewByCode.get('C')).toMatchObject({
      startDate: '2026-12-14',
      dueDate: '2026-12-15',
    });
    expect(previewByCode.get('D')).toMatchObject({
      startDate: '2026-12-16',
      dueDate: '2026-12-16',
    });

    // Before approval, calendar retains original approved dates (B starts 9 Dec, C on 13-14 Dec)
    const preCal = await request(app.getHttpServer())
      .get('/calendar?from=2026-12-09&to=2026-12-16')
      .set('Cookie', authCookie)
      .expect(200);
    const preDays = new Map(
      (
        preCal.body as {
          days: Array<{ date: string; items: Array<{ code: string }> }>;
        }
      ).days.map((d) => [d.date, d.items.map((i) => i.code)]),
    );
    expect(preDays.get('2026-12-09')).toEqual(['B']);
    expect(preDays.get('2026-12-13')).toEqual(['C']);
    expect(preDays.get('2026-12-15')).toEqual([]);

    // Approve proposal
    await request(app.getHttpServer())
      .post(`/plans/proposals/${previewBody.proposalId}/approve`)
      .set('Cookie', authCookie)
      .send({
        idempotencyKey: 'approve-dec-cascade-1',
        approvalReason: 'Accept A slip cascade',
      })
      .expect(200);

    // After approval, calendar shows the cascade
    const postCal = await request(app.getHttpServer())
      .get('/calendar?from=2026-12-09&to=2026-12-16')
      .set('Cookie', authCookie)
      .expect(200);
    const postDays = new Map(
      (
        postCal.body as {
          days: Array<{ date: string; items: Array<{ code: string }> }>;
        }
      ).days.map((d) => [d.date, d.items.map((i) => i.code)]),
    );
    expect(postDays.get('2026-12-10')).toEqual(['B']);
    expect(postDays.get('2026-12-13')).toEqual(['B']);
    expect(postDays.get('2026-12-14')).toEqual(['C']);
    expect(postDays.get('2026-12-15')).toEqual(['C']);
    expect(postDays.get('2026-12-16')).toEqual(['D']);

    // Base Plan remains immutable with original dates
    const compareRes = await request(app.getHttpServer())
      .get('/plans/compare')
      .set('Cookie', authCookie)
      .expect(200);
    const compareBody = compareRes.body as {
      baseVersionNumber: number;
      currentVersionNumber: number;
      consumedContingencyDates: string[];
      milestones: Array<{
        code: string;
        base: { startDate: string; dueDate: string };
        current: { startDate: string; dueDate: string };
      }>;
    };
    expect(compareBody.baseVersionNumber).toBe(1);
    expect(compareBody.currentVersionNumber).toBe(2);
    expect(compareBody.consumedContingencyDates).toEqual(['2026-12-15']);
    const bCompare = compareBody.milestones.find((m) => m.code === 'B')!;
    expect(bCompare.base).toMatchObject({
      startDate: '2026-12-09',
      dueDate: '2026-12-12',
    });
    expect(bCompare.current).toMatchObject({
      startDate: '2026-12-10',
      dueDate: '2026-12-13',
    });

    // Restart preserves base, current, progress, and audit history
    await app.close();
    app = await createTestApp();
    database = app.get(DatabaseService);

    await request(app.getHttpServer())
      .get('/plans/base')
      .set('Cookie', authCookie)
      .expect(200);
    const afterRestartCurrent = await request(app.getHttpServer())
      .get('/plans/current')
      .set('Cookie', authCookie)
      .expect(200);
    expect(
      (afterRestartCurrent.body as { version: { versionNumber: number } })
        .version.versionNumber,
    ).toBe(2);

    const events = await database.db.select().from(changeEvents);
    expect(events.length).toBeGreaterThanOrEqual(3);
  });

  it('handles half-day DSA batch sharing capacity, partial progress, stale previews, idempotency, and competing approvals', async () => {
    await request(app.getHttpServer())
      .post('/plans/base')
      .set('Cookie', authCookie)
      .send({
        approvalReason: 'Half-day and partial progress baseline',
        goals: [
          {
            workspace: 'placement',
            title: 'DSA + CE',
            outcome: 'dsa_4m',
            targetDate: '2026-12-20',
            isProtected: false,
          },
        ],
        milestones: [
          {
            code: 'CE-HALF',
            title: 'Half day CE',
            goalIndex: 0,
            kind: 'study',
            startDate: '2026-12-10',
            dueDate: '2026-12-10',
            estimateDays: 0.5,
            policy: 'movable',
          },
          {
            code: 'DSA-SMALL',
            title: 'Small DSA batch',
            goalIndex: 0,
            kind: 'dsa_batch',
            startDate: '2026-12-10',
            dueDate: '2026-12-10',
            estimateDays: 0.5,
            policy: 'movable',
          },
          {
            code: 'CE-PARTIAL',
            title: 'Partial chapter',
            goalIndex: 0,
            kind: 'study',
            startDate: '2026-12-11',
            dueDate: '2026-12-13',
            estimateDays: 3,
            policy: 'movable',
          },
        ],
        dependencies: [],
        capacities: [
          { date: '2026-12-10', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-11', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-12', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-13', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-14', capacityUnits: 1, purpose: 'study' },
        ],
      })
      .expect(201);

    // Calendar on Dec 10 shows both 0.5 milestones sharing 1.0 capacity without double-counting
    const cal10 = await request(app.getHttpServer())
      .get('/calendar?from=2026-12-10&to=2026-12-10')
      .set('Cookie', authCookie)
      .expect(200);
    const day10 = (
      cal10.body as {
        days: Array<{
          usedUnits: number;
          remainingUnits: number;
          items: Array<{ code: string; allocatedUnits: number }>;
        }>;
      }
    ).days[0];
    expect(day10.usedUnits).toBe(1);
    expect(day10.remainingUnits).toBe(0);
    expect(day10.items).toHaveLength(2);

    // Log 1.5 days on CE-PARTIAL + test duplicate logging idempotency & conflict
    const progressPayload = {
      milestoneCode: 'CE-PARTIAL',
      kind: 'work',
      actualDate: '2026-12-11',
      unitsDelta: 1.5,
      completed: false,
      clientRequestId: 'partial-req-1',
    };
    const p1 = await request(app.getHttpServer())
      .post('/progress')
      .set('Cookie', authCookie)
      .send(progressPayload)
      .expect(200);
    expect(
      (p1.body as { remainingEstimateDays: number }).remainingEstimateDays,
    ).toBe(1.5);

    const p2 = await request(app.getHttpServer())
      .post('/progress')
      .set('Cookie', authCookie)
      .send(progressPayload)
      .expect(200);
    expect((p2.body as { idempotent: boolean }).idempotent).toBe(true);

    // Reusing clientRequestId with different input returns 409
    await request(app.getHttpServer())
      .post('/progress')
      .set('Cookie', authCookie)
      .send({ ...progressPayload, unitsDelta: 2 })
      .expect(409);

    // Preview uses remaining 1.5 days
    const prev1 = await request(app.getHttpServer())
      .post('/plans/preview')
      .set('Cookie', authCookie)
      .expect(200);
    const partialPreview = (
      prev1.body as {
        proposalId: string;
        preview: {
          milestones: Array<{ code: string; remainingEstimateDays: number }>;
        };
      }
    ).preview.milestones.find((m) => m.code === 'CE-PARTIAL')!;
    expect(partialPreview.remainingEstimateDays).toBe(1.5);

    // Changing availability makes prev1 stale -> 409
    await request(app.getHttpServer())
      .patch('/plans/current/capacity')
      .set('Cookie', authCookie)
      .send({
        date: '2026-12-12',
        capacityUnits: 0,
        purpose: 'unavailable',
      })
      .expect(200);

    await request(app.getHttpServer())
      .post(
        `/plans/proposals/${(prev1.body as { proposalId: string }).proposalId}/approve`,
      )
      .set('Cookie', authCookie)
      .send({ idempotencyKey: 'stale-approve-1' })
      .expect(409);

    // Fresh preview -> competing approvals: only 1 succeeds, repeated key is idempotent, different key conflicts
    const prev2 = await request(app.getHttpServer())
      .post('/plans/preview')
      .set('Cookie', authCookie)
      .expect(200);
    const prop2Id = (prev2.body as { proposalId: string }).proposalId;

    const prev3 = await request(app.getHttpServer())
      .post('/plans/preview')
      .set('Cookie', authCookie)
      .expect(200);
    const prop3Id = (prev3.body as { proposalId: string }).proposalId;

    const [compA, compB] = await Promise.all([
      request(app.getHttpServer())
        .post(`/plans/proposals/${prop2Id}/approve`)
        .set('Cookie', authCookie)
        .send({ idempotencyKey: 'compete-key-a', approvalReason: 'A' }),
      request(app.getHttpServer())
        .post(`/plans/proposals/${prop3Id}/approve`)
        .set('Cookie', authCookie)
        .send({ idempotencyKey: 'compete-key-b', approvalReason: 'B' }),
    ]);

    const statuses = [compA.status, compB.status].sort();
    expect(statuses).toEqual([200, 409]);

    const currentHeads = await database.db
      .select()
      .from(planVersions)
      .where(eq(planVersions.isCurrent, true));
    expect(currentHeads).toHaveLength(1);

    // Repeated approval with same key returns idempotent: true
    const winnerId = compA.status === 200 ? prop2Id : prop3Id;
    const winnerKey = compA.status === 200 ? 'compete-key-a' : 'compete-key-b';
    const winnerReason = compA.status === 200 ? 'A' : 'B';
    const repeatRes = await request(app.getHttpServer())
      .post(`/plans/proposals/${winnerId}/approve`)
      .set('Cookie', authCookie)
      .send({ idempotencyKey: winnerKey, approvalReason: winnerReason })
      .expect(200);
    expect((repeatRes.body as { idempotent: boolean }).idempotent).toBe(true);

    // Reusing same key with different input returns 409
    await request(app.getHttpServer())
      .post(`/plans/proposals/${winnerId}/approve`)
      .set('Cookie', authCookie)
      .send({ idempotencyKey: winnerKey, approvalReason: 'Different reason' })
      .expect(409);
  });

  it('rejects infeasible fixed baselines with 422 and surfaces threatened protected targets', async () => {
    const infeasibleRes = await request(app.getHttpServer())
      .post('/plans/base')
      .set('Cookie', authCookie)
      .send({
        approvalReason: 'Infeasible baseline',
        goals: [
          {
            workspace: 'ce',
            title: 'Syllabus Finish',
            outcome: 'initial_syllabus',
            targetDate: '2026-12-10',
            isProtected: true,
          },
        ],
        milestones: [
          {
            code: 'TOO-BIG',
            title: '4-day chapter in 2-day window',
            goalIndex: 0,
            kind: 'study',
            startDate: '2026-12-09',
            dueDate: '2026-12-10',
            estimateDays: 4,
            policy: 'fixed',
          },
        ],
        dependencies: [],
        capacities: [
          { date: '2026-12-09', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-10', capacityUnits: 1, purpose: 'study' },
        ],
      })
      .expect(422);

    expect(
      (infeasibleRes.body as { conflicts: Array<{ type: string }> })
        .conflicts[0].type,
    ).toBe('fixed_deadline_infeasible');
  });

  it('preserves Base Plan immutability across mutations, distinguishes late completion from postponement, and supports progress corrections', async () => {
    const initialBase = await request(app.getHttpServer())
      .post('/plans/base')
      .set('Cookie', authCookie)
      .send(buildDec2026BasePayload())
      .expect(201);

    const initialBaseBody = initialBase.body as {
      capacities: Array<{
        date: string;
        capacityUnits: number;
        purpose: string;
      }>;
      milestones: Array<{
        code: string;
        startDate: string;
        dueDate: string;
        originalEstimateDays: number;
      }>;
    };

    const logRes = await request(app.getHttpServer())
      .post('/progress')
      .set('Cookie', authCookie)
      .send({
        milestoneCode: 'A',
        kind: 'work',
        actualDate: '2026-12-07',
        unitsDelta: 1.5,
        completed: false,
        clientRequestId: 'p8-log-1',
      })
      .expect(200);
    const entryId = (logRes.body as { entry: { id: string } }).entry.id;

    const prevBeforeCorrection = await request(app.getHttpServer())
      .post('/plans/preview')
      .set('Cookie', authCookie)
      .expect(200);
    const propId = (prevBeforeCorrection.body as { proposalId: string })
      .proposalId;

    const corrRes = await request(app.getHttpServer())
      .post(`/progress/${entryId}/correct`)
      .set('Cookie', authCookie)
      .send({
        unitsDelta: 1.0,
        note: 'Actually finished 1.0 study day',
        clientRequestId: 'p8-corr-1',
      })
      .expect(200);
    expect(
      (corrRes.body as { remainingEstimateDays: number }).remainingEstimateDays,
    ).toBe(1);

    await request(app.getHttpServer())
      .post(`/plans/proposals/${propId}/approve`)
      .set('Cookie', authCookie)
      .send({ idempotencyKey: 'p8-stale-after-corr' })
      .expect(409);

    await request(app.getHttpServer())
      .patch('/plans/current/capacity')
      .set('Cookie', authCookie)
      .send({
        date: '2026-12-12',
        capacityUnits: 0,
        purpose: 'unavailable',
        reason: 'Personal commitment',
      })
      .expect(200);

    const rereadBase = await request(app.getHttpServer())
      .get('/plans/base')
      .set('Cookie', authCookie)
      .expect(200);
    const rereadBody = rereadBase.body as typeof initialBaseBody;
    expect(rereadBody.capacities).toEqual(initialBaseBody.capacities);
    expect(
      rereadBody.milestones.map((m) => ({
        code: m.code,
        startDate: m.startDate,
        dueDate: m.dueDate,
        originalEstimateDays: m.originalEstimateDays,
      })),
    ).toEqual(
      initialBaseBody.milestones.map((m) => ({
        code: m.code,
        startDate: m.startDate,
        dueDate: m.dueDate,
        originalEstimateDays: m.originalEstimateDays,
      })),
    );

    await request(app.getHttpServer())
      .post('/progress')
      .set('Cookie', authCookie)
      .send({
        milestoneCode: 'A',
        kind: 'completion',
        actualDate: '2026-12-09',
        unitsDelta: 1,
        completed: true,
        clientRequestId: 'p8-complete-a-late',
      })
      .expect(200);

    const compareRes = await request(app.getHttpServer())
      .get('/plans/compare')
      .set('Cookie', authCookie)
      .expect(200);
    const aComp = (
      compareRes.body as {
        milestones: Array<{
          code: string;
          agreedDeadline: string;
          completedOn: string;
          completedLate: boolean;
          daysLate: number;
          postponementCount: number;
          wasPostponed: boolean;
        }>;
      }
    ).milestones.find((m) => m.code === 'A')!;

    expect(aComp).toMatchObject({
      agreedDeadline: '2026-12-08',
      completedOn: '2026-12-09',
      completedLate: true,
      daysLate: 1,
      postponementCount: 0,
      wasPostponed: false,
    });
  });
});
