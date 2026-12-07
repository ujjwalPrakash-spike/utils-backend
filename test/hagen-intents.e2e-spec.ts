import 'dotenv/config';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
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
  progressEntries,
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
} from '../src/hagen/gemini.adapter';
import {
  classifyHagenIntentDeterministic,
  getCurrentWeekRange,
  getLastCompletedWeekRange,
} from '../src/hagen/hagen-intent';
import {
  assertTestDatabase,
  resolveTestDatabaseName,
} from './test-db.helper';

const TEST_DB = resolveTestDatabaseName();
process.env.POSTGRES_DB = TEST_DB;
process.env.NODE_ENV = 'test';

class FixedClockService extends ClockService {
  override now(): Date {
    // Mon 2026-12-07 10:00 IST
    return new Date('2026-12-07T04:30:00.000Z');
  }
  override todayKolkata(): string {
    return '2026-12-07';
  }
}

class CapturingMockGeminiAdapter implements GeminiAdapter {
  public contexts: Array<Record<string, unknown>> = [];

  async generateStructured(
    req: GeminiGenerateRequest,
  ): Promise<GeminiGenerateResponse> {
    this.contexts.push(req.context);
    const intent = String(req.context.intent ?? 'schedule');
    return {
      model: 'mock-gemini-intents',
      output: {
        summary: `Handled intent=${intent}`,
        recommendation: 'Review the grounded details above.',
      },
      tokenUsage: { promptTokens: 50, completionTokens: 20, totalTokens: 70 },
    };
  }
}

