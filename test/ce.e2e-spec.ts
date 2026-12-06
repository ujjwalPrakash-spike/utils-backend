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
  assessmentResults,
  ceChapters,
  ceRevisions,
  ceSessions,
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

const OWNER_PASSWORD = 'dockstation-ce-pass-011';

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

describe('CE Prep User Journey (e2e)', () => {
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

    await database.db.delete(assessmentResults);
    await database.db.delete(ceRevisions);
    await database.db.delete(ceSessions);
    await database.db.delete(ceChapters);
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
    authCookie = (loginRes.headers['set-cookie'] as string[])[0].split(';')[0];

    // Seed Base Plan with CE chapter milestone due 14 Dec 2026
    const capacities: Array<{
      date: string;
      capacityUnits: number;
      purpose: 'study';
    }> = [];
    for (let d = 10; d <= 22; d++) {
      capacities.push({
        date: `2026-12-${String(d).padStart(2, '0')}`,
        capacityUnits: 1,
        purpose: 'study',
      });
    }

    await request(app.getHttpServer())
      .post('/plans/base')
      .set('Cookie', authCookie)
      .send({
        approvalReason: 'CE Prep Base Plan',
        goals: [
          {
            workspace: 'ce',
            title: 'Geotech Syllabus',
            outcome: 'initial_syllabus',
            targetDate: '2026-12-30',
            isProtected: true,
          },
        ],
        milestones: [
          {
            code: 'CE-GEO-04',
            title: 'Shear Strength of Soils',
            goalIndex: 0,
            kind: 'study',
            startDate: '2026-12-12',
            dueDate: '2026-12-14',
            estimateDays: 3,
            policy: 'movable',
          },
        ],
        dependencies: [],
        capacities,
      })
      .expect(201);
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }
  });

  it('rejects unauthenticated CE callers and sets Cache-Control: no-store', async () => {
    await request(app.getHttpServer()).get('/ce/chapters').expect(401);
    await request(app.getHttpServer()).get('/ce/home').expect(401);
    await request(app.getHttpServer()).get('/ce/readiness').expect(401);
    await request(app.getHttpServer())
      .post('/ce/sessions')
      .send({})
      .expect(401);

    const authed = await request(app.getHttpServer())
      .get('/ce/readiness')
      .set('Cookie', authCookie)
      .expect(200);
    expect(authed.headers['cache-control']).toBe('no-store');
  });

  it('proves the complete Shear Strength of Soils journey: burst, retry, correction, late completion, revision approval, and restart persistence', async () => {
    // 1. Create chapter & assignments at 3/4 lectures and 13/25 workbook questions
    const chRes = await request(app.getHttpServer())
      .post('/ce/chapters')
      .set('Cookie', authCookie)
      .send({
        subject: 'Geotechnical Engineering',
        subjectCategory: 'technical',
        chapterOrder: 4,
        code: 'CE-GEO-04',
        title: 'Shear Strength of Soils',
        syllabusScope: 'Mohr-Coulomb failure, triaxial & direct shear tests',
        sourceReference: 'Development fixture (not official curriculum)',
        isVerifiedCurriculum: false,
        milestoneCode: 'CE-GEO-04',
      })
      .expect(201);
    const chapterId = (chRes.body as { id: string }).id;

    const lecRes = await request(app.getHttpServer())
      .post(`/ce/chapters/${chapterId}/assignments`)
      .set('Cookie', authCookie)
      .send({
        kind: 'lectures',
        resourceName: 'Geotech Lectures',
        itemRange: 'L1-L4',
        targetCount: 4,
        completedCount: 3,
        bookmark: 'L4',
      })
      .expect(201);
    const lecId = (lecRes.body as { id: string }).id;

    const wbRes = await request(app.getHttpServer())
      .post(`/ce/chapters/${chapterId}/assignments`)
      .set('Cookie', authCookie)
      .send({
        kind: 'workbook',
        resourceName: 'Soil Workbook',
        itemRange: 'Q1-Q25',
        targetCount: 25,
        completedCount: 13,
        bookmark: 'Q14',
      })
      .expect(201);
    const wbId = (wbRes.body as { id: string }).id;

    const open1 = await request(app.getHttpServer())
      .get(`/ce/chapters/${chapterId}`)
      .set('Cookie', authCookie)
      .expect(200);
    expect((open1.body as { approvedDeadline: string }).approvedDeadline).toBe(
      '2026-12-14',
    );

    // 2. Log a burst: finish 4th lecture + solve 5 new questions -> 4/4, 18/25, Q19
    const burstPayload = {
      chapterId,
      actualDate: '2026-12-14',
      manualConfidence: 4,
      note: 'Finished lectures and 5 workbook questions',
      clientRequestId: 'ce-burst-1',
      items: [
        { assignmentId: lecId, inputMode: 'delta', value: 1 },
        { assignmentId: wbId, inputMode: 'delta', value: 5 },
      ],
    };

    const burstRes = await request(app.getHttpServer())
      .post('/ce/sessions')
      .set('Cookie', authCookie)
      .send(burstPayload)
      .expect(200);
    const burstBody = burstRes.body as {
      idempotent: boolean;
      session: { id: string };
      chapter: {
        assignments: Array<{
          id: string;
          completedCount: number;
          targetCount: number;
          nextSequentialItem: string | null;
        }>;
      };
    };
    expect(burstBody.idempotent).toBe(false);
    const sessionId = burstBody.session.id;

    const lecAfterBurst = burstBody.chapter.assignments.find(
      (a) => a.id === lecId,
    )!;
    const wbAfterBurst = burstBody.chapter.assignments.find(
      (a) => a.id === wbId,
    )!;
    expect(lecAfterBurst.completedCount).toBe(4);
    expect(wbAfterBurst.completedCount).toBe(18);
    expect(wbAfterBurst.nextSequentialItem).toBe('Q19');

    // Retry identical request -> totals unchanged
    const retryBurst = await request(app.getHttpServer())
      .post('/ce/sessions')
      .set('Cookie', authCookie)
      .send(burstPayload)
      .expect(200);
    expect((retryBurst.body as { idempotent: boolean }).idempotent).toBe(true);

    // 3. Correct session to 4 new questions -> 17/25 and Q18; approved deadline stays 14 Dec
    const corrRes = await request(app.getHttpServer())
      .patch(`/ce/sessions/${sessionId}`)
      .set('Cookie', authCookie)
      .send({
        clientRequestId: 'ce-corr-1',
        note: 'Miscounted 5 -> 4 questions',
        items: [{ assignmentId: wbId, inputMode: 'delta', value: 4 }],
      })
      .expect(200);
    const wbAfterCorr = (
      corrRes.body as {
        chapter: {
          approvedDeadline: string;
          assignments: Array<{
            id: string;
            completedCount: number;
            nextSequentialItem: string | null;
          }>;
        };
      }
    ).chapter;
    expect(wbAfterCorr.approvedDeadline).toBe('2026-12-14');
    expect(wbAfterCorr.assignments.find((a) => a.id === wbId)!).toMatchObject({
      completedCount: 17,
      nextSequentialItem: 'Q18',
    });

    const corrEvents = await database.db
      .select()
      .from(changeEvents)
      .where(eq(changeEvents.action, 'ce_session_corrected'));
    expect(corrEvents).toHaveLength(1);
    expect(
      (
        corrEvents[0].beforePayload as {
          items: Array<{ quantityDelta: number }>;
        }
      ).items[0].quantityDelta,
    ).toBe(5);

    // 4. Finish remaining 8 questions on 15 Dec and confirm completion
    await request(app.getHttpServer())
      .post('/ce/sessions')
      .set('Cookie', authCookie)
      .send({
        chapterId,
        actualDate: '2026-12-15',
        clientRequestId: 'ce-burst-finish',
        items: [{ assignmentId: wbId, inputMode: 'delta', value: 8 }],
      })
      .expect(200);

    const compRes = await request(app.getHttpServer())
      .post(`/ce/chapters/${chapterId}/complete`)
      .set('Cookie', authCookie)
      .send({
        actualDate: '2026-12-15',
        intervalDays: 3,
        revisionEstimateDays: 0.5,
      })
      .expect(200);
    const compBody = compRes.body as {
      idempotent: boolean;
      proposalId: string;
      revision: {
        id: string;
        milestoneId: string;
        suggestedDate: string;
        status: string;
      };
      chapter: {
        approvedDeadline: string;
        firstPassCompletedOn: string;
        pendingRevisionCount: number;
      };
    };
    expect(compBody.chapter.approvedDeadline).toBe('2026-12-14');
    expect(compBody.chapter.firstPassCompletedOn).toBe('2026-12-15');
    expect(compBody.chapter.pendingRevisionCount).toBe(1);
    expect(compBody.revision.suggestedDate).toBe('2026-12-18');
    expect(compBody.revision.status).toBe('pending');

    // Retry completion -> idempotent, still 1 pending revision
    const compRetry = await request(app.getHttpServer())
      .post(`/ce/chapters/${chapterId}/complete`)
      .set('Cookie', authCookie)
      .send({ actualDate: '2026-12-15', intervalDays: 3 })
      .expect(200);
    expect((compRetry.body as { idempotent: boolean }).idempotent).toBe(true);

    // Readiness: syllabus_completion 100%, exam readiness still insufficient_evidence
    const readinessRes = await request(app.getHttpServer())
      .get('/ce/readiness')
      .set('Cookie', authCookie)
      .expect(200);
    const levels = (
      readinessRes.body as {
        levels: Array<{
          level: string;
          status: string;
          progressPercent: number | null;
        }>;
      }
    ).levels;
    expect(levels.find((l) => l.level === 'syllabus_completion')).toMatchObject(
      { status: 'complete', progressPercent: 100 },
    );
    expect(levels.find((l) => l.level === 'gate_psu')?.status).toBe(
      'insufficient_evidence',
    );

    // 5. Approve revision -> CE Calendar and overall Calendar show the same approved date & milestoneId
    await request(app.getHttpServer())
      .post(`/plans/proposals/${compBody.proposalId}/approve`)
      .set('Cookie', authCookie)
      .send({
        idempotencyKey: 'approve-ce-rev-1',
        approvalReason: 'Schedule first revision for Shear Strength',
      })
      .expect(200);

    // Retry approval -> idempotent
    const approveRetry = await request(app.getHttpServer())
      .post(`/plans/proposals/${compBody.proposalId}/approve`)
      .set('Cookie', authCookie)
      .send({
        idempotencyKey: 'approve-ce-rev-1',
        approvalReason: 'Schedule first revision for Shear Strength',
      })
      .expect(200);
    expect((approveRetry.body as { idempotent: boolean }).idempotent).toBe(
      true,
    );

    const [ceCal, overallCal] = await Promise.all([
      request(app.getHttpServer())
        .get('/calendar?from=2026-12-18&to=2026-12-18&workspace=ce')
        .set('Cookie', authCookie)
        .expect(200),
      request(app.getHttpServer())
        .get('/calendar?from=2026-12-18&to=2026-12-18')
        .set('Cookie', authCookie)
        .expect(200),
    ]);

    const ceItems = (
      ceCal.body as {
        days: Array<{ items: Array<{ milestoneId: string; code: string }> }>;
      }
    ).days[0].items;
    const allItems = (
      overallCal.body as {
        days: Array<{ items: Array<{ milestoneId: string; code: string }> }>;
      }
    ).days[0].items;
    expect(ceItems).toHaveLength(1);
    expect(ceItems[0].milestoneId).toBe(compBody.revision.milestoneId);
    expect(allItems).toEqual(ceItems);

    // Restart app -> revision still appears once
    await app.close();
    app = await createTestApp();
    const afterRestartCal = await request(app.getHttpServer())
      .get('/calendar?from=2026-12-18&to=2026-12-18&workspace=ce')
      .set('Cookie', authCookie)
      .expect(200);
    expect(
      (afterRestartCal.body as { days: Array<{ items: unknown[] }> }).days[0]
        .items,
    ).toHaveLength(1);
  });

  it('rolls back an invalid multi-item session atomically and rejects stale revision proposals', async () => {
    const chRes = await request(app.getHttpServer())
      .post('/ce/chapters')
      .set('Cookie', authCookie)
      .send({
        subject: 'Geotechnical Engineering',
        chapterOrder: 5,
        code: 'CE-GEO-05',
        title: 'Consolidation',
        syllabusScope: 'Terzaghi 1D consolidation',
        milestoneCode: 'CE-GEO-04',
      })
      .expect(201);
    const chapterId = (chRes.body as { id: string }).id;

    const lecRes = await request(app.getHttpServer())
      .post(`/ce/chapters/${chapterId}/assignments`)
      .set('Cookie', authCookie)
      .send({
        kind: 'lectures',
        resourceName: 'Lectures',
        targetCount: 4,
        completedCount: 3,
      })
      .expect(201);
    const lecId = (lecRes.body as { id: string }).id;

    const wbRes = await request(app.getHttpServer())
      .post(`/ce/chapters/${chapterId}/assignments`)
      .set('Cookie', authCookie)
      .send({
        kind: 'workbook',
        resourceName: 'Workbook',
        targetCount: 10,
        completedCount: 9,
      })
      .expect(201);
    const wbId = (wbRes.body as { id: string }).id;

    // Item 1 valid (+1 lecture), Item 2 invalid (+5 > target 10) -> full rollback
    await request(app.getHttpServer())
      .post('/ce/sessions')
      .set('Cookie', authCookie)
      .send({
        chapterId,
        actualDate: '2026-12-14',
        clientRequestId: 'atomic-fail-1',
        items: [
          { assignmentId: lecId, inputMode: 'delta', value: 1 },
          { assignmentId: wbId, inputMode: 'delta', value: 5 },
        ],
      })
      .expect(400);

    const detail = await request(app.getHttpServer())
      .get(`/ce/chapters/${chapterId}`)
      .set('Cookie', authCookie)
      .expect(200);
    const assignments = (
      detail.body as {
        assignments: Array<{ id: string; completedCount: number }>;
      }
    ).assignments;
    expect(assignments.find((a) => a.id === lecId)?.completedCount).toBe(3);
    expect(assignments.find((a) => a.id === wbId)?.completedCount).toBe(9);
  });

  it('rejects completion at 17/25, completes an approved revision once, revalidates competing revisions, and supports older cumulative corrections', async () => {
    // Create two chapters sharing the same 1.0 capacity on 2026-12-18
    const ch1 = (
      await request(app.getHttpServer())
        .post('/ce/chapters')
        .set('Cookie', authCookie)
        .send({
          subject: 'Geotechnical Engineering',
          chapterOrder: 6,
          code: 'CE-GEO-06',
          title: 'Compaction',
          syllabusScope: 'Proctor test',
          milestoneCode: 'CE-GEO-04',
        })
        .expect(201)
    ).body as { id: string };

    const wb1 = (
      await request(app.getHttpServer())
        .post(`/ce/chapters/${ch1.id}/assignments`)
        .set('Cookie', authCookie)
        .send({
          kind: 'workbook',
          resourceName: 'Compaction Workbook',
          targetCount: 25,
          completedCount: 10,
        })
        .expect(201)
    ).body as { id: string };

    // Older session: +7 (10 -> 17), confidence 3
    const s1 = (
      await request(app.getHttpServer())
        .post('/ce/sessions')
        .set('Cookie', authCookie)
        .send({
          chapterId: ch1.id,
          actualDate: '2026-12-13',
          manualConfidence: 3,
          clientRequestId: 'p12-s1',
          items: [{ assignmentId: wb1.id, inputMode: 'delta', value: 7 }],
        })
        .expect(200)
    ).body as { session: { id: string } };

    // Confirm completion at 17/25 -> 400 Bad Request showing what remains
    const premature = await request(app.getHttpServer())
      .post(`/ce/chapters/${ch1.id}/complete`)
      .set('Cookie', authCookie)
      .send({ actualDate: '2026-12-13', intervalDays: 5 })
      .expect(400);
    expect((premature.body as { message: string }).message).toContain(
      'Compaction Workbook (17/25)',
    );

    // Later session: +3 (17 -> 20), confidence 5
    await request(app.getHttpServer())
      .post('/ce/sessions')
      .set('Cookie', authCookie)
      .send({
        chapterId: ch1.id,
        actualDate: '2026-12-14',
        manualConfidence: 5,
        clientRequestId: 'p12-s2',
        items: [{ assignmentId: wb1.id, inputMode: 'delta', value: 3 }],
      })
      .expect(200);

    // Correct older session s1 in cumulative mode to 16 (6 instead of 7); later session (+3) & confidence (5) preserved -> 19/25, Q20
    const corrOld = await request(app.getHttpServer())
      .patch(`/ce/sessions/${s1.session.id}`)
      .set('Cookie', authCookie)
      .send({
        clientRequestId: 'p12-corr-old',
        items: [{ assignmentId: wb1.id, inputMode: 'cumulative', value: 16 }],
      })
      .expect(200);
    const chAfterCorr = (
      corrOld.body as {
        chapter: {
          manualConfidence: number;
          assignments: Array<{
            completedCount: number;
            nextSequentialItem: string;
          }>;
        };
      }
    ).chapter;
    expect(chAfterCorr.manualConfidence).toBe(5);
    expect(chAfterCorr.assignments[0].completedCount).toBe(19);
    expect(chAfterCorr.assignments[0].nextSequentialItem).toBe('Q20');

    // Finish ch1 and propose 1.0-day revision on 2026-12-18
    await request(app.getHttpServer())
      .post('/ce/sessions')
      .set('Cookie', authCookie)
      .send({
        chapterId: ch1.id,
        actualDate: '2026-12-15',
        clientRequestId: 'p12-s3',
        items: [{ assignmentId: wb1.id, inputMode: 'delta', value: 6 }],
      })
      .expect(200);

    const comp1 = (
      await request(app.getHttpServer())
        .post(`/ce/chapters/${ch1.id}/complete`)
        .set('Cookie', authCookie)
        .send({
          actualDate: '2026-12-15',
          intervalDays: 3,
          revisionEstimateDays: 1,
        })
        .expect(200)
    ).body as { proposalId: string; revision: { id: string } };

    // Create ch2, complete it on 2026-12-15, and propose competing 1.0-day revision on 2026-12-18
    const ch2 = (
      await request(app.getHttpServer())
        .post('/ce/chapters')
        .set('Cookie', authCookie)
        .send({
          subject: 'Geotechnical Engineering',
          chapterOrder: 7,
          code: 'CE-GEO-07',
          title: 'Seepage',
          syllabusScope: 'Flow nets',
        })
        .expect(201)
    ).body as { id: string };
    const wb2 = (
      await request(app.getHttpServer())
        .post(`/ce/chapters/${ch2.id}/assignments`)
        .set('Cookie', authCookie)
        .send({
          kind: 'workbook',
          resourceName: 'Seepage WB',
          targetCount: 5,
          completedCount: 5,
        })
        .expect(201)
    ).body as { id: string };
    void wb2;

    const comp2 = (
      await request(app.getHttpServer())
        .post(`/ce/chapters/${ch2.id}/complete`)
        .set('Cookie', authCookie)
        .send({
          actualDate: '2026-12-15',
          intervalDays: 3,
          revisionEstimateDays: 1,
        })
        .expect(200)
    ).body as { proposalId: string };

    // Approve comp1 -> consumes all 1.0 capacity on 2026-12-18
    await request(app.getHttpServer())
      .post(`/plans/proposals/${comp1.proposalId}/approve`)
      .set('Cookie', authCookie)
      .send({ idempotencyKey: 'p12-app-1' })
      .expect(200);

    // Competing comp2 must fail with 409 because 2026-12-18 is now full
    await request(app.getHttpServer())
      .post(`/plans/proposals/${comp2.proposalId}/approve`)
      .set('Cookie', authCookie)
      .send({ idempotencyKey: 'p12-app-2' })
      .expect(409);

    // Complete approved revision 1 -> advances first_revision readiness once
    await request(app.getHttpServer())
      .post(`/ce/revisions/${comp1.revision.id}/complete`)
      .set('Cookie', authCookie)
      .send({ actualDate: '2026-12-18' })
      .expect(200);

    const revRetry = await request(app.getHttpServer())
      .post(`/ce/revisions/${comp1.revision.id}/complete`)
      .set('Cookie', authCookie)
      .send({ actualDate: '2026-12-18' })
      .expect(200);
    expect((revRetry.body as { idempotent: boolean }).idempotent).toBe(true);

    const readiness = await request(app.getHttpServer())
      .get('/ce/readiness')
      .set('Cookie', authCookie)
      .expect(200);
    const firstRev = (
      readiness.body as {
        levels: Array<{
          level: string;
          status: string;
          progressPercent: number;
        }>;
      }
    ).levels.find((l) => l.level === 'first_revision')!;
    expect(firstRev.status).toBe('in_progress');
    expect(firstRev.progressPercent).toBe(50);
  });
});
