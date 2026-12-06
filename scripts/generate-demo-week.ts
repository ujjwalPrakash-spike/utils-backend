import 'dotenv/config';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { ClockService } from '../src/common/clock.service';
import { DatabaseService } from '../src/database/database.service';
import { getDbOptionsFromEnv, runMigrations } from '../src/database/migrate';
import {
  assessmentResults,
  ceChapters,
  ceRevisions,
  ceSessions,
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
import { computeSchedule } from '../src/planning/scheduler';
import { assertTestDatabase, resolveTestDatabaseName } from '../test/test-db.helper';

const TEST_DB = resolveTestDatabaseName();
process.env.POSTGRES_DB = TEST_DB;
process.env.NODE_ENV = 'test';

class DemoClockService extends ClockService {
  override now(): Date {
    return new Date('2026-12-07T04:30:00.000Z');
  }
  override todayKolkata(): string {
    return '2026-12-07';
  }
}

class DemoFakeGeminiAdapter implements GeminiAdapter {
  async generateStructured(
    req: GeminiGenerateRequest,
  ): Promise<GeminiGenerateResponse> {
    const ctx = req.context as { alreadyFree?: boolean; targetDates?: string[] };
    const dates = (ctx.targetDates ?? []).join(', ');
    return {
      model: 'fake-gemini-adapter-prose',
      output: {
        summary: ctx.alreadyFree
          ? `[Fake-Adapter Prose] ${dates || 'The requested day'} already has zero scheduled study blocks.`
          : `[Fake-Adapter Prose] Keeping ${dates} free shifts movable CE work into the next open study slot without breaking your protected syllabus target.`,
        recommendation: ctx.alreadyFree
          ? '[Fake-Adapter Prose] No schedule change needed.'
          : '[Fake-Adapter Prose] Approve Option A if you want the day off, or keep the current plan to preserve buffer.',
      },
      tokenUsage: { promptTokens: 140, completionTokens: 52, totalTokens: 192 },
    };
  }
}

async function main() {
  assertTestDatabase(TEST_DB);
  await runMigrations(getDbOptionsFromEnv(TEST_DB));

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(ClockService)
    .useValue(new DemoClockService())
    .overrideProvider(GEMINI_ADAPTER)
    .useValue(new DemoFakeGeminiAdapter())
    .compile();

  const app = moduleRef.createNestApplication();
  app.use(helmet());
  app.use(cookieParser());
  await app.init();

  const db = app.get(DatabaseService).db;
  const authService = app.get(AuthService);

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

  await authService.provisionOwner('demo-week-owner-pass');
  const loginRes = await request(app.getHttpServer())
    .post('/auth/login')
    .send({ password: 'demo-week-owner-pass' })
    .expect(200);
  const setCookie = loginRes.headers['set-cookie'] as unknown as string[];
  const cookie = setCookie[0].split(';')[0];

  // 1. Base Plan with CE + Placement + Protected Revision + Contingency buffer day (Dec 15)
  const capacities: Array<{
    date: string;
    capacityUnits: number;
    purpose: string;
  }> = [];
  for (let d = 7; d <= 19; d++) {
    const date = `2026-12-${String(d).padStart(2, '0')}`;
    capacities.push({
      date,
      capacityUnits: 1,
      purpose:
        d === 15
          ? 'contingency'
          : d === 17
            ? 'protected_revision'
            : 'study',
    });
  }

  await request(app.getHttpServer())
    .post('/plans/base')
    .set('Cookie', cookie)
    .send({
      approvalReason: 'Demo Week Base Plan',
      goals: [
        {
          workspace: 'ce',
          title: 'Geotech Syllabus Finish',
          outcome: 'initial_syllabus',
          targetDate: '2026-12-20',
          isProtected: true,
        },
        {
          workspace: 'placement',
          title: 'Striver 4-Month Readiness',
          outcome: 'dsa_4m',
          targetDate: '2027-02-01',
          isProtected: false,
        },
      ],
      milestones: [
        {
          code: 'CE-GEO-03',
          title: 'Index Properties',
          goalIndex: 0,
          kind: 'study',
          startDate: '2026-12-07',
          dueDate: '2026-12-08',
          estimateDays: 2,
          policy: 'movable',
        },
        {
          code: 'CE-GEO-04',
          title: 'Shear Strength of Soils',
          goalIndex: 0,
          kind: 'study',
          startDate: '2026-12-09',
          dueDate: '2026-12-14',
          estimateDays: 4,
          policy: 'movable',
        },
        {
          code: 'CE-GEO-05',
          title: 'Compaction of Soils',
          goalIndex: 0,
          kind: 'study',
          startDate: '2026-12-16',
          dueDate: '2026-12-16',
          estimateDays: 1,
          policy: 'movable',
        },
        {
          code: 'DSA-DBMS',
          title: 'DBMS Core Companion',
          goalIndex: 1,
          kind: 'study',
          startDate: '2026-12-18',
          dueDate: '2026-12-18',
          estimateDays: 0.5,
          policy: 'movable',
        },
      ],
      dependencies: [
        { predecessorCode: 'CE-GEO-03', successorCode: 'CE-GEO-04' },
      ],
      capacities,
    })
    .expect(201);

  // Buffer-absorbed delay: CE-GEO-03 finishes late at EOD Dec 9 -> cascade preview & approve
  await request(app.getHttpServer())
    .post('/progress')
    .set('Cookie', cookie)
    .send({
      milestoneCode: 'CE-GEO-03',
      kind: 'completion',
      actualDate: '2026-12-09',
      unitsDelta: 2,
      completed: true,
      clientRequestId: 'demo-geo3-done',
    })
    .expect(200);

  const cascadePreview = (
    await request(app.getHttpServer())
      .post('/plans/preview')
      .set('Cookie', cookie)
      .expect(200)
  ).body as { proposalId: string; preview: unknown };

  await request(app.getHttpServer())
    .post(`/plans/proposals/${cascadePreview.proposalId}/approve`)
    .set('Cookie', cookie)
    .send({
      idempotencyKey: 'demo-approve-cascade',
      approvalReason: 'Absorb Dec 9 delay using Dec 15 contingency day',
    })
    .expect(200);

  // 2. CE Chapters: CE-GEO-04 (4/4 lectures, 17/25 workbook after correction, Q18 next, confidence 4) & CE-GEO-05 (completed with 1 pending revision)
  const ch4 = (
    await request(app.getHttpServer())
      .post('/ce/chapters')
      .set('Cookie', cookie)
      .send({
        subject: 'Geotechnical Engineering',
        chapterOrder: 4,
        code: 'CE-GEO-04',
        title: 'Shear Strength of Soils',
        syllabusScope: 'Mohr-Coulomb failure envelope, triaxial & direct shear tests',
        sourceReference: 'Development fixture (not official curriculum)',
        isVerifiedCurriculum: false,
        milestoneCode: 'CE-GEO-04',
      })
      .expect(201)
  ).body as { id: string };

  const lec4 = (
    await request(app.getHttpServer())
      .post(`/ce/chapters/${ch4.id}/assignments`)
      .set('Cookie', cookie)
      .send({
        kind: 'lectures',
        resourceName: 'Geotech Lectures',
        itemRange: 'L1-L4',
        targetCount: 4,
        completedCount: 3,
        bookmark: 'L4',
      })
      .expect(201)
  ).body as { id: string };

  const wb4 = (
    await request(app.getHttpServer())
      .post(`/ce/chapters/${ch4.id}/assignments`)
      .set('Cookie', cookie)
      .send({
        kind: 'workbook',
        resourceName: 'Soil Workbook',
        itemRange: 'Q1-Q25',
        targetCount: 25,
        completedCount: 13,
        bookmark: 'Q14',
      })
      .expect(201)
  ).body as { id: string };

  const burst = (
    await request(app.getHttpServer())
      .post('/ce/sessions')
      .set('Cookie', cookie)
      .send({
        chapterId: ch4.id,
        actualDate: '2026-12-10',
        manualConfidence: 4,
        note: 'Finished L4 and solved workbook set',
        clientRequestId: 'demo-ch4-burst',
        items: [
          { assignmentId: lec4.id, inputMode: 'delta', value: 1 },
          {
            assignmentId: wb4.id,
            inputMode: 'delta',
            value: 5,
            flaggedItems: ['Q16'],
          },
        ],
      })
      .expect(200)
  ).body as { session: { id: string } };

  await request(app.getHttpServer())
    .patch(`/ce/sessions/${burst.session.id}`)
    .set('Cookie', cookie)
    .send({
      clientRequestId: 'demo-ch4-corr',
      note: 'Corrected 5 -> 4 new questions',
      items: [{ assignmentId: wb4.id, inputMode: 'delta', value: 4 }],
    })
    .expect(200);

  const ch5 = (
    await request(app.getHttpServer())
      .post('/ce/chapters')
      .set('Cookie', cookie)
      .send({
        subject: 'Geotechnical Engineering',
        chapterOrder: 5,
        code: 'CE-GEO-05',
        title: 'Compaction of Soils',
        syllabusScope: 'Standard & modified Proctor tests, OMC & MDD',
        sourceReference: 'Development fixture (not official curriculum)',
        milestoneCode: 'CE-GEO-05',
      })
      .expect(201)
  ).body as { id: string };

  await request(app.getHttpServer())
    .post(`/ce/chapters/${ch5.id}/assignments`)
    .set('Cookie', cookie)
    .send({
      kind: 'workbook',
      resourceName: 'Compaction Workbook',
      targetCount: 10,
      completedCount: 10,
    })
    .expect(201);

  await request(app.getHttpServer())
    .post(`/ce/chapters/${ch5.id}/complete`)
    .set('Cookie', cookie)
    .send({ actualDate: '2026-12-16', intervalDays: 3, revisionEstimateDays: 0.5 })
    .expect(200);

  // 3. Placement Striver Sheet (50 problems, 20 solved across 4 weeks including quiet week -> 5/wk pace, 6/wk required)
  const sheetRes = (
    await request(app.getHttpServer())
      .post('/placement/sheets')
      .set('Cookie', cookie)
      .send({
        code: 'striver-demo-50',
        title: 'Striver SDE Sheet (Demo Fixture)',
        sourceLabel: 'Striver Sheet (Test Fixture)',
        isFixture: true,
        startDate: '2026-12-01',
        targetDate: '2027-02-01',
        problems: Array.from({ length: 50 }, (_, idx) => ({
          problemCode: `STR-${String(idx + 1).padStart(2, '0')}`,
          section: idx < 25 ? 'Arrays & Hashing' : 'Graphs & DP',
          position: idx + 1,
          title: `Striver Problem ${idx + 1}`,
          sourceUrl: `https://example.com/striver/${idx + 1}`,
          flaggedForRevisit: idx === 2,
        })),
      })
      .expect(201)
  ).body as { sheet: { id: string } };

  // Seed 20 solves (with quiet week 2) as of Dec 28 snapshot, or 6 solves as of Dec 7:
  // Use Dec 28 forecast example on a dedicated summary call + Dec 7 active week
  await request(app.getHttpServer())
    .post('/placement/sessions')
    .set('Cookie', cookie)
    .send({
      sheetId: sheetRes.sheet.id,
      actualDate: '2026-12-02',
      clientRequestId: 'demo-dsa-w1',
      attempts: Array.from({ length: 10 }, (_, i) => ({
        problemCode: `STR-${String(i + 1).padStart(2, '0')}`,
        outcome: 'solved_independently',
      })),
    })
    .expect(200);

  await request(app.getHttpServer())
    .post('/placement/sessions')
    .set('Cookie', cookie)
    .send({
      sheetId: sheetRes.sheet.id,
      actualDate: '2026-12-16',
      clientRequestId: 'demo-dsa-w3',
      attempts: Array.from({ length: 5 }, (_, i) => ({
        problemCode: `STR-${String(i + 11).padStart(2, '0')}`,
        outcome: 'solved_independently',
      })),
    })
    .expect(200);

  await request(app.getHttpServer())
    .post('/placement/sessions')
    .set('Cookie', cookie)
    .send({
      sheetId: sheetRes.sheet.id,
      actualDate: '2026-12-23',
      clientRequestId: 'demo-dsa-w4',
      attempts: Array.from({ length: 5 }, (_, i) => ({
        problemCode: `STR-${String(i + 16).padStart(2, '0')}`,
        outcome: 'solved_independently',
      })),
    })
    .expect(200);

  // 4. Social: Rhea (pinned, idea + completed promise + confirmed Sunday lunch) & Isha (open promise + tentative walk)
  const rhea = (
    await request(app.getHttpServer())
      .post('/social/people')
      .set('Cookie', cookie)
      .send({ name: 'Rhea', stage: 'close', rating: 5, pinnedToHome: true })
      .expect(201)
  ).body as { id: string };

  const isha = (
    await request(app.getHttpServer())
      .post('/social/people')
      .set('Cookie', cookie)
      .send({ name: 'Isha', stage: 'friend', rating: 4 })
      .expect(201)
  ).body as { id: string };

  await request(app.getHttpServer())
    .post('/social/plans')
    .set('Cookie', cookie)
    .send({
      personId: rhea.id,
      kind: 'idea',
      description: 'Visit science museum',
    })
    .expect(201);

  const rheaBook = (
    await request(app.getHttpServer())
      .post('/social/plans')
      .set('Cookie', cookie)
      .send({
        personId: rhea.id,
        kind: 'promise',
        scheduledDate: '2026-12-12',
        description: 'Send the book',
      })
      .expect(201)
  ).body as { id: string };

  await request(app.getHttpServer())
    .post('/social/interactions')
    .set('Cookie', cookie)
    .send({
      personId: rhea.id,
      actualDate: '2026-12-12',
      experience: 'Sent the book and caught up briefly.',
      privateReflection: 'Keep this private reflection out of planning and Hagen.',
      completePlanId: rheaBook.id,
      newPlan: {
        kind: 'confirmed',
        scheduledDate: '2026-12-13',
        description: 'Sunday lunch',
      },
      clientRequestId: 'demo-rhea-inter',
    })
    .expect(200);

  await request(app.getHttpServer())
    .post('/social/plans')
    .set('Cookie', cookie)
    .send({
      personId: isha.id,
      kind: 'promise',
      scheduledDate: '2026-12-12',
      description: 'Share soil mechanics notes',
    })
    .expect(201);

  await request(app.getHttpServer())
    .post('/social/plans')
    .set('Cookie', cookie)
    .send({
      personId: isha.id,
      kind: 'tentative',
      scheduledDate: '2026-12-13',
      description: 'Sunday walk',
    })
    .expect(201);

  // 5. Capture real API read models & Hagen runs
  const [
    authMe,
    planBase,
    planCurrent,
    planCompare,
    calendarAll,
    calendarCe,
    ceHome,
    ceChaptersList,
    ceChapter4Detail,
    ceChapter5Detail,
    ceReadiness,
    placementSummaryDec28,
    socialPeopleByWeek,
    socialHome,
    weeklyReview,
  ] = await Promise.all([
    request(app.getHttpServer()).get('/auth/me').set('Cookie', cookie).expect(200),
    request(app.getHttpServer()).get('/plans/base').set('Cookie', cookie).expect(200),
    request(app.getHttpServer()).get('/plans/current').set('Cookie', cookie).expect(200),
    request(app.getHttpServer()).get('/plans/compare').set('Cookie', cookie).expect(200),
    request(app.getHttpServer()).get('/calendar?from=2026-12-07&to=2026-12-19').set('Cookie', cookie).expect(200),
    request(app.getHttpServer()).get('/calendar?from=2026-12-07&to=2026-12-19&workspace=ce').set('Cookie', cookie).expect(200),
    request(app.getHttpServer()).get('/ce/home').set('Cookie', cookie).expect(200),
    request(app.getHttpServer()).get('/ce/chapters').set('Cookie', cookie).expect(200),
    request(app.getHttpServer()).get(`/ce/chapters/${ch4.id}`).set('Cookie', cookie).expect(200),
    request(app.getHttpServer()).get(`/ce/chapters/${ch5.id}`).set('Cookie', cookie).expect(200),
    request(app.getHttpServer()).get('/ce/readiness').set('Cookie', cookie).expect(200),
    request(app.getHttpServer()).get(`/placement/summary?sheetId=${sheetRes.sheet.id}&asOf=2026-12-28`).set('Cookie', cookie).expect(200),
    request(app.getHttpServer()).get('/social/people-by-week?from=2026-12-07&to=2026-12-14').set('Cookie', cookie).expect(200),
    request(app.getHttpServer()).get('/social/home').set('Cookie', cookie).expect(200),
    request(app.getHttpServer()).get('/weekly-review').set('Cookie', cookie).expect(200),
  ]);

  // Hagen: Thursday (2026-12-10) already free vs Friday (2026-12-11) move needed
  const hagenAlreadyFree = (
    await request(app.getHttpServer())
      .post('/hagen/runs')
      .set('Cookie', cookie)
      .send({
        trigger: 'free_text',
        originalRequest: 'Can I keep Thursday 2026-12-10 free?',
        runInline: true,
      })
      .expect(202)
  ).body;

  const hagenFriday = (
    await request(app.getHttpServer())
      .post('/hagen/runs')
      .set('Cookie', cookie)
      .send({
        trigger: 'free_text',
        originalRequest: 'Can I keep Friday free?',
        runInline: true,
      })
      .expect(202)
  ).body;

  // Separate protected-target-at-risk example from pure scheduler
  const protectedTargetAtRiskExample = computeSchedule({
    mode: 'forecast',
    goals: [
      {
        id: 'g-prot',
        title: 'Protected Syllabus Target',
        targetDate: '2026-12-11',
        isProtected: true,
      },
    ],
    milestones: [
      {
        id: 'm-risk',
        code: 'CE-RISK',
        title: 'Slipped Chapter',
        goalId: 'g-prot',
        kind: 'study',
        status: 'pending',
        completedOn: null,
        startDate: '2026-12-10',
        dueDate: '2026-12-11',
        originalEstimateDays: 3,
        remainingEstimateDays: 3,
        policy: 'movable',
        allocatedDays: {},
      },
    ],
    dependencies: [],
    capacities: [
      { date: '2026-12-10', capacityUnits: 1, purpose: 'study' },
      { date: '2026-12-11', capacityUnits: 1, purpose: 'study' },
      { date: '2026-12-12', capacityUnits: 1, purpose: 'study' },
      { date: '2026-12-13', capacityUnits: 1, purpose: 'study' },
    ],
  });

  const demoBundle = {
    generatedAt: '2026-12-07T10:00:00+05:30',
    asOfDate: '2026-12-07',
    proseSourceNote:
      'All Hagen narrative text is labelled fake-gemini-adapter-prose; all dates, counts, slack, and forecasts are scheduler/domain-computed.',
    authMe: authMe.body,
    planBase: planBase.body,
    planCurrent: planCurrent.body,
    planCompare: planCompare.body,
    calendarAll: calendarAll.body,
    calendarCe: calendarCe.body,
    ceHome: ceHome.body,
    ceChapters: ceChaptersList.body,
    ceChapter4Detail: ceChapter4Detail.body,
    ceChapter5Detail: ceChapter5Detail.body,
    ceReadiness: ceReadiness.body,
    placementSummary: placementSummaryDec28.body,
    socialPeopleByWeek: socialPeopleByWeek.body,
    socialHome: socialHome.body,
    weeklyReview: weeklyReview.body,
    hagenAlreadyFree,
    hagenFriday,
    protectedTargetAtRiskExample,
  };

  const outDir = path.resolve(process.cwd(), 'docs/design');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, 'demo-week.json'),
    JSON.stringify(demoBundle, null, 2),
  );
  fs.writeFileSync(
    path.join(outDir, 'demo-week.js'),
    `window.DOCKSTATION_DEMO = ${JSON.stringify(demoBundle, null, 2)};\n`,
  );

  await app.close();
  console.log('Generated docs/design/demo-week.json and demo-week.js');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
