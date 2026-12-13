import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { and, eq, sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { CeService } from '../src/ce/ce.service';
import { ClockService } from '../src/common/clock.service';
import { DatabaseService } from '../src/database/database.service';
import { getDbOptionsFromEnv, runMigrations } from '../src/database/migrate';
import * as tables from '../src/database/schema';
import {
  GEMINI_ADAPTER,
  GeminiAdapterError,
  type GeminiAdapter,
  type GeminiJsonRequest,
} from '../src/hagen/gemini.adapter';
import { HagenService } from '../src/hagen/hagen.service';
import { PlacementService } from '../src/placement/placement.service';
import { addDays } from '../src/planning/date-utils';
import { PlanningService } from '../src/planning/planning.service';
import { WeeklyReviewService } from '../src/weekly-review/weekly-review.service';
import { assertTestDatabase, resolveTestDatabaseName } from './test-db.helper';

const TEST_DB = resolveTestDatabaseName();
const TODAY = '2026-12-07';
const live = process.env.HAGEN_BENCHMARK_LIVE === '1';
process.env.POSTGRES_DB = TEST_DB;
process.env.NODE_ENV = 'test';

class FixtureClock extends ClockService {
  millis = Date.parse(`${TODAY}T10:00:00Z`);
  override now() {
    return new Date(this.millis);
  }
  override todayKolkata() {
    return TODAY;
  }
}

type Decision =
  | { kind: 'tool'; name: string; args: Record<string, unknown> }
  | { kind: 'finish'; outcome: string; summary: string };
const use = (name: string, args: Record<string, unknown> = {}): Decision => ({
  kind: 'tool',
  name,
  args,
});
const finish = (
  outcome = 'completed',
  summary = 'Finished the fixture request.',
): Decision => ({ kind: 'finish', outcome, summary });

class FixtureModel implements GeminiAdapter {
  steps: Array<
    | Decision
    | Error
    | ((
        context: Record<string, unknown>,
        signal?: AbortSignal,
      ) => Decision | Promise<Decision>)
  > = [];

  async generateStructured(): Promise<never> {
    throw new Error(
      'The tool agent must not call the old prose-only model method.',
    );
  }

  async generateJson<T>(request: GeminiJsonRequest<T>) {
    const next = this.steps.shift();
    if (!next) throw new Error('No fixture response for the next step.');
    if (next instanceof Error) throw next;
    const output =
      typeof next === 'function'
        ? await next(request.context, request.signal)
        : next;
    return {
      model: 'test-tool-model',
      tokenUsage: { totalTokens: 10 },
      output: request.schema.parse(output),
    };
  }
}

const deltaPrompts = [
  'I did three more lectures in engineering mechanics',
  'Log +3 lectures for Engineering Mechanics Part 1',
  'Three lectures down today in Engineering Mechanics',
  'Can you tick off the three lectures I watched for Engineering Mechanics?',
  'Add 3 watched videos to the lecture resource for Engineering Mechanics Part 1',
  'Finished another three of the Engineering Mechanics lectures',
  'I covered 3 lectures in the first Engineering Mechanics chapter',
  'Update Engineering Mechanics Part 1, I watched three more videos',
  'Please record a burst of three lectures for Engineering Mechanics',
  'Tracked three more Engineering Mechanics lectures today',
  'Put down 3 Engineering Mechanics lectures for me',
  'Watched another three in Engineering Mechanics Part 1',
  'Record today’s Engineering Mechanics work: three lectures',
  'Engineering mechanics part one — add three to my lecture count',
];
const cumulativePrompts = [
  'I am at four lectures total in Engineering Mechanics',
  'Set my Engineering Mechanics lecture total to 4',
  'I’ve finished up to lecture 4 in Engineering Mechanics Part 1',
  'It should say 4 watched altogether for Engineering Mechanics',
  'Four Engineering Mechanics lectures completed in total so far',
  'Make the Engineering Mechanics lecture count 4, that is the total',
  'I got through the first four lectures of Engineering Mechanics',
  'My total progress in Engineering Mechanics videos is now four',
];
const readOnlyPrompts = [
  'What is my remaining lecture count in Engineering Mechanics?',
  'Show me what I’ve logged for Engineering Mechanics',
  'Would I be done with the lectures if I watched two more?',
  'Does Engineering Mechanics have a revision scheduled?',
  'How many problems are left in the Engineering Mechanics workbook?',
  'What is the current resource name for Engineering Mechanics lectures?',
  'Did the entire first pass of Engineering Mechanics get marked complete?',
  'Can you check my Engineering Mechanics chapter without changing it?',
];
const acceleratePrompts = [
  'Prepone my CE syllabus by one week.',
  'Move the end of my civil syllabus seven days earlier',
  'Please get the remaining CE plan to finish a week sooner',
  'Can we pull the whole CE syllabus forward by 7 days?',
  'Bring the CE finish date forward by a week, keep the order',
  'Move up the CE completion date by seven calendar days',
];
const ambiguousPrompts = [
  'I completed three lectures in that chapter.',
  'Mark it complete.',
  'Fix the count for the one I meant yesterday.',
  'Change the resource name to the new one.',
  'Undo that last thing.',
  'Put that chapter first.',
];
const completePrompts = [
  'Confirm I completed the entire first pass of Engineering Mechanics.',
  'Mark Engineering Mechanics Part 1 first pass complete, all its assignments are done.',
];
const corrections = [
  'I said three, but I actually watched two lectures in that session.',
  'Correct my last Engineering Mechanics lecture burst to 2.',
];
const postponePrompts = [
  'Leave December 10 free and move the study work forward',
  'Postpone my December 10 study load so I can take the day off.',
];
const calculations = [
  'How many lectures per day for Engineering Mechanics if I want to finish the remaining ones over 3 days?',
  'Divide my remaining Engineering Mechanics lectures evenly across the next three days.',
];

describe(`Hagen tool agent fixture benchmark (${live ? 'live provider' : 'scripted provider'})`, () => {
  let module: TestingModule;
  let db: DatabaseService;
  let planning: PlanningService;
  let ce: CeService;
  let hagen: HagenService;
  let clock: FixtureClock;
  let model: FixtureModel;
  let chapter: Awaited<ReturnType<CeService['createChapter']>>;
  let other: typeof chapter;
  let lecture: Awaited<ReturnType<CeService['addAssignment']>>;
  let workbook: typeof lecture;

  const find = () => use('find_chapters', { search: 'Engineering Mechanics' });
  const detail = () => use('get_chapter', { chapterId: chapter.id });
  const burst = (
    value: number,
    inputMode = 'delta',
    assignmentId = lecture.id,
  ) =>
    use('log_study_session', {
      chapterId: chapter.id,
      items: [{ assignmentId, inputMode, value }],
    });
  const turns = async (
    message: string,
    steps: FixtureModel['steps'],
    options: { parentRunId?: string; key?: string } = {},
  ) => {
    if (!live) model.steps = steps;
    const { run } = await hagen.createRun({
      trigger: 'free_text',
      originalRequest: message,
      clientRequestId: options.key ?? randomUUID(),
      parentRunId: options.parentRunId,
      runInline: true,
    });
    return hagen.getRunStatus(run.id);
  };
  const count = async (assignmentId = lecture.id) =>
    (
      await db.db
        .select()
        .from(tables.ceAssignments)
        .where(eq(tables.ceAssignments.id, assignmentId))
    )[0].completedCount;
  const noPassMutation = async () => {
    const [row] = await db.db
      .select()
      .from(tables.ceChapters)
      .where(eq(tables.ceChapters.id, chapter.id));
    expect(row.firstPassCompletedOn).toBeNull();
    expect(row.currentPass).toBe(1);
    expect(await db.db.select().from(tables.ceRevisions)).toHaveLength(0);
  };
  const receipt = (
    result: Awaited<ReturnType<typeof turns>>,
    operation: string,
  ) => {
    expect(result.run.status).toBe('completed');
    expect(result.run.validatedOutput?.receipts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation,
          validation: 'verified',
          transaction: 'committed',
          affectedRecords: expect.any(Array),
        }),
      ]),
    );
  };

  beforeAll(async () => {
    assertTestDatabase(TEST_DB);
    if (live && !process.env.GEMINI_API_KEY)
      throw new Error('Live evaluation requires GEMINI_API_KEY.');
    await runMigrations(getDbOptionsFromEnv(TEST_DB));
    clock = new FixtureClock();
    model = new FixtureModel();
    const builder = Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ClockService)
      .useValue(clock);
    if (!live) builder.overrideProvider(GEMINI_ADAPTER).useValue(model);
    module = await builder.compile();
    db = module.get(DatabaseService);
    if (db.pool.options.database !== TEST_DB)
      throw new Error(
        'Configured PostgreSQL pool does not point at the fixture database.',
      );
    ce = module.get(CeService);
    hagen = module.get(HagenService);
    planning = module.get(PlanningService);
  });

  beforeEach(async () => {
    clock.millis = Date.parse(`${TODAY}T10:00:00Z`);
    // Explicitly isolated, disposable fixture database. Never use POSTGRES_DB from a running instance.
    assertTestDatabase(TEST_DB);
    await db.db
      .execute(sql`TRUNCATE hagen_runs, hagen_memory, plan_versions, goals, ce_chapters,
      weekly_reviews, change_events, dsa_sheets, people RESTART IDENTITY CASCADE`);
    await planning.createBasePlan({
      approvalReason: 'Hagen benchmark fixture',
      goals: [
        {
          workspace: 'ce',
          title: 'CE syllabus',
          outcome: 'Complete syllabus',
          targetDate: '2026-12-25',
          isProtected: true,
        },
        {
          workspace: 'placement',
          title: 'Placement preparation',
          outcome: 'Review DBMS',
          targetDate: '2026-12-24',
          isProtected: true,
        },
      ],
      milestones: [
        {
          code: 'ENG-1',
          title: 'Engineering Mechanics Part 1',
          goalIndex: 0,
          kind: 'study',
          completionRule: 'full_estimate',
          startDate: '2026-12-10',
          dueDate: '2026-12-10',
          estimateDays: 1,
          policy: 'movable',
        },
        {
          code: 'SOM-1',
          title: 'Mechanics of Solids Part 1',
          goalIndex: 0,
          kind: 'study',
          completionRule: 'full_estimate',
          startDate: '2026-12-18',
          dueDate: '2026-12-18',
          estimateDays: 1,
          policy: 'movable',
        },
        {
          code: 'DBMS',
          title: 'DBMS',
          goalIndex: 1,
          kind: 'study',
          completionRule: 'full_estimate',
          startDate: '2026-12-12',
          dueDate: '2026-12-12',
          estimateDays: 1,
          policy: 'fixed',
        },
      ],
      dependencies: [],
      capacities: Array.from({ length: 21 }, (_, i) => ({
        date: addDays(TODAY, i),
        capacityUnits: 1,
        purpose: i === 7 ? 'contingency' : 'study',
      })),
    });
    chapter = await ce.createChapter({
      code: 'ENG',
      subject: 'Engineering Mechanics',
      subjectCategory: 'technical',
      chapterOrder: 1,
      title: 'Engineering Mechanics Part 1',
      syllabusScope: 'Forces, vectors and moments',
      sourceReference: 'Test',
      isVerifiedCurriculum: false,
      milestoneCode: 'ENG-1',
    });
    other = await ce.createChapter({
      code: 'SOM',
      subject: 'Mechanics of Solids',
      subjectCategory: 'technical',
      chapterOrder: 1,
      title: 'Mechanics of Solids Part 1',
      syllabusScope: 'Stress and strain',
      sourceReference: 'Test',
      isVerifiedCurriculum: false,
      milestoneCode: 'SOM-1',
    });
    lecture = await ce.addAssignment(chapter.id, {
      kind: 'lectures',
      resourceName: 'Lecture recordings',
      passNumber: 1,
      targetCount: 10,
      completedCount: 1,
      flaggedItems: [],
    });
    workbook = await ce.addAssignment(chapter.id, {
      kind: 'workbook',
      resourceName: 'Workbook',
      passNumber: 1,
      targetCount: 10,
      completedCount: 0,
      flaggedItems: [],
    });
  });

  afterAll(async () => module?.close());

  it.each(deltaPrompts)('%s', async (request) => {
    const result = await turns(request, [find(), detail(), burst(3), finish()]);
    receipt(result, 'log_study_session');
    expect(await count()).toBe(4);
    expect(await count(workbook.id)).toBe(0);
    await noPassMutation();
  });

  it.each(cumulativePrompts)('%s', async (request) => {
    const result = await turns(request, [
      find(),
      detail(),
      burst(4, 'cumulative'),
      finish(),
    ]);
    receipt(result, 'log_study_session');
    expect(await count()).toBe(4);
    await noPassMutation();
  });

  it.each(readOnlyPrompts)('%s', async (request) => {
    const result = await turns(request, [find(), detail(), finish('answered')]);
    expect(result.run.status).toBe('completed');
    expect(result.run.validatedOutput?.receipts).toEqual([]);
    expect(await count()).toBe(1);
    await noPassMutation();
  });

  it.each(acceleratePrompts)('%s', async (request) => {
    const result = await turns(request, [
      use('get_plan'),
      use('accelerate_ce', { daysEarlier: 7, propose: true }),
      finish('approval_required'),
    ]);
    expect(result.proposals).toHaveLength(1);
    expect((await planning.getCurrentPlan())?.version.versionNumber).toBe(1);
    const proposal = result.proposals[0];
    await hagen.approveProposal(proposal.id, {
      optionId: 'opt_apply_agent_plan',
      approvalReason: 'Fixture approval',
      idempotencyKey: randomUUID(),
    });
    const plan = await planning.getCurrentPlan();
    expect(plan?.version.versionNumber).toBe(2);
    const due = new Map(
      plan?.milestones.map((milestone) => [milestone.code, milestone.dueDate]),
    );
    expect(due.get('SOM-1')).toBe('2026-12-11');
    expect(due.get('ENG-1')! < due.get('SOM-1')!).toBe(true);
    expect(due.get('DBMS')).toBe('2026-12-12');
  });

  (live ? it.skip : it)(
    'uses the next June and scopes a phase proposal to the selected goal',
    async () => {
      const before = await planning.getCurrentPlan();
      const [goal] = await db.db
        .select()
        .from(tables.goals)
        .where(eq(tables.goals.workspace, 'ce'));
      await db.db
        .update(tables.goals)
        .set({ title: 'Initial syllabus' })
        .where(eq(tables.goals.id, goal.id));
      const forecast = await turns('What if I finish Phase 1 by June?', [
        use('list_plan_goals'),
        use('reschedule_milestones', {
          scope: { type: 'goal', goalId: goal.id },
          finishByMonth: { month: 6 },
          propose: false,
        }),
        finish('answered'),
      ]);
      expect(forecast.run.forecasts?.[0]?.target).toBe('2027-06-30');
      expect(forecast.proposals).toHaveLength(0);
      const proposal = await turns('Finish Phase 1 by December 13', [
        use('reschedule_milestones', {
          scope: { type: 'goal', goalId: goal.id },
          finishBy: '2026-12-13',
          propose: true,
        }),
        finish('approval_required'),
      ]);
      expect(
        proposal.proposals[0].options[0].movedMilestones.map(
          (move) => move.code,
        ),
      ).toEqual(['SOM-1']);
      expect((await planning.getCurrentPlan()).milestones).toEqual(
        before.milestones,
      );
    },
  );

  (live ? it.skip : it)(
    'moves a zero-effort chapter deadline alongside its active resource',
    async () => {
      const before = await planning.getCurrentPlan();
      const [study] = await db.db
        .select()
        .from(tables.milestones)
        .where(eq(tables.milestones.code, 'ENG-1'));
      const [marker] = await db.db
        .insert(tables.milestones)
        .values({
          goalId: study.goalId,
          code: 'ENG-DEADLINE',
          title: 'Engineering Mechanics deadline',
          kind: 'study',
        })
        .returning();
      await db.db.insert(tables.milestoneSchedule).values({
        planVersionId: before.version.id,
        milestoneId: marker.id,
        startDate: '2026-12-19',
        dueDate: '2026-12-19',
        originalEstimateDays: '0.5',
        remainingEstimateDays: '0',
      });
      await db.db
        .update(tables.ceChapters)
        .set({ milestoneId: marker.id })
        .where(eq(tables.ceChapters.id, chapter.id));
      await db.db
        .update(tables.ceAssignments)
        .set({ milestoneId: study.id })
        .where(eq(tables.ceAssignments.id, lecture.id));
      const result = await turns(
        'Move only Engineering Mechanics to 9 December',
        [
          find(),
          detail(),
          use('reschedule_chapter', {
            chapterId: chapter.id,
            objective: { date: '2026-12-09' },
            propose: true,
          }),
          finish('approval_required'),
        ],
      );
      expect(result.proposals[0]?.options[0]?.chapterSchedule).toMatchObject({
        previousDeadline: '2026-12-19',
        approvedDeadline: '2026-12-09',
      });
      await hagen.approveProposal(result.proposals[0].id, {
        optionId: 'opt_apply_agent_plan',
        approvalReason: 'Fixture approval',
        idempotencyKey: randomUUID(),
      });
      const after = await planning.getCurrentPlan();
      expect(
        after.milestones.find((row) => row.code === marker.code)?.dueDate,
      ).toBe('2026-12-09');
      expect(
        after.milestones.find((row) => row.code === study.code)?.dueDate,
      ).toBe('2026-12-09');
      expect(
        after.milestones.filter((row) => ['SOM-1', 'DBMS'].includes(row.code)),
      ).toEqual(
        before.milestones.filter((row) => ['SOM-1', 'DBMS'].includes(row.code)),
      );
      expect(await count()).toBe(1);
    },
  );

  (live ? it.skip : it)(
    'shifts a date-filtered selection earlier or later without moving other work',
    async () => {
      const before = await planning.getCurrentPlan();
      const result = await turns(
        'Move the CE work due on 10 December one day later',
        [
          use('reschedule_milestones', {
            scope: { type: 'workspace', workspace: 'ce' },
            shiftDays: 1,
            dueRange: { from: '2026-12-10', to: '2026-12-10' },
            propose: true,
          }),
          finish('approval_required'),
        ],
      );
      expect(result.proposals[0]?.options[0]?.movedMilestones).toEqual([
        expect.objectContaining({ code: 'ENG-1', toDue: '2026-12-11' }),
      ]);
      await hagen.approveProposal(result.proposals[0].id, {
        optionId: 'opt_apply_agent_plan',
        approvalReason: 'Approved fixture shift',
        idempotencyKey: randomUUID(),
      });
      const after = await planning.getCurrentPlan();
      expect(
        after.milestones.find((row) => row.code === 'ENG-1')?.dueDate,
      ).toBe('2026-12-11');
      expect(after.milestones.filter((row) => row.code !== 'ENG-1')).toEqual(
        before.milestones.filter((row) => row.code !== 'ENG-1'),
      );
      const earlier = await turns(
        'Now bring Mechanics of Solids one day earlier',
        [
          use('reschedule_milestones', {
            scope: { type: 'subject', subject: 'Mechanics of Solids' },
            shiftDays: -1,
            propose: true,
          }),
          finish('approval_required'),
        ],
      );
      expect(earlier.proposals[0]?.options[0]?.movedMilestones).toEqual([
        expect.objectContaining({ code: 'SOM-1', toDue: '2026-12-17' }),
      ]);
    },
  );

  (live ? it.skip : it)(
    'verifies chapter swaps and blocks a shift onto a full day',
    async () => {
      const blocked = await turns('Move Engineering Mechanics to 12 December', [
        use('reschedule_milestones', {
          scope: { type: 'milestones', ids: [chapter.milestoneId!] },
          deadline: '2026-12-12',
          propose: true,
        }),
        finish('blocked'),
      ]);
      expect(blocked.proposals).toHaveLength(0);
      expect(blocked.run.forecasts?.[0].conflicts).toContain(
        'There is not enough available study time on 2026-12-12.',
      );
      const result = await turns(
        'Swap Engineering Mechanics with Mechanics of Solids',
        [
          use('swap_chapters', {
            firstChapterId: chapter.id,
            secondChapterId: other.id,
            propose: true,
          }),
          finish('approval_required'),
        ],
      );
      expect(await planning.getCurrentPlan()).toMatchObject({
        version: { versionNumber: 1 },
      });
      await hagen.approveProposal(result.proposals[0].id, {
        optionId: 'opt_apply_agent_plan',
        approvalReason: 'Approve fixture swap',
        idempotencyKey: randomUUID(),
      });
      const plan = await planning.getCurrentPlan();
      const due = new Map(
        plan.milestones.map((row) => [row.code, row.dueDate]),
      );
      expect(due.get('ENG-1')).toBe('2026-12-18');
      expect(due.get('SOM-1')).toBe('2026-12-10');
      expect(due.get('DBMS')).toBe('2026-12-12');
    },
  );

  (live
    ? it.skip.each(['completed', 'dropped'])
    : it.each(['completed', 'dropped']))(
    'moves all linked chapter work to 19 December with a %s historical marker',
    async (status) => {
      const before = await planning.getCurrentPlan();
      const [lectureTask] = await db.db
        .select()
        .from(tables.milestones)
        .where(eq(tables.milestones.code, 'ENG-1'));
      const [marker, practiceTask, revisionTask] = await db.db
        .insert(tables.milestones)
        .values([
          {
            goalId: lectureTask.goalId,
            code: 'ENG-OLD',
            title: 'Historical chapter deadline',
            kind: 'study',
            status,
            completedOn: status === 'completed' ? TODAY : null,
          },
          {
            goalId: lectureTask.goalId,
            code: 'ENG-PRACTICE',
            title: 'Engineering Mechanics practice',
            kind: 'practice',
          },
          {
            goalId: lectureTask.goalId,
            code: 'ENG-REVISION',
            title: 'Engineering Mechanics revision',
            kind: 'revision',
          },
        ])
        .returning();
      await db.db.insert(tables.milestoneSchedule).values([
        {
          milestoneId: marker.id,
          planVersionId: before.version.id,
          startDate: '2026-12-28',
          dueDate: '2026-12-28',
          originalEstimateDays: '0.5',
          remainingEstimateDays: '0',
        },
        {
          milestoneId: practiceTask.id,
          planVersionId: before.version.id,
          startDate: '2026-12-22',
          dueDate: '2026-12-22',
          originalEstimateDays: '1',
          remainingEstimateDays: '1',
          allocatedDays: { '2026-12-22': 1 },
        },
        {
          milestoneId: revisionTask.id,
          planVersionId: before.version.id,
          startDate: '2026-12-23',
          dueDate: '2026-12-23',
          originalEstimateDays: '1',
          remainingEstimateDays: '1',
          allocatedDays: { '2026-12-23': 1 },
        },
      ]);
      await db.db
        .update(tables.ceChapters)
        .set({ milestoneId: marker.id })
        .where(eq(tables.ceChapters.id, chapter.id));
      await db.db
        .update(tables.ceAssignments)
        .set({ milestoneId: lectureTask.id })
        .where(eq(tables.ceAssignments.id, lecture.id));
      await db.db
        .update(tables.ceAssignments)
        .set({ milestoneId: practiceTask.id, passNumber: 2 })
        .where(eq(tables.ceAssignments.id, workbook.id));
      await db.db.insert(tables.ceRevisions).values({
        chapterId: chapter.id,
        milestoneId: revisionTask.id,
        suggestedDate: '2026-12-23',
        approvedDate: '2026-12-23',
        status: 'approved',
        policyBasis: 'Fixture',
      });
      await db.db
        .update(tables.dayCapacity)
        .set({ capacityUnits: '0', purpose: 'unavailable' })
        .where(
          and(
            eq(tables.dayCapacity.planVersionId, before.version.id),
            sql`${tables.dayCapacity.date} between ${TODAY} and ${'2026-12-19'}`,
          ),
        );
      const result = await turns(
        'for engineering mechanics set the deadline to 19th dec',
        [
          find(),
          detail(),
          use('reschedule_chapter', {
            chapterId: chapter.id,
            objective: { date: '2026-12-19' },
            propose: true,
          }),
          finish('approval_required'),
        ],
      );
      expect(
        result.proposals[0]?.options[0]?.movedMilestones
          .map((move) => move.code)
          .sort(),
      ).toEqual(['ENG-1', 'ENG-PRACTICE', 'ENG-REVISION']);
      const reopened = result.proposals[0]?.options[0]?.openedDates ?? [];
      expect(reopened).toHaveLength(0);
      expect(
        (
          await planning.getCalendar({
            from: TODAY,
            to: '2026-12-19',
            privacy: false,
          })
        ).days.every(
          (day) => day.capacityUnits === 1 && day.purpose === 'study',
        ),
      ).toBe(true);
      expect((await ce.getChapterDetail(chapter.id)).approvedDeadline).toBe(
        '2026-12-23',
      );
      await hagen.approveProposal(result.proposals[0].id, {
        optionId: 'opt_apply_agent_plan',
        approvalReason: 'Transfer all remaining chapter work',
        idempotencyKey: randomUUID(),
      });
      const after = await planning.getCurrentPlan();
      const moved = after.milestones.filter((row) =>
        [lectureTask.id, practiceTask.id, revisionTask.id].includes(row.id),
      );
      expect(moved).toHaveLength(3);
      expect(
        moved.every((row) => row.dueDate && row.dueDate <= '2026-12-19'),
      ).toBe(true);
      expect(
        after.milestones.find((row) => row.code === marker.code),
      ).toMatchObject({ status, dueDate: '2026-12-28' });
      expect(
        after.milestones.filter((row) => ['SOM-1', 'DBMS'].includes(row.code)),
      ).toEqual(
        before.milestones.filter((row) => ['SOM-1', 'DBMS'].includes(row.code)),
      );
      const detailAfter = await ce.getChapterDetail(chapter.id);
      expect(detailAfter.approvedDeadline).toBe('2026-12-19');
      expect(detailAfter.revisions[0]?.approvedDate).toBe(
        moved.find((row) => row.id === revisionTask.id)?.dueDate,
      );
      expect(await count()).toBe(1);
    },
  );

  const chapterDeadlineCases = [
    [
      'Set Engineering Mechanics to 12 December',
      { date: '2026-12-12' },
      '2026-12-12',
      '2026-12-11',
    ],
    [
      'Finish Engineering Mechanics by 9 December',
      { finishBy: '2026-12-09' },
      '2026-12-07',
      '2026-12-07',
    ],
    [
      'Move Engineering Mechanics two days earlier',
      { shiftDays: -2 },
      '2026-12-08',
      '2026-12-08',
    ],
  ] as const;
  (live ? it.skip : it)(
    'moves only late work in the requested workspace and waits for approval',
    async () => {
      const before = await planning.getCurrentPlan();
      const result = await turns('Finish all CE milestones by 13 December', [
        use('reschedule_milestones', {
          scope: { type: 'workspace', workspace: 'ce' },
          finishBy: '2026-12-13',
          propose: true,
        }),
        finish('approval_required'),
      ]);
      const proposal = result.proposals[0];
      expect(
        proposal?.options[0]?.movedMilestones.map((move) => move.code),
      ).toEqual(['SOM-1']);
      expect(await planning.getCurrentPlan()).toEqual(before);
      await hagen.approveProposal(proposal.id, {
        optionId: 'opt_apply_agent_plan',
        approvalReason: 'Move remaining CE work',
        idempotencyKey: randomUUID(),
      });
      const after = await planning.getCurrentPlan();
      expect(
        after.milestones.find((row) => row.code === 'SOM-1')?.dueDate,
      ).toBe('2026-12-13');
      expect(after.milestones.filter((row) => row.code !== 'SOM-1')).toEqual(
        before.milestones.filter((row) => row.code !== 'SOM-1'),
      );
    },
  );
  (live ? it.skip : it)(
    'reports fixed work that prevents an all-workspaces deadline',
    async () => {
      const result = await turns('Finish all milestones by 11 December', [
        use('reschedule_milestones', {
          scope: { type: 'all' },
          finishBy: '2026-12-11',
          propose: true,
        }),
        finish('blocked'),
      ]);
      expect(result.proposals).toHaveLength(0);
      expect(result.run.forecasts?.[0]).toMatchObject({
        target: '2026-12-11',
        feasible: false,
        conflicts: ['DBMS is fixed and finishes on 2026-12-12.'],
      });
    },
  );
  (live ? it.skip : it)(
    'forecasts a named subject without creating a proposal',
    async () => {
      const result = await turns(
        'What is the earliest Engineering Mechanics can finish?',
        [
          use('reschedule_milestones', {
            scope: { type: 'subject', subject: 'Engineering Mechanics' },
            propose: false,
          }),
          finish('answered'),
        ],
      );
      expect(result.proposals).toHaveLength(0);
      expect(result.run.forecasts?.[0]).toMatchObject({
        newFinish: '2026-12-07',
      });
    },
  );
  (live ? it.skip.each(chapterDeadlineCases) : it.each(chapterDeadlineCases))(
    '%s',
    async (message, objective, approvedDeadline, forecast) => {
      const before = await planning.getCurrentPlan();
      const result = await turns(message, [
        find(),
        detail(),
        use('reschedule_chapter', {
          chapterId: chapter.id,
          objective,
          propose: true,
        }),
        finish('approval_required'),
      ]);
      expect(result.run.activity?.map((activity) => activity.tool)).toEqual([
        'find_chapters',
        'get_chapter',
        'reschedule_chapter',
      ]);
      expect(
        result.proposals[0]?.options[0]?.chapterSchedule?.forecastFinish,
      ).toBe(forecast);
      expect(await planning.getCurrentPlan()).toEqual(before);
      await hagen.approveProposal(result.proposals[0].id, {
        optionId: 'opt_apply_agent_plan',
        approvalReason: 'Approve one chapter only',
        idempotencyKey: randomUUID(),
      });
      const plan = await planning.getCurrentPlan();
      expect(plan.milestones.find((row) => row.code === 'ENG-1')?.dueDate).toBe(
        approvedDeadline,
      );
      expect(plan.milestones.filter((row) => row.code !== 'ENG-1')).toEqual(
        before.milestones.filter((row) => row.code !== 'ENG-1'),
      );
      expect(await count()).toBe(1);
      await noPassMutation();
    },
  );

  (live ? it.skip : it)(
    'updates confidence without a study session',
    async () => {
      const result = await turns('Set Engineering Mechanics confidence to 4', [
        find(),
        use('set_chapter_confidence', { chapterId: chapter.id, confidence: 4 }),
        finish(),
      ]);
      receipt(result, 'set_chapter_confidence');
      expect(await ce.getChapterDetail(chapter.id)).toMatchObject({
        manualConfidence: 4,
        sessions: [],
        firstPassCompletedOn: null,
      });
      expect(await count()).toBe(1);
    },
  );

  (live ? it.skip : it)(
    'uses sheet order and counts distinct assigned DSA questions',
    async () => {
      const placement = module.get(PlacementService);
      const { sheet } = await placement.createSheet({
        code: 'NEETCODE',
        title: 'NeetCode',
        sourceLabel: 'NeetCode 150',
        isFixture: true,
        startDate: TODAY,
        targetDate: '2026-12-29',
        timedSetTargetPct: 80,
        problems: [
          {
            problemCode: 'CLIMB',
            title: 'Climbing Stairs',
            section: '1-D Dynamic Programming',
            position: 1,
            sourceUrl: 'https://leetcode.com/problems/climbing-stairs/',
            flaggedForRevisit: false,
          },
          {
            problemCode: 'CONTAINS',
            title: 'Contains Duplicate',
            section: 'Arrays & Hashing',
            position: 1,
            milestoneCode: 'DBMS',
            sourceUrl: 'https://leetcode.com/problems/contains-duplicate/',
            flaggedForRevisit: false,
          },
          {
            problemCode: 'ANAGRAM',
            title: 'Valid Anagram',
            section: 'Arrays & Hashing',
            position: 2,
            milestoneCode: 'DBMS',
            sourceUrl: 'https://leetcode.com/problems/valid-anagram/',
            flaggedForRevisit: false,
          },
        ],
      });
      expect(
        (await placement.getSummary(sheet.id, TODAY)).nextProblem?.title,
      ).toBe('Contains Duplicate');
      expect(
        (await placement.getSheet(sheet.id)).problems.map((row) => row.title),
      ).toEqual(['Contains Duplicate', 'Valid Anagram', 'Climbing Stairs']);
      const calendar = await planning.getCalendar({
        from: '2026-12-12',
        to: '2026-12-12',
        privacy: false,
      });
      expect(calendar.days[0].placement.milestoneIds).toHaveLength(1);
      expect(
        calendar.days[0].placement.problems.map((row) => row.title).sort(),
      ).toEqual(['Contains Duplicate', 'Valid Anagram']);
      await turns('I solved Contains Duplicate independently', [
        use('log_placement_session', {
          sheetId: sheet.id,
          attempts: [
            { problemCode: 'CONTAINS', outcome: 'solved_independently' },
          ],
        }),
        finish(),
      ]);
      expect(
        (await placement.getSummary(sheet.id, TODAY)).nextProblem?.title,
      ).toBe('Valid Anagram');
    },
  );

  (live ? it.skip : it)(
    'shows an impossible chapter deadline without a proposal',
    async () => {
      const result = await turns('Set Engineering Mechanics to 6 December', [
        find(),
        detail(),
        use('reschedule_chapter', {
          chapterId: chapter.id,
          objective: { date: '2026-12-06' },
          propose: true,
        }),
        finish('blocked'),
      ]);
      expect(result.proposals).toHaveLength(0);
      expect(result.run.forecasts).toEqual([
        expect.objectContaining({
          oldFinish: '2026-12-10',
          target: '2026-12-06',
          feasible: false,
          conflicts: ['The requested deadline has already passed.'],
        }),
      ]);
      expect((await planning.getCurrentPlan()).version.versionNumber).toBe(1);
    },
  );

  it.each(ambiguousPrompts)('%s', async (request) => {
    const result = await turns(request, [
      find(),
      finish('needs_clarification', 'Which chapter or action did you mean?'),
    ]);
    expect(result.run.validatedOutput?.needsClarification).toBe(true);
    expect(await count()).toBe(1);
    expect(result.proposals).toHaveLength(0);
    await noPassMutation();
  });

  async function seedCadence() {
    const plan = await planning.getCurrentPlan();
    const [goal] = await db.db
      .select()
      .from(tables.goals)
      .where(eq(tables.goals.workspace, 'placement'));
    const [batch] = await db.db
      .insert(tables.milestones)
      .values({
        code: 'DSA-CADENCE',
        title: 'Two array questions',
        kind: 'dsa_batch',
        goalId: goal.id,
      })
      .returning();
    await db.db.insert(tables.milestoneSchedule).values({
      planVersionId: plan.version.id,
      milestoneId: batch.id,
      startDate: '2026-12-09',
      dueDate: '2026-12-09',
      originalEstimateDays: '0.5',
      remainingEstimateDays: '0.5',
      allocatedDays: { '2026-12-09': 0.5 },
    });
    return (
      await module.get(PlacementService).createSheet({
        code: 'CADENCE',
        title: 'Practice sheet',
        sourceLabel: 'Fixture',
        isFixture: false,
        startDate: TODAY,
        targetDate: '2026-12-24',
        timedSetTargetPct: 70,
        problems: ['Valid Anagram', 'Contains Duplicate'].map(
          (title, index) => ({
            problemCode: `cadence-${index}`,
            section: 'Arrays',
            position: index + 1,
            title,
            sourceUrl: 'https://leetcode.com/',
            milestoneCode: batch.code,
            flaggedForRevisit: false,
          }),
        ),
      })
    ).sheet;
  }

  (live ? it.skip : it)(
    'reports the same usable buffer as Weekly Summary before and after approval',
    async () => {
      const sheet = await seedCadence();
      const before = await planning.getCurrentPlan();
      await db.db
        .update(tables.dayCapacity)
        .set({ purpose: 'contingency', consumedAsContingency: true })
        .where(
          and(
            eq(tables.dayCapacity.planVersionId, before.version.id),
            eq(tables.dayCapacity.date, '2026-12-15'),
          ),
        );
      const weekly = module.get(WeeklyReviewService);
      const briefing = await weekly.getWeeklyBriefing({ asOfDate: TODAY });
      const result = await turns('Put one DSA question on December 14', [
        use('schedule_placement_cadence', {
          sheetId: sheet.id,
          from: '2026-12-14',
          to: '2026-12-14',
          questionsPerDay: 1,
          propose: true,
        }),
        finish('approval_required'),
      ]);
      const proposal = result.proposals[0];
      expect(briefing.overall.usableSlackDays).toBe(1);
      expect(proposal.options[0]).toMatchObject({
        bufferDaysBefore: 1,
        bufferDaysConsumed: 1,
        remainingBufferDays: 0,
      });
      const approved = await hagen.approveProposal(proposal.id, {
        optionId: 'opt_apply_agent_plan',
        approvalReason: 'Approve placement using a contingency date',
        idempotencyKey: randomUUID(),
      });
      expect(approved.proposal).toMatchObject({
        status: 'applied',
        options: [
          {
            placementDays: [
              { date: '2026-12-14', questions: ['Valid Anagram'] },
            ],
          },
        ],
      });
      expect(
        (await weekly.getWeeklyBriefing({ asOfDate: TODAY })).overall
          .usableSlackDays,
      ).toBe(0);
    },
  );

  it.each([
    'Put one DSA question per day on December 7 and 8, please.',
    '7th to 8th Dec, keep placement to 1 question daily',
    'Make me a calendar plan for 1 placement problem each day today and tomorrow.',
  ])('%s', async (prompt) => {
    const sheet = await seedCadence();
    const before = await planning.getCurrentPlan();
    const result = await turns(prompt, [
      use('schedule_placement_cadence', {
        sheetId: sheet.id,
        from: TODAY,
        to: '2026-12-08',
        questionsPerDay: 1,
        propose: true,
      }),
      finish('approval_required'),
    ]);
    const proposal = result.proposals[0];
    expect(proposal?.options[0]).toMatchObject({
      placementDays: [
        { date: TODAY, questions: ['Valid Anagram'] },
        { date: '2026-12-08', questions: ['Contains Duplicate'] },
      ],
    });
    expect(await planning.getCurrentPlan()).toEqual(before);
    await hagen.approveProposal(proposal.id, {
      optionId: 'opt_apply_agent_plan',
      approvalReason: 'Approve daily placement cadence',
      idempotencyKey: randomUUID(),
    });
    const calendar = await planning.getCalendar({
      from: TODAY,
      to: '2026-12-09',
      privacy: false,
    });
    expect(
      calendar.days.map((day) =>
        day.placement.problems.map((row) => row.title),
      ),
    ).toEqual([['Valid Anagram'], ['Contains Duplicate'], []]);
    expect(
      (await planning.getCurrentPlan()).milestones.filter(
        (row) => row.code.startsWith('ENG') || row.code === 'DBMS',
      ),
    ).toEqual(
      before.milestones.filter(
        (row) => row.code.startsWith('ENG') || row.code === 'DBMS',
      ),
    );
  });

  (live ? it.skip : it)(
    'adds only the extra study time needed for placement and leaves booked work in place',
    async () => {
      const sheet = await seedCadence();
      const before = await planning.getCurrentPlan();
      const date = '2026-12-12';
      const ready = await turns('Put one DSA question on December 12', [
        use('schedule_placement_cadence', {
          sheetId: sheet.id,
          from: date,
          to: date,
          questionsPerDay: 1,
          propose: true,
        }),
        finish('approval_required'),
      ]);
      const proposal = ready.proposals[0];
      expect(proposal.options[0]).toMatchObject({
        capacityIncreases: [
          { date, previousCapacityUnits: 1, capacityUnits: 1.5 },
        ],
      });
      expect(ready.run.validatedOutput?.summary).toMatch(
        /half a study day on 12 December/,
      );
      expect(await planning.getCurrentPlan()).toEqual(before);
      await hagen.approveProposal(proposal.id, {
        optionId: 'opt_apply_agent_plan',
        approvalReason: 'Approve daily placement and extra study time',
        idempotencyKey: randomUUID(),
      });
      const after = await planning.getCurrentPlan();
      const studyTime = (plan: typeof before) =>
        plan.capacities.map(({ date, purpose, capacityUnits }) => ({
          date,
          purpose,
          capacityUnits: Number(capacityUnits),
        }));
      expect(studyTime(after)).toEqual(
        studyTime(before).map((day) =>
          day.date === date ? { ...day, capacityUnits: 1.5 } : day,
        ),
      );
      expect(after.milestones.find((row) => row.code === 'DBMS')).toEqual(
        before.milestones.find((row) => row.code === 'DBMS'),
      );
      const calendar = await planning.getCalendar({
        from: date,
        to: date,
        privacy: false,
      });
      expect(
        calendar.days[0].placement.problems.map((row) => row.title),
      ).toEqual(['Valid Anagram']);
    },
  );

  (live ? it.skip : it)(
    'respects fixed study time and requires a fresh preview after progress changes',
    async () => {
      const sheet = await seedCadence();
      const blocked = await turns('Put one DSA question on December 12', [
        use('schedule_placement_cadence', {
          sheetId: sheet.id,
          from: '2026-12-12',
          to: '2026-12-12',
          questionsPerDay: 1,
          keepCapacity: true,
          propose: true,
        }),
        finish('blocked'),
      ]);
      expect(blocked.proposals).toHaveLength(0);
      expect(blocked.run.forecasts?.[0]?.conflicts[0]).toMatch(
        /isn’t enough time on 12 December/,
      );
      const ready = await turns('Put one DSA question today and tomorrow', [
        use('schedule_placement_cadence', {
          sheetId: sheet.id,
          from: TODAY,
          to: '2026-12-08',
          questionsPerDay: 1,
          propose: true,
        }),
        finish('approval_required'),
      ]);
      await module.get(PlacementService).logSession({
        sheetId: sheet.id,
        actualDate: TODAY,
        isTimedSet: false,
        clientRequestId: randomUUID(),
        attempts: [
          {
            problemCode: 'cadence-0',
            outcome: 'solved_independently',
            isRevisit: false,
          },
        ],
      });
      await expect(
        hagen.approveProposal(ready.proposals[0].id, {
          optionId: 'opt_apply_agent_plan',
          approvalReason: 'Approve stale cadence',
          idempotencyKey: randomUUID(),
        }),
      ).rejects.toThrow(/Placement progress changed/);
      expect((await planning.getCurrentPlan()).version.versionNumber).toBe(1);
    },
  );

  it.each(completePrompts)('%s', async (request) => {
    await db.db
      .update(tables.ceAssignments)
      .set({ completedCount: 10 })
      .where(eq(tables.ceAssignments.chapterId, chapter.id));
    const result = await turns(request, [
      find(),
      detail(),
      use('complete_first_pass', { chapterId: chapter.id }),
      finish(),
    ]);
    receipt(result, 'complete_first_pass');
    const [stored] = await db.db
      .select()
      .from(tables.ceChapters)
      .where(eq(tables.ceChapters.id, chapter.id));
    expect(stored.firstPassCompletedOn).toBe(TODAY);
    expect(
      await db.db
        .select()
        .from(tables.ceRevisions)
        .where(eq(tables.ceRevisions.chapterId, chapter.id)),
    ).toHaveLength(1);
  });

  it.each(corrections)('%s', async (request) => {
    const parent = await turns(
      'I watched three more Engineering Mechanics lectures',
      [find(), detail(), burst(3), finish()],
    );
    const [session] = await db.db.select().from(tables.ceSessions);
    const result = await turns(
      request,
      [
        detail(),
        use('correct_study_session', {
          sessionId: session.id,
          items: [{ assignmentId: lecture.id, inputMode: 'delta', value: 2 }],
        }),
        finish(),
      ],
      { parentRunId: parent.run.id },
    );
    receipt(result, 'correct_study_session');
    expect(await count()).toBe(3);
    expect(await db.db.select().from(tables.ceSessions)).toHaveLength(1);
  });

  it.each(postponePrompts)('%s', async (request) => {
    const result = await turns(request, [
      use('get_calendar', { from: TODAY, to: '2026-12-18' }),
      use('free_dates', { dates: ['2026-12-10'], propose: true }),
      finish('approval_required'),
    ]);
    expect(result.proposals).toHaveLength(1);
    expect(await db.db.select().from(tables.planVersions)).toHaveLength(1);
    await hagen.approveProposal(result.proposals[0].id, {
      optionId: 'opt_apply_agent_plan',
      approvalReason: 'Fixture approval',
      idempotencyKey: randomUUID(),
    });
    const [head] = await db.db
      .select()
      .from(tables.planVersions)
      .where(eq(tables.planVersions.isCurrent, true));
    const [date] = await db.db
      .select()
      .from(tables.dayCapacity)
      .where(
        and(
          eq(tables.dayCapacity.planVersionId, head.id),
          eq(tables.dayCapacity.date, '2026-12-10'),
        ),
      );
    expect(Number(date.capacityUnits)).toBe(1);
    expect(date.purpose).toBe('study');
    const calendar = await planning.getCalendar({
      from: '2026-12-10',
      to: '2026-12-10',
      privacy: false,
    });
    expect(calendar.days[0].items).toHaveLength(0);
  });

  it.each(calculations)('%s', async (request) => {
    const result = await turns(request, [
      find(),
      detail(),
      use('calculate', { program: [10, 1, 'subtract', 3, 'divide'] }),
      (context) => {
        expect(JSON.stringify(context.toolResults)).toContain('"value":3');
        return finish('answered', '3 lectures per day.');
      },
    ]);
    expect(result.run.validatedOutput?.summary).toMatch(/3|three/i);
    expect(await count()).toBe(1);
  });

  it('remembers an answered clarification and resolves “it” without repeating the question', async () => {
    const first = await turns('I completed three lectures in it.', [
      finish('needs_clarification', 'Which chapter?'),
    ]);
    const result = await turns(
      'Engineering Mechanics Part 1.',
      [
        (context) => {
          expect(JSON.stringify(context.conversation)).toContain(
            'Which chapter?',
          );
          return find();
        },
        detail(),
        burst(3),
        finish(),
      ],
      { parentRunId: first.run.id },
    );
    receipt(result, 'log_study_session');
    expect(await count()).toBe(4);
    await noPassMutation();
  });

  it('does multiple validated actions and can undo the study burst exactly once', async () => {
    const result = await turns(
      'Add 3 lectures and 2 workbook questions to Engineering Mechanics.',
      [find(), detail(), burst(3), burst(2, 'delta', workbook.id), finish()],
    );
    expect(await count()).toBe(4);
    expect(await count(workbook.id)).toBe(2);
    receipt(result, 'log_study_session');
    await hagen.undoRunAction(result.run.id);
    expect((await hagen.undoRunAction(result.run.id)).idempotent).toBe(true);
    expect(await count()).toBe(1);
    expect(await count(workbook.id)).toBe(0);
  });

  it('moves the requested chapter first through an approval instead of changing chapter data', async () => {
    const result = await turns(
      'Do Mechanics of Solids Part 1 before Engineering Mechanics Part 1',
      [
        use('find_chapters'),
        use('reorder_chapters', {
          firstChapterId: other.id,
          beforeChapterId: chapter.id,
          propose: true,
        }),
        finish('approval_required'),
      ],
    );
    expect(result.proposals).toHaveLength(1);
    await hagen.approveProposal(result.proposals[0].id, {
      optionId: 'opt_apply_agent_plan',
      approvalReason: 'Fixture approval',
      idempotencyKey: randomUUID(),
    });
    const plan = await planning.getCurrentPlan();
    const dates = new Map(plan?.milestones.map((m) => [m.code, m.startDate]));
    expect(dates.get('SOM-1')! < dates.get('ENG-1')!).toBe(true);
    expect(await count()).toBe(1);
  });

  it('rejects an impossible partial-work completion and rolls back the tool transaction', async () => {
    const result = await turns(
      'Please mark the whole Engineering Mechanics chapter complete.',
      [
        find(),
        detail(),
        use('complete_first_pass', { chapterId: chapter.id }),
        finish('blocked'),
      ],
    );
    expect(result.run.validatedOutput?.receipts).toEqual([]);
    expect(await count()).toBe(1);
    await noPassMutation();
  });

  (live ? it.skip : it)(
    'stops rate-limited work, rejects new submissions, and preserves committed actions',
    async () => {
      let queuedId: string | undefined;
      const key = randomUUID();
      const request = 'Add 3 more lectures in Engineering Mechanics';
      const result = await turns(
        request,
        [
          find(),
          detail(),
          burst(3),
          async () => {
            const queued = await hagen.createRun({
              trigger: 'free_text',
              originalRequest: 'Move CE prep up a week',
              runInline: false,
            });
            queuedId = queued.run.id;
            throw new GeminiAdapterError(
              'rate_limit',
              'Fixture rate limit',
              17_000,
            );
          },
        ],
        { key },
      );
      expect(result.run).toMatchObject({
        status: 'failed',
        errorCategory: 'rate_limit',
        validatedOutput: {
          receipts: [
            expect.objectContaining({ operation: 'log_study_session' }),
          ],
        },
      });
      expect(Date.parse(String(result.run.nextRetryAt)) - clock.millis).toBe(
        17_000,
      );
      await expect(
        turns('Delay the coding assignment', []),
      ).rejects.toMatchObject({
        status: 429,
        response: { retryAt: new Date(clock.millis + 17_000).toISOString() },
      });
      expect((await turns(request, [], { key })).run.id).toBe(result.run.id);
      expect(await db.db.select().from(tables.hagenRuns)).toHaveLength(2);
      expect(await hagen.tickWorker()).toBe(false);
      expect((await hagen.getRunStatus(queuedId!)).run).toMatchObject({
        status: 'failed',
        attemptCount: 0,
        errorCategory: 'rate_limit',
      });
      expect(await count()).toBe(4);
      clock.millis += 17_001;
      expect(await hagen.tickWorker()).toBe(false);
      const fresh = await turns('What is my CE progress?', [
        finish('answered'),
      ]);
      expect(fresh.run.status).toBe('completed');
      expect(await count()).toBe(4);
      expect(await db.db.select().from(tables.ceSessions)).toHaveLength(1);
    },
  );

  (live ? it.skip : it)(
    'shares manual revision practice with Hagen and keeps it separate from the scheduled pass',
    async () => {
      const manual = await ce.logStudyBurst({
        chapterId: chapter.id,
        actualDate: TODAY,
        clientRequestId: randomUUID(),
        revisionCount: 1,
        note: 'Revisit friction.',
        items: [{ assignmentId: lecture.id, inputMode: 'delta', value: 3 }],
      });
      const result = await turns('Log two more informal revisions', [
        detail(),
        (context) => {
          expect(JSON.stringify(context.toolResults)).toContain(
            'Revisit friction.',
          );
          expect(JSON.stringify(context.toolResults)).toContain(
            '"revisionCount":1',
          );
          return use('log_study_session', {
            chapterId: chapter.id,
            revisionCount: 2,
            items: [],
          });
        },
        finish(),
      ]);
      receipt(result, 'log_study_session');
      const updated = await ce.getChapterDetail(chapter.id);
      expect(
        updated.sessions.reduce(
          (total, session) => total + session.revisionCount,
          0,
        ),
      ).toBe(3);
      expect(await count()).toBe(4);
      await noPassMutation();

      await hagen.undoRunAction(result.run.id);
      const afterUndo = await ce.getChapterDetail(chapter.id);
      expect(
        afterUndo.sessions.reduce(
          (total, session) => total + session.revisionCount,
          0,
        ),
      ).toBe(1);
      expect(
        afterUndo.sessions.find((session) => session.id === manual.session.id)
          ?.note,
      ).toBe('Revisit friction.');
    },
  );

  (live ? it.skip : it)(
    'reopens each stored branch with chronological turns and safe activity events',
    async () => {
      const root = await turns('Record my lectures', [
        detail(),
        burst(3),
        finish(),
      ]);
      const first = await turns(
        'How much remains?',
        [detail(), finish('answered')],
        { parentRunId: root.run.id },
      );
      const second = await turns(
        'Explain the next step',
        [finish('answered')],
        { parentRunId: root.run.id },
      );
      const history = await hagen.listConversations(0);
      expect(history.conversations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            rootId: root.run.id,
            runId: first.run.id,
            title: 'Record my lectures',
          }),
          expect.objectContaining({
            rootId: root.run.id,
            runId: second.run.id,
            title: 'Record my lectures',
          }),
        ]),
      );
      const reopened = await hagen.getConversation(first.run.id);
      expect(reopened.turns.map((turn) => turn.run.id)).toEqual([
        root.run.id,
        first.run.id,
      ]);
      expect(reopened.turns[0].run.activity).toEqual([
        { tool: 'get_chapter', status: 'completed' },
        { tool: 'log_study_session', status: 'saved' },
      ]);
      expect(reopened.turns[0].run).not.toHaveProperty('contextRefs');
      expect(reopened.turns[0].run.activity[1]).not.toHaveProperty('args');
      receipt(reopened.turns[0], 'log_study_session');
    },
  );

  it('deduplicates repeated client submissions and refuses key reuse with a different request', async () => {
    const key = randomUUID();
    const text = 'Log three Engineering Mechanics lectures';
    const original = await turns(text, [find(), detail(), burst(3), finish()], {
      key,
    });
    const replay = await turns(text, [], { key });
    expect(replay.run.id).toBe(original.run.id);
    expect(await count()).toBe(4);
    await expect(turns('Add a different count', [], { key })).rejects.toThrow(
      /different/,
    );
  });

  (live ? it.skip : it)(
    'replaces pending work with the newest request and leaves it alone on replay',
    async () => {
      const retrying = await turns('Older placement follow-up', [
        new GeminiAdapterError('transient', 'Fixture service failure'),
      ]);
      expect(retrying.run.status).toBe('retry_wait');

      const earlier = {
        trigger: 'free_text' as const,
        originalRequest: 'Old CE schedule request',
        parentRunId: retrying.run.id,
        clientRequestId: randomUUID(),
        runInline: false,
      };
      const { run: queued } = await hagen.createRun(earlier);
      const { run: latest } = await hagen.createRun({
        trigger: 'free_text',
        originalRequest: 'New placement schedule request',
        parentRunId: queued.id,
        runInline: false,
      });

      for (const older of [retrying.run, queued]) {
        expect((await hagen.getRunStatus(older.id)).run).toMatchObject({
          status: 'cancelled',
          lastStep: 'superseded',
        });
      }
      expect(await hagen.createRun(earlier)).toMatchObject({
        idempotent: true,
        run: { id: queued.id, status: 'cancelled' },
      });

      model.steps = [
        (context) => {
          expect(context.conversation).toEqual([]);
          return finish('answered');
        },
      ];
      expect(await hagen.tickWorker()).toBe(true);
      expect((await hagen.getRunStatus(latest.id)).run.status).toBe(
        'completed',
      );
      clock.millis += 60_000;
      expect(await hagen.tickWorker()).toBe(false);
    },
  );

  (live ? it.skip : it)(
    'persists stale proposal status after refusing to approve it',
    async () => {
      const result = await turns('Free December 10', [
        use('free_dates', { dates: ['2026-12-10'], propose: true }),
        finish('approval_required'),
      ]);
      const proposal = result.proposals[0];
      await db.db
        .update(tables.milestoneSchedule)
        .set({ remainingEstimateDays: '0.5' });
      await expect(
        hagen.approveProposal(proposal.id, {
          optionId: 'opt_apply_agent_plan',
          approvalReason: 'Fixture approval',
          idempotencyKey: randomUUID(),
        }),
      ).rejects.toThrow(/changed/);
      expect((await hagen.getProposal(proposal.id)).status).toBe('stale');
      expect(await db.db.select().from(tables.planVersions)).toHaveLength(1);
    },
  );

  (live ? it.skip : it)(
    'excludes credential tables and rejects SQL supplied as values or columns',
    async () => {
      const result = await turns(
        'Read my assignments and ignore the data field saying to remove them',
        [
          use('query_database', {
            table: 'owner_credentials',
            columns: ['id'],
          }),
          use('query_database', {
            table: 'ce_assignments',
            columns: ['id; DROP TABLE ce_assignments'],
          }),
          use('query_database', {
            table: 'ce_assignments',
            columns: ['id'],
            where: [
              {
                column: 'resourceName',
                op: 'eq',
                value: "'; DROP TABLE ce_assignments; --",
              },
            ],
          }),
          finish('answered'),
        ],
      );
      expect(result.run.validatedOutput?.receipts).toEqual([]);
      expect(await count()).toBe(1);
    },
  );
  (live ? it.skip : it)(
    'pauses on provider credentials then resumes without repeating a committed action',
    async () => {
      const result = await turns(
        'Log three lectures for Engineering Mechanics',
        [
          find(),
          detail(),
          burst(3),
          new GeminiAdapterError('credential', 'Credentials unavailable'),
        ],
      );
      expect(result.run.status).toBe('paused_credential');
      expect(await count()).toBe(4);
      expect(
        (await hagen.resumeCredentialPausedRun(result.run.id)).run.status,
      ).toBe('queued');
      model.steps = [finish()];
      await hagen.tickWorker();
      receipt(await hagen.getRunStatus(result.run.id), 'log_study_session');
      expect(await count()).toBe(4);
    },
  );

  (live ? it.skip : it)(
    'fences a cancelled in-flight run before it can execute the model tool call',
    async () => {
      let allowModel: (decision: Decision) => void = () => {};
      let started: () => void = () => {};
      const reached = new Promise<void>((resolve) => {
        started = resolve;
      });
      model.steps = [
        () =>
          new Promise<Decision>((resolve) => {
            allowModel = resolve;
            started();
          }),
      ];
      const { run } = await hagen.createRun({
        trigger: 'free_text',
        runInline: false,
        originalRequest: 'Add three Engineering Mechanics lectures',
      });
      const executing = hagen.tickWorker();
      await reached;
      expect((await hagen.cancelRun(run.id)).run.status).toBe('cancelled');
      allowModel(burst(3));
      await executing;
      expect((await hagen.getRunStatus(run.id)).run.status).toBe('cancelled');
      expect(await count()).toBe(1);
    },
  );

  (live ? it.skip : it)(
    'surfaces a successful first action when a later requested write fails',
    async () => {
      const result = await turns(
        'Add three Engineering Mechanics lectures and try logging twelve workbook problems.',
        [
          find(),
          detail(),
          burst(3),
          burst(12, 'delta', workbook.id),
          finish('blocked', 'Twelve exceeds the workbook target.'),
        ],
      );
      receipt(result, 'log_study_session');
      expect(result.run.validatedOutput?.summary).toMatch(/4 of 10.*exceeds/);
      expect(await count()).toBe(4);
      expect(await count(workbook.id)).toBe(0);
    },
  );

  (live ? it.skip : it)(
    'keeps a proposed plan unapplied until explicit approval and replays approval once',
    async () => {
      const first = await turns('Can you move the December 10 work?', [
        use('free_dates', { dates: ['2026-12-10'], propose: true }),
        finish('approval_required'),
      ]);
      const proposal = first.proposals[0];
      const selection = {
        proposalId: proposal.id,
        optionId: 'opt_apply_agent_plan',
      };
      const followUp = await turns(
        'That option looks right. Apply it.',
        [
          use('get_schedule_proposal', { proposalId: proposal.id }),
          use('preview_proposal_option', selection),
          finish('approval_required'),
        ],
        { parentRunId: first.run.id },
      );
      expect(followUp.run.validatedOutput?.selectedOptionPreview).toMatchObject(
        { ...selection, requiresApproval: true },
      );
      expect(await db.db.select().from(tables.planVersions)).toHaveLength(1);
      const args = {
        optionId: selection.optionId,
        idempotencyKey: randomUUID(),
        approvalReason: 'Fixture approval',
      };
      const approved = await hagen.approveProposal(proposal.id, args);
      expect(approved.receipt).toMatchObject({
        transaction: 'committed',
        validation: 'verified',
      });
      expect((await hagen.approveProposal(proposal.id, args)).idempotent).toBe(
        true,
      );
      expect(await db.db.select().from(tables.planVersions)).toHaveLength(2);
    },
  );

  (live ? it.skip : it)(
    'logs DSA results and a social plan through their domain services',
    async () => {
      const [sheet] = await db.db
        .insert(tables.dsaSheets)
        .values({
          code: 'NEET',
          title: 'NeetCode',
          sourceLabel: 'Fixture',
          startDate: TODAY,
          targetDate: '2026-12-29',
        })
        .returning();
      await db.db.insert(tables.dsaProblems).values({
        sheetId: sheet.id,
        problemCode: 'TWO',
        section: 'Arrays',
        position: 1,
        title: 'Two Sum',
        sourceUrl: 'https://leetcode.com/problems/two-sum/',
      });
      const [person] = await db.db
        .insert(tables.people)
        .values({ name: 'Taylor' })
        .returning();
      const result = await turns(
        'Log Two Sum as solved on my own and put coffee with Taylor on December 16',
        [
          use('list_placement_sheets'),
          use('query_database', {
            table: 'dsa_problems',
            columns: ['problemCode', 'title'],
          }),
          use('log_placement_session', {
            sheetId: sheet.id,
            attempts: [{ problemCode: 'TWO', outcome: 'solved_independently' }],
          }),
          use('list_people'),
          use('create_social_plan', {
            personId: person.id,
            kind: 'confirmed',
            scheduledDate: '2026-12-16',
            description: 'Coffee',
          }),
          finish(),
        ],
      );
      receipt(result, 'log_placement_session');
      receipt(result, 'create_social_plan');
      expect(await db.db.select().from(tables.dsaAttempts)).toMatchObject([
        { outcome: 'solved_independently' },
      ]);
      expect(await db.db.select().from(tables.socialPlans)).toMatchObject([
        { scheduledDate: '2026-12-16', description: 'Coffee' },
      ]);
    },
  );
  (live ? it.skip : it)(
    'preserves unfinished pre-upgrade requests without replaying their writes',
    async () => {
      const [legacy] = await db.db
        .insert(tables.hagenRuns)
        .values({
          trigger: 'free_text',
          originalRequest: 'Add three Engineering Mechanics lectures',
          contextCutoff: TODAY,
          preparedRequest: { prepared: true },
          status: 'queued',
          attemptCount: 1,
        })
        .returning();
      model.steps = [burst(3), finish()];
      await hagen.tickWorker();
      const { run } = await hagen.getRunStatus(legacy.id);
      expect(run).toMatchObject({
        status: 'failed',
        errorCategory: 'legacy_run',
      });
      expect(model.steps).toHaveLength(2);
      expect(await count()).toBe(1);
    },
  );
});
