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
import { ClockService } from '../src/common/clock.service';
import { DatabaseService } from '../src/database/database.service';
import { getDbOptionsFromEnv, runMigrations } from '../src/database/migrate';
import {
  ceChapters,
  ceRevisions,
  changeEvents,
  dsaAttempts,
  dsaProblems,
  dsaSessions,
  dsaSheets,
  goals,
  hagenMemory,
  hagenProposals,
  hagenRuns,
  ownerCredentials,
  people,
  planVersions,
  scheduleProposals,
  sessions,
  socialEntries,
  socialPlans,
  weeklyReviews,
} from '../src/database/schema';
import {
  GEMINI_ADAPTER,
  GeminiAdapterError,
  type GeminiAdapter,
  type GeminiGenerateRequest,
  type GeminiGenerateResponse,
} from '../src/hagen/gemini.adapter';
import { HagenService } from '../src/hagen/hagen.service';
import { assertTestDatabase, resolveTestDatabaseName } from './test-db.helper';

const TEST_DB = resolveTestDatabaseName();
process.env.POSTGRES_DB = TEST_DB;
process.env.NODE_ENV = 'test';

const OWNER_PASSWORD = 'dockstation-phase5-pass-020';

class FakeClockService extends ClockService {
  private currentNow = new Date('2026-12-07T04:30:00.000Z'); // 2026-12-07 10:00 IST
  private currentDate = '2026-12-07';

  override now(): Date {
    return new Date(this.currentNow.getTime());
  }

  override todayKolkata(): string {
    return this.currentDate;
  }

  advanceMs(ms: number): void {
    this.currentNow = new Date(this.currentNow.getTime() + ms);
  }

  setDate(dateStr: string): void {
    this.currentDate = dateStr;
  }
}

class FakeGeminiAdapter implements GeminiAdapter {
  capturedRequests: GeminiGenerateRequest[] = [];
  queuedBehavior: Array<() => Promise<GeminiGenerateResponse>> = [];

  async generateStructured(
    req: GeminiGenerateRequest,
  ): Promise<GeminiGenerateResponse> {
    this.capturedRequests.push(req);
    const next = this.queuedBehavior.shift();
    if (next) {
      return next();
    }
    return {
      model: 'fake-gemini-2.5-flash',
      output: {
        summary: 'Evaluated schedule options against current facts.',
        recommendation: 'Review the computed options before approving.',
      },
      tokenUsage: { promptTokens: 120, completionTokens: 45, totalTokens: 165 },
    };
  }
}

async function createTestApp(
  fakeClock: FakeClockService,
  fakeGemini: FakeGeminiAdapter,
): Promise<INestApplication<App>> {
  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(ClockService)
    .useValue(fakeClock)
    .overrideProvider(GEMINI_ADAPTER)
    .useValue(fakeGemini)
    .compile();

  const app = moduleFixture.createNestApplication();
  app.use(helmet());
  app.use(cookieParser());
  await app.init();
  return app;
}