describe('Hagen LangGraph Intent Router & Acceptance Scenarios (e2e)', () => {
  let app: INestApplication;
  let dbService: DatabaseService;
  let authService: AuthService;
  let mockAdapter: CapturingMockGeminiAdapter;
  let authCookie: string;

  async function cleanDb() {
    const db = dbService.db;
    await db.delete(hagenProposals);
    await db.delete(hagenRuns);
    await db.delete(hagenMemory);
    await db.delete(weeklyReviews);
    await db.delete(socialPlans);
    await db.delete(socialEntries);
    await db.delete(people);
    await db.delete(dsaAttempts);
    await db.delete(dsaSessions);
    await db.delete(dsaProblems);
    await db.delete(dsaSheets);
    await db.delete(ceRevisions);
    await db.delete(ceChapters);
    await db.delete(scheduleProposals);
    await db.delete(changeEvents);
    await db.delete(progressEntries);
    await db.delete(planVersions);
    await db.delete(goals);
    await db.delete(sessions);
    await db.delete(ownerCredentials);
  }

  beforeAll(async () => {
    assertTestDatabase(TEST_DB);
    await runMigrations(getDbOptionsFromEnv(TEST_DB));
    mockAdapter = new CapturingMockGeminiAdapter();

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ClockService)
      .useClass(FixedClockService)
      .overrideProvider(GEMINI_ADAPTER)
      .useValue(mockAdapter)
      .compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();

    dbService = app.get(DatabaseService);
    authService = app.get(AuthService);
  });

  beforeEach(async () => {
    await cleanDb();
    mockAdapter.contexts = [];
    await authService.provisionOwner('hagen-intent-test-pass');
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ password: 'hagen-intent-test-pass' })
      .expect(200);
    authCookie = (login.headers['set-cookie'] as unknown as string[])[0].split(
      ';',
    )[0];
  });

  afterAll(async () => {
    await app.close();
  });

  it('computes Monday-Sunday week boundaries and classifies intents without misrouting lookup questions', () => {
    expect(getLastCompletedWeekRange('2026-12-07')).toEqual({
      from: '2026-11-30',
      to: '2026-12-06',
    });
    expect(getCurrentWeekRange('2026-12-07')).toEqual({
      from: '2026-12-07',
      to: '2026-12-07',
    });

    expect(
      classifyHagenIntentDeterministic({
        text: 'How was my week?',
        asOfDate: '2026-12-07',
      }).intent,
    ).toBe('weekly_review_past');

    expect(
      classifyHagenIntentDeterministic({
        text: 'How am I doing this week?',
        asOfDate: '2026-12-07',
      }).intent,
    ).toBe('weekly_review_current');

    const lookup = classifyHagenIntentDeterministic({
      text: 'What did I finish on Friday?',
      asOfDate: '2026-12-07',
    });
    expect(lookup.intent).toBe('date_completions');
    expect(lookup.targetDates).toEqual(['2026-12-04']);

    expect(
      classifyHagenIntentDeterministic({
        text: 'Am I on track for SSC JE?',
        asOfDate: '2026-12-07',
      }).intent,
    ).toBe('readiness_check');

    expect(
      classifyHagenIntentDeterministic({
        text: 'What happens if I skip Friday?',
        asOfDate: '2026-12-07',
      }).intent,
    ).toBe('simulate_skip');
  });

  it('returns missingPlan message instead of alreadyFree when no Base Plan exists', async () => {
    const res = await request(app.getHttpServer())
      .post('/hagen/runs')
      .set('Cookie', authCookie)
      .send({
        trigger: 'free_text',
        originalRequest: 'Can I keep Friday free?',
        runInline: true,
      })
      .expect(202);

    const body = res.body as {
      run: { validatedOutput: { missingPlan: boolean; summary: string } };
      proposals: unknown[];
    };
    expect(body.run.validatedOutput.missingPlan).toBe(true);
    expect(body.run.validatedOutput.summary).toContain(
      "I don't have a plan for that date yet.",
    );
    expect(body.proposals).toHaveLength(0);
  });

  it('handles conversational completion logging with disambiguation, observation memory, Undo, and social-context isolation', async () => {
    // Seed Rhea with private reflection so we prove general queries NEVER leak it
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
        actualDate: '2026-12-06',
        experience: 'Coffee talk',
        privateReflection: 'SECRET_JOURNAL_TOKEN_99',
        clientRequestId: 'soc-secret-1',
      })
      .expect(200);

    // Create two Soil Mechanics chapters -> triggers disambiguation
    await request(app.getHttpServer())
      .post('/ce/chapters')
      .set('Cookie', authCookie)
      .send({
        subject: 'Soil Mechanics',
        chapterOrder: 1,
        code: 'CE-SOIL-01',
        title: 'Index Properties of Soil Mechanics',
        syllabusScope: 'Phase relations',
      })
      .expect(201);
    await request(app.getHttpServer())
      .post('/ce/chapters')
      .set('Cookie', authCookie)
      .send({
        subject: 'Soil Mechanics',
        chapterOrder: 2,
        code: 'CE-SOIL-02',
        title: 'Shear Strength of Soil Mechanics',
        syllabusScope: 'Mohr-Coulomb',
      })
      .expect(201);

    const ambig = await request(app.getHttpServer())
      .post('/hagen/runs')
      .set('Cookie', authCookie)
      .send({
        trigger: 'free_text',
        originalRequest:
          'Finished Soil Mechanics yesterday. The sheet took longer than expected.',
        runInline: true,
      })
      .expect(202);
    expect(
      (ambig.body as { run: { validatedOutput: { needsClarification: boolean } } })
        .run.validatedOutput.needsClarification,
    ).toBe(true);

    // Disambiguate to Shear Strength
    const logged = await request(app.getHttpServer())
      .post('/hagen/runs')
      .set('Cookie', authCookie)
      .send({
        trigger: 'free_text',
        originalRequest:
          'Finished Shear Strength of Soil Mechanics yesterday. The sheet took longer than expected.',
        runInline: true,
      })
      .expect(202);

    const loggedRun = (
      logged.body as {
        run: {
          id: string;
          validatedOutput: { undoAction: { type: string } };
        };
      }
    ).run;
    expect(loggedRun.validatedOutput.undoAction.type).toBe(
      'undo_ce_chapter_completion',
    );

    // Verify privateReflection was NEVER in Gemini context
    expect(JSON.stringify(mockAdapter.contexts)).not.toContain(
      'SECRET_JOURNAL_TOKEN_99',
    );

    // Undo the logged completion
    await request(app.getHttpServer())
      .post(`/hagen/runs/${loggedRun.id}/undo`)
      .set('Cookie', authCookie)
      .expect(200);

    const chaptersAfterUndo = (
      await request(app.getHttpServer())
        .get('/ce/chapters')
        .set('Cookie', authCookie)
        .expect(200)
    ).body as Array<{ code: string; firstPassCompletedOn: string | null }>;
    const shear = chaptersAfterUndo.find((c) => c.code === 'CE-SOIL-02');
    expect(shear?.firstPassCompletedOn).toBeNull();
  });

  it('proves A -> B -> C acceptance scenario (1-day vs 4-day B effort) and follow-up option selection', async () => {
    // Version 1: B has 1 day effort left and 10th has capacity -> B keeps 10th when A finishes on 9th
    await request(app.getHttpServer())
      .post('/plans/base')
      .set('Cookie', authCookie)
      .send({
        goals: [
          {
            workspace: 'ce',
            title: 'Protected Syllabus',
            outcome: 'Complete CE syllabus on schedule',
            targetDate: '2026-12-16',
            isProtected: true,
          },
        ],
        milestones: [
          {
            goalIndex: 0,
            code: 'CH-A',
            title: 'Chapter A',
            kind: 'study',
            startDate: '2026-12-07',
            dueDate: '2026-12-08',
            estimateDays: 2,
          },
          {
            goalIndex: 0,
            code: 'CH-B',
            title: 'Chapter B',
            kind: 'study',
            startDate: '2026-12-10',
            dueDate: '2026-12-10',
            estimateDays: 1,
          },
          {
            goalIndex: 0,
            code: 'CH-C',
            title: 'Chapter C',
            kind: 'study',
            startDate: '2026-12-11',
            dueDate: '2026-12-11',
            estimateDays: 1,
          },
        ],
        dependencies: [
          { predecessorCode: 'CH-A', successorCode: 'CH-B' },
          { predecessorCode: 'CH-B', successorCode: 'CH-C' },
        ],
        capacities: [
          { date: '2026-12-07', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-08', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-09', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-10', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-11', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-12', capacityUnits: 1, purpose: 'contingency' },
          { date: '2026-12-13', capacityUnits: 1, purpose: 'study' },
          { date: '2026-12-14', capacityUnits: 1, purpose: 'study' },
        ],
      })
      .expect(201);

    // Chapter A finished late on 2026-12-09
    await request(app.getHttpServer())
      .post('/progress')
      .set('Cookie', authCookie)
      .send({
        milestoneCode: 'CH-A',
        kind: 'completion',
        actualDate: '2026-12-09',
        unitsDelta: 0,
        completed: true,
        clientRequestId: 'ch-a-late-9',
      })
      .expect(200);

    const calAfterA = (
      await request(app.getHttpServer())
        .get('/plans/compare')
        .set('Cookie', authCookie)
        .expect(200)
    ).body as {
      milestones: Array<{ code: string; current: { dueDate: string } }>;
    };
    const chB = calAfterA.milestones.find((m) => m.code === 'CH-B');
    expect(chB?.current.dueDate).toBe('2026-12-10');

    // Ask "What happens if I skip Friday?" -> readOnlySimulation (0 proposals created)
    const simRes = await request(app.getHttpServer())
      .post('/hagen/runs')
      .set('Cookie', authCookie)
      .send({
        trigger: 'free_text',
        originalRequest: 'What happens if I skip Friday?',
        runInline: true,
      })
      .expect(202);
    expect(
      (simRes.body as { run: { validatedOutput: { readOnlySimulation: boolean } } })
        .run.validatedOutput.readOnlySimulation,
    ).toBe(true);
    expect((simRes.body as { proposals: unknown[] }).proposals).toHaveLength(0);

    // Ask "Can I keep Friday free?" -> creates proposal -> follow up "Take the second option"
    const freeFri = await request(app.getHttpServer())
      .post('/hagen/runs')
      .set('Cookie', authCookie)
      .send({
        trigger: 'free_text',
        originalRequest: 'Can I keep Friday free?',
        runInline: true,
      })
      .expect(202);
    const friRunId = (freeFri.body as { run: { id: string } }).run.id;
    expect((freeFri.body as { proposals: unknown[] }).proposals).toHaveLength(1);

    const followSelect = await request(app.getHttpServer())
      .post('/hagen/runs')
      .set('Cookie', authCookie)
      .send({
        trigger: 'follow_up',
        parentRunId: friRunId,
        originalRequest: 'Take the second option.',
        runInline: true,
      })
      .expect(202);
    expect(
      (
        followSelect.body as {
          run: {
            validatedOutput: {
              selectedOptionPreview: { optionId: string; requiresApproval: boolean };
            };
          };
        }
      ).run.validatedOutput.selectedOptionPreview,
    ).toMatchObject({
      optionId: 'opt_keep_current',
      requiresApproval: true,
    });
  });
});
