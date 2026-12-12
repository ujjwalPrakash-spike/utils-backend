import 'dotenv/config';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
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
  type GeminiAdapter,
  type GeminiGenerateRequest,
  type GeminiGenerateResponse,
  type GeminiJsonRequest,
} from '../src/hagen/gemini.adapter';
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

  async generateJson<T>(req: GeminiJsonRequest<T>) {
    this.capturedRequests.push(req);
    const output =
      this.capturedRequests.length === 1
        ? { kind: 'tool', name: 'get_weekly_review', args: {} }
        : {
            kind: 'finish',
            outcome: 'answered',
            summary: 'Weekly evidence retrieved.',
          };
    return {
      model: 'fake-tool-provider',
      tokenUsage: null,
      output: req.schema.parse(output),
    };
  }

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
      fakeGemini.capturedRequests.map((call) => call.context),
    );
    expect(serializedContext).not.toContain('SECRET_JOURNAL_EXPERIENCE');
    expect(serializedContext).not.toContain('SECRET_PRIVATE_REFLECTION');
    expect(serializedContext).not.toContain('Rhea');
    expect(serializedContext).not.toContain('GEMINI_API_KEY');
  });
});