describe('Hagen and Weekly Review (e2e)', () => {
  let app: INestApplication<App>;
  let database: DatabaseService;
  let fakeClock: FakeClockService;
  let fakeGemini: FakeGeminiAdapter;
  let authCookie: string;

  beforeAll(async () => {
    await runMigrations(getDbOptionsFromEnv(TEST_DB));
  });

  beforeEach(async () => {
    assertTestDatabase(process.env.POSTGRES_DB);
    fakeClock = new FakeClockService();
    fakeGemini = new FakeGeminiAdapter();
    app = await createTestApp(fakeClock, fakeGemini);
    database = app.get(DatabaseService);
    const authService = app.get(AuthService);

    await database.db.delete(hagenProposals);
    await database.db.delete(hagenRuns);
    await database.db.delete(hagenMemory);
    await database.db.delete(weeklyReviews);
    await database.db.delete(socialPlans);
    await database.db.delete(socialEntries);
    await database.db.delete(people);
    await database.db.delete(dsaAttempts);
    await database.db.delete(dsaSessions);
    await database.db.delete(dsaProblems);
    await database.db.delete(dsaSheets);
    await database.db.delete(ceRevisions);
    await database.db.delete(ceChapters);
    await database.db.delete(scheduleProposals);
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

    // Seed Base Plan: Friday 2026-12-11 has M1; Sat 2026-12-12 study; Sun 2026-12-13 contingency
    await request(app.getHttpServer())
      .post('/plans/base')
      .set('Cookie', authCookie)
      .send({
        approvalReason: 'Phase 5 Base Plan',
        goals: [
          {
            workspace: 'ce',
            title: 'CE Protected Syllabus',
            outcome: 'initial_syllabus',
            targetDate: '2026-12-20',
            isProtected: true,
          },
          {
            workspace: 'placement',
            title: 'Placement 4M',
            outcome: 'dsa_4m',
            targetDate: '2027-04-01',
            isProtected: false,
          },
        ],
        milestones: [
          {
            code: 'CE-M1',
            title: 'Geotech Chapter 1',
            goalIndex: 0,
            kind: 'study',
            startDate: '2026-12-11',
            dueDate: '2026-12-11',
            estimateDays: 1,
            policy: 'movable',
          },
          {
            code: 'DSA-DBMS',
            title: 'DBMS Core',
            goalIndex: 1,
            kind: 'study',
            startDate: '2026-12-14',
            dueDate: '2026-12-14',
            estimateDays: 1,
            policy: 'movable',
          },
        ],
        dependencies: [],
        capacities: [
          { date: '2026-12-10', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-11', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-12', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-13', capacityUnits: 1, purpose: 'contingency' },
          { date: '2026-12-14', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-15', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-16', capacityUnits: 1, purpose: 'study' },
        ],
      })
      .expect(201);
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }
  });

  it('rejects anonymous Hagen and Weekly Review requests and sets Cache-Control: no-store', async () => {
    await request(app.getHttpServer()).get('/weekly-review').expect(401);
    await request(app.getHttpServer()).post('/hagen/runs').send({}).expect(401);

    const wr = await request(app.getHttpServer())
      .get('/weekly-review')
      .set('Cookie', authCookie)
      .expect(200);
    expect(wr.headers['cache-control']).toBe('no-store');
  });

  it('serves cached Weekly Review across unchanged opens, invalidates on newly overdue milestone, and keeps private journals out of Gemini context', async () => {
    // Add private social journal & reflection (must never reach Gemini context)
    const rhea = (
      await request(app.getHttpServer())
        .post('/social/people')
        .set('Cookie', authCookie)
        .send({ name: 'Rhea', stage: 'close', rating: 5 })
        .expect(201)
    ).body as { id: string };

    await request(app.getHttpServer())
      .post('/social/interactions')
      .set('Cookie', authCookie)
      .send({
        personId: rhea.id,
        actualDate: '2026-12-07',
        experience: 'SECRET_JOURNAL_EXPERIENCE',
        privateReflection: 'SECRET_PRIVATE_REFLECTION',
        newPlan: {
          kind: 'confirmed',
          scheduledDate: '2026-12-12',
          description: 'Coffee',
        },
        clientRequestId: 'p20-soc-1',
      })
      .expect(200);

    // 1. Open Weekly Review -> immediate facts, cached=false
    const wr1 = await request(app.getHttpServer())
      .get('/weekly-review')
      .set('Cookie', authCookie)
      .expect(200);
    expect(wr1.body).toMatchObject({
      cached: false,
      ce: { verdict: 'on_track', protectedTargetDate: '2026-12-20' },
      placement: { verdict: 'unconfigured' },
      social: { verdict: 'active', confirmedPlansCount: 1 },
      overall: { usableSlackDays: 1, stillOpenOverdue: [] },
    });
    expect(fakeGemini.capturedRequests).toHaveLength(0);

    // 2. Open again -> cached=true, still 0 Gemini invocations
    const wr2 = await request(app.getHttpServer())
      .get('/weekly-review')
      .set('Cookie', authCookie)
      .expect(200);
    expect((wr2.body as { cached: boolean }).cached).toBe(true);
    expect(fakeGemini.capturedRequests).toHaveLength(0);

    // 3. Advance clock past CE-M1 due date (2026-12-11 -> 2026-12-12) -> cache invalidated, CE-M1 overdue
    fakeClock.setDate('2026-12-12');
    const wr3 = await request(app.getHttpServer())
      .get('/weekly-review')
      .set('Cookie', authCookie)
      .expect(200);
    expect(wr3.body).toMatchObject({
      cached: false,
      ce: { verdict: 'at_risk' },
    });
    expect(
      (
        wr3.body as {
          overall: { stillOpenOverdue: Array<{ code: string }> };
        }
      ).overall.stillOpenOverdue[0].code,
    ).toBe('CE-M1');

    // Ask Hagen "Can I keep Friday free?" (2026-12-11) -> verify context omits private journal & credentials
    const runRes = await request(app.getHttpServer())
      .post('/hagen/runs')
      .set('Cookie', authCookie)
      .send({
        trigger: 'free_text',
        originalRequest: 'Can I keep Friday free?',
        targetDates: ['2026-12-11'],
        runInline: true,
      })
      .expect(202);
    expect((runRes.body as { run: { status: string } }).run.status).toBe(
      'completed',
    );
    const serializedContext = JSON.stringify(
      fakeGemini.capturedRequests[0].context,
    );
    expect(serializedContext).not.toContain('SECRET_JOURNAL_EXPERIENCE');
    expect(serializedContext).not.toContain('SECRET_PRIVATE_REFLECTION');
    expect(serializedContext).not.toContain('Rhea');
    expect(serializedContext).not.toContain('GEMINI_API_KEY');
  });

  it('handles already-free dates without creating a proposal, creates options when a move is needed, supports follow-up supersession, and applies approval idempotently', async () => {
    // 1. Thursday 2026-12-10 is already free -> no proposal created
    const freeRun = await request(app.getHttpServer())
      .post('/hagen/runs')
      .set('Cookie', authCookie)
      .send({
        trigger: 'free_text',
        originalRequest: 'Can I keep Thursday free?',
        targetDates: ['2026-12-10'],
        runInline: true,
      })
      .expect(202);
    expect(
      freeRun.body as {
        run: { validatedOutput: { alreadyFree: boolean } };
        proposals: unknown[];
      },
    ).toMatchObject({
      run: { validatedOutput: { alreadyFree: true } },
      proposals: [],
    });

    // 2. Friday 2026-12-11 has CE-M1 -> move needed
    const friRun = await request(app.getHttpServer())
      .post('/hagen/runs')
      .set('Cookie', authCookie)
      .send({
        trigger: 'free_text',
        originalRequest: 'Can I keep Friday free?',
        targetDates: ['2026-12-11'],
        runInline: true,
      })
      .expect(202);
    const friBody = friRun.body as {
      run: { id: string };
      proposals: Array<{
        id: string;
        status: string;
        options: Array<{ optionId: string }>;
      }>;
    };
    expect(friBody.proposals).toHaveLength(1);
    const friPropId = friBody.proposals[0].id;

    // Before approval, calendar still has CE-M1 on 2026-12-11
    const preCal = await request(app.getHttpServer())
      .get('/calendar?from=2026-12-11&to=2026-12-12')
      .set('Cookie', authCookie)
      .expect(200);
    expect(
      (preCal.body as { days: Array<{ items: Array<{ code: string }> }> })
        .days[0].items[0].code,
    ).toBe('CE-M1');

    // Follow-up: "Keep Sunday free as well" -> supersedes friPropId
    const followUp = await request(app.getHttpServer())
      .post('/hagen/runs')
      .set('Cookie', authCookie)
      .send({
        trigger: 'follow_up',
        parentRunId: friBody.run.id,
        originalRequest: 'Keep Sunday free as well',
        targetDates: ['2026-12-13'],
        runInline: true,
      })
      .expect(202);
    const followPropId = (followUp.body as { proposals: Array<{ id: string }> })
      .proposals[0].id;

    const oldProp = await request(app.getHttpServer())
      .get(`/hagen/proposals/${friPropId}`)
      .set('Cookie', authCookie)
      .expect(200);
    expect((oldProp.body as { status: string }).status).toBe('superseded');

    // Approve follow-up proposal -> calendar updated, exactly 1 new plan version, idempotent retry
    await request(app.getHttpServer())
      .post(`/hagen/proposals/${followPropId}/approve`)
      .set('Cookie', authCookie)
      .send({
        optionId: 'opt_free_days',
        idempotencyKey: 'hagen-app-1',
        approvalReason: 'Keep Friday and Sunday free',
      })
      .expect(200);

    const retryApp = await request(app.getHttpServer())
      .post(`/hagen/proposals/${followPropId}/approve`)
      .set('Cookie', authCookie)
      .send({
        optionId: 'opt_free_days',
        idempotencyKey: 'hagen-app-1',
        approvalReason: 'Keep Friday and Sunday free',
      })
      .expect(200);
    expect((retryApp.body as { idempotent: boolean }).idempotent).toBe(true);

    const postCal = await request(app.getHttpServer())
      .get('/calendar?from=2026-12-11&to=2026-12-12')
      .set('Cookie', authCookie)
      .expect(200);
    const postDays = (
      postCal.body as {
        days: Array<{ items: Array<{ code: string }>; purpose: string }>;
      }
    ).days;
    expect(postDays[0].purpose).toBe('unavailable');
    expect(postDays[0].items).toHaveLength(0);
    expect(postDays[1].items[0].code).toBe('CE-M1');
  });

  it('recovers from 2-second transient retries across worker restart, honors longer provider waits, supports cancellation, lease fencing, credential repair, stale facts, and chapter_completed reuse', async () => {
    const hagenService = app.get(HagenService);

    // 1. Two transient failures -> 2s retry wait each, worker restart reuses prepared step
    fakeGemini.queuedBehavior.push(
      () =>
        Promise.reject(
          new GeminiAdapterError('transient', 'Simulated timeout 1'),
        ),
      () =>
        Promise.reject(
          new GeminiAdapterError('transient', 'Simulated timeout 2'),
        ),
    );

    const run1 = (
      await request(app.getHttpServer())
        .post('/hagen/runs')
        .set('Cookie', authCookie)
        .send({
          trigger: 'free_text',
          originalRequest: 'Can I keep Friday free?',
          targetDates: ['2026-12-11'],
        })
        .expect(202)
    ).body as { run: { id: string } };

    // Attempt 1 -> retry_wait (+2000ms)
    await hagenService.tickWorker();
    const afterFail1 = (
      await request(app.getHttpServer())
        .get(`/hagen/runs/${run1.run.id}`)
        .set('Cookie', authCookie)
        .expect(200)
    ).body as {
      run: {
        status: string;
        lastStep: string;
        attemptCount: number;
        nextRetryAt: string;
      };
    };
    expect(afterFail1.run.status).toBe('retry_wait');
    expect(afterFail1.run.lastStep).toBe('scheduled');
    expect(afterFail1.run.attemptCount).toBe(1);
    expect(new Date(afterFail1.run.nextRetryAt).getTime()).toBe(
      fakeClock.now().getTime() + 2000,
    );

    // Restart app during wait, advance clock by 2001ms -> attempt 2 fails -> retry_wait (+2000ms)
    await app.close();
    app = await createTestApp(fakeClock, fakeGemini);
    database = app.get(DatabaseService);
    const restartedHagen = app.get(HagenService);

    fakeClock.advanceMs(2001);
    await restartedHagen.tickWorker();
    const afterFail2 = (
      await request(app.getHttpServer())
        .get(`/hagen/runs/${run1.run.id}`)
        .set('Cookie', authCookie)
        .expect(200)
    ).body as { run: { status: string; attemptCount: number } };
    expect(afterFail2.run.status).toBe('retry_wait');
    expect(afterFail2.run.attemptCount).toBe(2);

    // Advance 2001ms -> attempt 3 succeeds!
    fakeClock.advanceMs(2001);
    await restartedHagen.tickWorker();
    const afterSuccess = (
      await request(app.getHttpServer())
        .get(`/hagen/runs/${run1.run.id}`)
        .set('Cookie', authCookie)
        .expect(200)
    ).body as { run: { status: string; attemptCount: number } };
    expect(afterSuccess.run.status).toBe('completed');
    expect(afterSuccess.run.attemptCount).toBe(3);

    // 2. Longer provider-specified wait (7000ms) & cancellation
    fakeGemini.queuedBehavior.push(() =>
      Promise.reject(
        new GeminiAdapterError('rate_limit', '429 Slow down', 7000),
      ),
    );
    const run2 = (
      await request(app.getHttpServer())
        .post('/hagen/runs')
        .set('Cookie', authCookie)
        .send({
          trigger: 'free_text',
          originalRequest: 'Can I keep Friday free?',
          targetDates: ['2026-12-11'],
        })
        .expect(202)
    ).body as { run: { id: string } };

    await restartedHagen.tickWorker();
    const rateLimited = (
      await request(app.getHttpServer())
        .get(`/hagen/runs/${run2.run.id}`)
        .set('Cookie', authCookie)
        .expect(200)
    ).body as { run: { status: string; nextRetryAt: string } };
    expect(rateLimited.run.status).toBe('retry_wait');
    expect(new Date(rateLimited.run.nextRetryAt).getTime()).toBe(
      fakeClock.now().getTime() + 7000,
    );

    await request(app.getHttpServer())
      .post(`/hagen/runs/${run2.run.id}/cancel`)
      .set('Cookie', authCookie)
      .expect(200);
    const cancelled = (
      await request(app.getHttpServer())
        .get(`/hagen/runs/${run2.run.id}`)
        .set('Cookie', authCookie)
        .expect(200)
    ).body as { run: { status: string } };
    expect(cancelled.run.status).toBe('cancelled');

    // 3. Credential pause -> repair -> resume
    fakeGemini.queuedBehavior.push(() =>
      Promise.reject(new GeminiAdapterError('credential', 'Bad API key')),
    );
    const run3 = (
      await request(app.getHttpServer())
        .post('/hagen/runs')
        .set('Cookie', authCookie)
        .send({
          trigger: 'free_text',
          originalRequest: 'Can I keep Friday free?',
          targetDates: ['2026-12-11'],
        })
        .expect(202)
    ).body as { run: { id: string } };

    await restartedHagen.tickWorker();
    const paused = (
      await request(app.getHttpServer())
        .get(`/hagen/runs/${run3.run.id}`)
        .set('Cookie', authCookie)
        .expect(200)
    ).body as { run: { status: string } };
    expect(paused.run.status).toBe('paused_credential');

    await request(app.getHttpServer())
      .post(`/hagen/runs/${run3.run.id}/resume`)
      .set('Cookie', authCookie)
      .expect(200);
    await restartedHagen.tickWorker();
    const resumed = (
      await request(app.getHttpServer())
        .get(`/hagen/runs/${run3.run.id}`)
        .set('Cookie', authCookie)
        .expect(200)
    ).body as { run: { status: string } };
    expect(resumed.run.status).toBe('completed');

    // 4. Expired lease fencing: simulate expired running lease -> new worker claims & completes
    const run4 = (
      await request(app.getHttpServer())
        .post('/hagen/runs')
        .set('Cookie', authCookie)
        .send({
          trigger: 'free_text',
          originalRequest: 'Can I keep Friday free?',
          targetDates: ['2026-12-11'],
        })
        .expect(202)
    ).body as { run: { id: string } };

    await database.db
      .update(hagenRuns)
      .set({
        status: 'running',
        leaseOwner: 'dead-worker',
        leaseToken: 1,
        leaseExpiresAt: new Date(fakeClock.now().getTime() - 1000),
      })
      .where(eq(hagenRuns.id, run4.run.id));

    await restartedHagen.tickWorker();
    const recovered = (
      await request(app.getHttpServer())
        .get(`/hagen/runs/${run4.run.id}`)
        .set('Cookie', authCookie)
        .expect(200)
    ).body as { run: { status: string } };
    expect(recovered.run.status).toBe('completed');

    // 5. Stale facts after outage
    fakeGemini.queuedBehavior.push(() =>
      Promise.reject(new GeminiAdapterError('transient', 'Outage')),
    );
    const run5 = (
      await request(app.getHttpServer())
        .post('/hagen/runs')
        .set('Cookie', authCookie)
        .send({
          trigger: 'free_text',
          originalRequest: 'Can I keep Friday free?',
          targetDates: ['2026-12-11'],
        })
        .expect(202)
    ).body as { run: { id: string } };

    await restartedHagen.tickWorker();
    // Mutate capacity while run5 is in retry_wait
    await request(app.getHttpServer())
      .patch('/plans/current/capacity')
      .set('Cookie', authCookie)
      .send({
        date: '2026-12-15',
        capacityUnits: 0,
        purpose: 'unavailable',
      })
      .expect(200);

    fakeClock.advanceMs(2001);
    await restartedHagen.tickWorker();
    const staleRun = (
      await request(app.getHttpServer())
        .get(`/hagen/runs/${run5.run.id}`)
        .set('Cookie', authCookie)
        .expect(200)
    ).body as { run: { status: string; errorCategory: string } };
    expect(staleRun.run.status).toBe('failed');
    expect(staleRun.run.errorCategory).toBe('stale_facts');
  });

  it('resolves Friday from plain text without targetDates, asks clarification when ambiguous, and durably triggers Hagen on CE chapter completion across restart', async () => {
    // 1. Plain text only ("Can I keep Friday free?" on Monday 2026-12-07 -> Friday 2026-12-11)
    const plainRes = await request(app.getHttpServer())
      .post('/hagen/runs')
      .set('Cookie', authCookie)
      .send({
        trigger: 'free_text',
        originalRequest: 'Can I keep Friday free?',
        runInline: true,
      })
      .expect(202);
    const plainBody = plainRes.body as {
      proposals: Array<{ options: Array<{ datesFreed: string[] }> }>;
    };
    expect(plainBody.proposals).toHaveLength(1);
    expect(plainBody.proposals[0].options[0].datesFreed).toEqual([
      '2026-12-11',
    ]);

    // 2. Ambiguous request asks concise clarification without creating a proposal
    const ambigRes = await request(app.getHttpServer())
      .post('/hagen/runs')
      .set('Cookie', authCookie)
      .send({
        trigger: 'free_text',
        originalRequest: 'Can I keep a day free soon?',
        runInline: true,
      })
      .expect(202);
    expect(ambigRes.body).toMatchObject({
      run: {
        status: 'completed',
        validatedOutput: { needsClarification: true },
      },
      proposals: [],
    });

    // 3. Completing a CE chapter durably creates a chapter_completed Hagen run & survives restart
    const ch = (
      await request(app.getHttpServer())
        .post('/ce/chapters')
        .set('Cookie', authCookie)
        .send({
          subject: 'Geotech',
          chapterOrder: 1,
          code: 'CE-P21-1',
          title: 'Phase Transitions',
          syllabusScope: 'Three-phase system',
          milestoneCode: 'CE-M1',
        })
        .expect(201)
    ).body as { id: string };

    await request(app.getHttpServer())
      .post(`/ce/chapters/${ch.id}/assignments`)
      .set('Cookie', authCookie)
      .send({
        kind: 'workbook',
        resourceName: 'WB1',
        targetCount: 5,
        completedCount: 5,
      })
      .expect(201);

    const comp = (
      await request(app.getHttpServer())
        .post(`/ce/chapters/${ch.id}/complete`)
        .set('Cookie', authCookie)
        .send({ actualDate: '2026-12-11', intervalDays: 3 })
        .expect(200)
    ).body as { proposalId: string; hagenRunId: string };
    expect(comp.hagenRunId).toBeTruthy();

    // Restart app before worker runs -> durable trigger survives and reuses Phase 3 proposal
    const geminiCallsBefore = fakeGemini.capturedRequests.length;
    await app.close();
    app = await createTestApp(fakeClock, fakeGemini);
    const restartedHagen = app.get(HagenService);

    await restartedHagen.tickWorker();
    const runStatus = (
      await request(app.getHttpServer())
        .get(`/hagen/runs/${comp.hagenRunId}`)
        .set('Cookie', authCookie)
        .expect(200)
    ).body as {
      run: { status: string; trigger: string };
      proposals: Array<{ scheduleProposalId: string }>;
    };
    expect(runStatus.run.status).toBe('completed');
    expect(runStatus.run.trigger).toBe('chapter_completed');
    expect(runStatus.proposals[0].scheduleProposalId).toBe(comp.proposalId);
    expect(fakeGemini.capturedRequests.length).toBe(geminiCallsBefore);
  });
});
