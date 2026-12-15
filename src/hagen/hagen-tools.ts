import { Injectable } from '@nestjs/common';
import { and, asc, eq, ilike, inArray, or, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import * as ceSchemas from '../ce/ce.schemas';
import { CeService } from '../ce/ce.service';
import { AppConfigService } from '../config/app-config.service';
import { DatabaseService } from '../database/database.service';
import {
  ceAssignments,
  ceChapters,
  ceRevisions,
  ceSessions,
  ceSessionItems,
  dsaAttempts,
  dsaProblems,
  dsaSessions,
  hagenMemory,
  hagenProposals,
  milestones,
  people,
  planVersions,
  socialEntries,
  socialPlans,
} from '../database/schema';
import * as placementSchemas from '../placement/placement.schemas';
import {
  canonicalSolveDates,
  curriculum,
  curriculumRank,
  problemKey,
  uniqueQuestions,
} from '../placement/placement-curriculum';
import { PlacementService } from '../placement/placement.service';
import { addDays, diffDays } from '../planning/date-utils';
import {
  chapterDeadlineBlockers,
  chapterScheduleMembers,
} from '../planning/chapter-schedule';
import {
  chapterDeadlineAnchor,
  simulatePlanChange,
  type PlanChange,
} from '../planning/plan-change-simulation';
import { PlanningRepository } from '../planning/planning.repository';
import { localDateSchema } from '../planning/planning.schemas';
import { PlanningService } from '../planning/planning.service';
import { planPlacementCadence } from '../planning/placement-cadence';
import { planWholePlacementSheet } from '../planning/whole-placement-sheet';
import { halfDayUnitsSchema } from '../planning/planning.schemas';
import { computeSchedule } from '../planning/scheduler';
import { studyCapacity } from '../planning/study-capacity';
import * as socialSchemas from '../social/social.schemas';
import { SocialService } from '../social/social.service';
import { WeeklyReviewService } from '../weekly-review/weekly-review.service';
import { calculate, calculationSchema } from './hagen-calculator';
import type { HagenOptionSummary } from './hagen-proposal';
import { HagenMemoryService } from './hagen-memory.service';
import { createHagenMemorySchema } from './hagen.schemas';
import { pythonInput, runPython } from './hagen-python';
import { HagenReadDatabase } from './hagen-read-database';
import { inspectAgentSchema, selectSchema } from './hagen-select';

type Row = Record<string, unknown> & { id: string };
type AuditedTable =
  | typeof ceAssignments
  | typeof ceChapters
  | typeof ceRevisions
  | typeof ceSessions
  | typeof ceSessionItems
  | typeof dsaAttempts
  | typeof dsaProblems
  | typeof dsaSessions
  | typeof hagenMemory
  | typeof milestones
  | typeof people
  | typeof socialEntries
  | typeof socialPlans;
type Change = { table: string; id: string; previous: Row | null; updated: Row };
export type AgentProposal = {
  basePlanVersionId: string;
  factRevision: string;
  options: HagenOptionSummary[];
  scheduleProposalId?: string;
};
export type ToolResult = {
  data: unknown;
  changes?: Change[];
  proposal?: AgentProposal;
  selection?: {
    proposalId: string;
    optionId: string;
    label: string;
    recalculated: boolean;
    requiresApproval: boolean;
    movedMilestones: HagenOptionSummary['movedMilestones'];
    datesFreed: string[];
  };
};
export type ToolContext = {
  asOf: string;
  key: string;
  results: unknown[];
  signal?: AbortSignal;
};
type Tool = {
  description: string;
  schema: z.ZodType;
  run: (raw: unknown, ctx: ToolContext) => Promise<ToolResult>;
};
const uuid = z.string().uuid();
const page = {
  limit: z.number().int().min(1).max(40).default(20),
  offset: z.number().int().min(0).max(10000).default(0),
};
const empty = z.object({}).strict();
const dated = { actualDate: localDateSchema.optional() };
const bulkScopeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('goal'), goalId: uuid }).strict(),
  z
    .object({
      type: z.literal('workspace'),
      workspace: z.enum(['ce', 'placement', 'social']),
    })
    .strict(),
  z
    .object({
      type: z.literal('subject'),
      subject: z.string().trim().min(1).max(120),
    })
    .strict(),
  z
    .object({
      type: z.literal('milestones'),
      ids: z.array(uuid).min(1).max(60),
    })
    .strict(),
  z.object({ type: z.literal('all') }).strict(),
]);
const uniqueItems = (items: { assignmentId: string }[]) =>
  items.length <= 12 &&
  items.length === new Set(items.map((item) => item.assignmentId)).size;

function chapterStudyIds(
  chapter: Awaited<ReturnType<CeService['getChapterDetail']>>,
) {
  return [
    ...new Set(
      [
        chapter.milestoneId,
        ...chapter.assignments.map((row) => row.milestoneId),
        ...chapter.revisions
          .filter((row) => row.status === 'approved')
          .map((row) => row.milestoneId),
      ].filter((id): id is string => Boolean(id)),
    ),
  ];
}

function read<T extends z.ZodType>(
  schema: T,
  description: string,
  apply: (args: z.output<T>, ctx: ToolContext) => unknown,
) {
  return tool(schema, description, async (args, ctx) => ({
    data: await apply(args, ctx),
  }));
}

function tool<T extends z.ZodType>(
  schema: T,
  description: string,
  apply: (args: z.output<T>, ctx: ToolContext) => Promise<ToolResult>,
): Tool {
  return {
    schema,
    description,
    run: (raw, ctx) => apply(schema.parse(raw), ctx),
  };
}

function sanitizeRow(row: Row | null) {
  if (!row) return null;
  const result = { ...row };
  delete result.inputHash;
  delete result.clientRequestId;
  return result;
}

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

@Injectable()
export class HagenTools {
  constructor(
    private readonly database: DatabaseService,
    private readonly ce: CeService,
    private readonly placement: PlacementService,
    private readonly social: SocialService,
    private readonly planning: PlanningService,
    private readonly plans: PlanningRepository,
    private readonly weekly: WeeklyReviewService,
    private readonly memory: HagenMemoryService,
    private readonly config: AppConfigService,
    private readonly readDatabase: HagenReadDatabase,
  ) {}

  private async rows(
    table: AuditedTable,
    filter: SQL,
    lock = false,
  ): Promise<Row[]> {
    const query = this.database.db
      .select()
      .from(table)
      .where(filter)
      .orderBy(asc(table.id));
    return lock ? query.for('update') : query;
  }

  private async change(
    table: AuditedTable,
    name: string,
    after: Row,
    previous: Row | null = null,
  ): Promise<Change> {
    const [stored] = await this.rows(table, eq(table.id, after.id));
    expect(
      stored &&
        Object.keys(after).every(
          (key) => JSON.stringify(after[key]) === JSON.stringify(stored[key]),
        ),
      `Verification failed for ${name}. The action was rolled back.`,
    );
    return {
      table: name,
      id: stored.id,
      previous: sanitizeRow(previous),
      updated: sanitizeRow(stored)!,
    };
  }

  private assignments(ids: string[], lock = false) {
    return this.rows(ceAssignments, inArray(ceAssignments.id, ids), lock);
  }

  private async sessionChanges(
    sessionId: string,
    before: Row[],
    previousItems: Row[],
  ) {
    const after = await this.assignments(before.map((row) => row.id));
    const items = await this.rows(
      ceSessionItems,
      eq(ceSessionItems.sessionId, sessionId),
    );
    expect(
      after.length === before.length &&
        before.every((entry) =>
          items.some((item) => item.assignmentId === entry.id),
        ),
      'Session and assignment counts could not be verified.',
    );
    for (const row of after) {
      const total = (rows: Row[]) =>
        rows
          .filter((item) => item.assignmentId === row.id)
          .reduce((sum, item) => sum + Number(item.quantityDelta), 0);
      const previous = before.find((entry) => entry.id === row.id)!;
      expect(
        Number(row.completedCount) ===
          Number(previous.completedCount) + total(items) - total(previousItems),
        'The session did not produce the expected assignment counts.',
      );
    }
    return [
      ...(await Promise.all(
        after.map((row) =>
          this.change(
            ceAssignments,
            'ce_assignments',
            row,
            before.find((entry) => entry.id === row.id),
          ),
        ),
      )),
      ...(await Promise.all(
        items
          .filter((row) => after.some((entry) => entry.id === row.assignmentId))
          .map((row) =>
            this.change(
              ceSessionItems,
              'ce_session_items',
              row,
              previousItems.find((entry) => entry.id === row.id),
            ),
          ),
      )),
    ];
  }

  private async schedule(
    change: PlanChange,
    asOf: string,
    propose: boolean,
    scopeLabel?: string,
    bulkScope?: z.output<typeof bulkScopeSchema>,
    dueRange?: { from?: string; to?: string },
    openedDates?: NonNullable<HagenOptionSummary['openedDates']>,
  ) {
    const current = await this.plans.findCurrentPlanVersion();
    expect(current, 'There is no active Current Plan.');
    const snapshot = await this.plans.loadPlanSnapshot(current);
    const input = this.planning.toSchedulerInput(snapshot);
    if (openedDates?.length) {
      expect(
        change.type === 'chapter_deadline',
        'Reopening dates here requires a chapter reschedule.',
      );
      const openings = new Map(
        openedDates.map((day) => [day.date, day.capacityUnits]),
      );
      expect(
        openings.size === openedDates.length &&
          openedDates.every(
            ({ date }) =>
              date >= asOf &&
              snapshot.capacities.some(
                (day) =>
                  day.date === date &&
                  Number(day.capacityUnits) === 0 &&
                  day.purpose === 'unavailable',
              ),
          ),
        'Choose distinct current or future dates already marked unavailable with zero capacity.',
      );
      input.capacities = input.capacities.map((day) =>
        openings.has(day.date)
          ? { ...day, purpose: 'study', capacityUnits: openings.get(day.date)! }
          : day,
      );
    }
    expect(
      input.milestones.length <= 2000 && input.capacities.length <= 2500,
      'The active plan exceeds the simulation limit.',
    );
    if (change.type === 'accelerate_ce')
      change.goalIds = snapshot.goals
        .filter((goal) => goal.workspace === 'ce')
        .map((goal) => goal.id);
    if (change.type === 'chapter_deadline')
      change.milestoneIds = chapterScheduleMembers(input, change.milestoneIds);
    if (
      (change.type === 'bulk_deadline' || change.type === 'date_shift') &&
      bulkScope?.type === 'workspace'
    ) {
      const goalIds = new Set(
        snapshot.goals
          .filter((goal) => goal.workspace === bulkScope.workspace)
          .map((goal) => goal.id),
      );
      change.milestoneIds = input.milestones
        .filter((row) => goalIds.has(row.goalId))
        .map((row) => row.id);
    }
    if (
      (change.type === 'bulk_deadline' || change.type === 'date_shift') &&
      bulkScope?.type === 'goal'
    ) {
      const goal = snapshot.goals.find((row) => row.id === bulkScope.goalId);
      expect(goal, 'The selected goal is missing from the current plan.');
      scopeLabel = goal.title;
      change.milestoneIds = input.milestones
        .filter((row) => row.goalId === goal.id)
        .map((row) => row.id);
    }
    if (
      (change.type === 'bulk_deadline' || change.type === 'date_shift') &&
      bulkScope?.type === 'all'
    )
      change.milestoneIds = input.milestones.map((row) => row.id);
    if (
      (change.type === 'bulk_deadline' || change.type === 'date_shift') &&
      bulkScope?.type === 'milestones'
    )
      expect(
        change.milestoneIds.every((id) =>
          input.milestones.some((row) => row.id === id),
        ),
        'One or more selected milestones are missing from the current plan.',
      );
    if (
      dueRange &&
      (change.type === 'bulk_deadline' || change.type === 'date_shift')
    ) {
      const scoped = new Set(change.milestoneIds);
      change.milestoneIds = input.milestones
        .filter(
          (row) =>
            scoped.has(row.id) &&
            (!dueRange.from || row.dueDate >= dueRange.from) &&
            (!dueRange.to || row.dueDate <= dueRange.to),
        )
        .map((row) => row.id);
    }
    if (change.type === 'date_shift' && change.milestoneIds.length) {
      const markers = await this.rows(
        ceChapters,
        inArray(ceChapters.milestoneId, change.milestoneIds),
      );
      change.deadlineMarkers = markers
        .filter(
          (chapter) =>
            !chapter.firstPassCompletedOn &&
            typeof chapter.milestoneId === 'string',
        )
        .map((chapter) => chapter.milestoneId as string);
    }

    const simulate = (useReserve: boolean) => {
      let candidate = simulatePlanChange(input, change, asOf, useReserve);
      if (
        change.type === 'chapter_deadline' ||
        change.type === 'bulk_deadline'
      ) {
        const { target, finish } = candidate;
        if (
          !target ||
          !finish ||
          !candidate.output ||
          finish >= target ||
          (change.type === 'chapter_deadline' && 'finishBy' in change.objective)
        )
          return candidate;
        // Find the latest usable allocation without moving any other work.
        let low = 1;
        let high = diffDays(asOf, target);
        while (low <= high) {
          const offset = Math.floor((low + high) / 2);
          const trial = simulatePlanChange(
            input,
            change,
            asOf,
            useReserve,
            offset,
          );
          if (trial.output && trial.finish && trial.finish <= target) {
            candidate = trial;
            if (trial.finish === target) return candidate;
            low = offset + 1;
          } else {
            high = offset - 1;
          }
        }
        return candidate;
      }
      if (
        change.type !== 'accelerate_ce' ||
        !candidate.target ||
        !candidate.finish ||
        candidate.finish >= candidate.target
      )
        return candidate;
      const target = candidate.target;
      const targetGap = diffDays(candidate.finish, target);
      const initialOffset = Math.min(180, targetGap);
      for (
        let offset = initialOffset;
        offset > 0 && offset >= initialOffset - 14;
        offset--
      ) {
        const later = simulatePlanChange(
          input,
          change,
          asOf,
          useReserve,
          offset,
        );
        if (
          later.output &&
          later.finish &&
          later.finish <= target &&
          later.finish > candidate.finish!
        ) {
          candidate = later;
          if (later.finish === target) break;
        }
      }
      return candidate;
    };
    if (change.type === 'free_dates') {
      const scheduleDates = new Set(
        input.capacities.map((capacity) => capacity.date),
      );
      const uncovered = change.dates.filter((date) => !scheduleDates.has(date));
      expect(
        uncovered.length === 0,
        `The plan has no day-capacity records for ${uncovered.join(', ')}.`,
      );
    }
    const ordinary = simulate(false);
    const withReserve =
      !ordinary.output ||
      (change.type === 'chapter_deadline' &&
        ordinary.target !== null &&
        ordinary.finish !== ordinary.target) ||
      (ordinary.target && ordinary.finish && ordinary.finish > ordinary.target)
        ? simulate(true)
        : null;
    const best =
      withReserve?.output &&
      (!ordinary.output ||
        (change.type === 'chapter_deadline' && ordinary.target
          ? Boolean(
              withReserve.finish &&
              ordinary.finish &&
              (withReserve.finish <= ordinary.target ||
                (ordinary.finish > ordinary.target &&
                  withReserve.finish < ordinary.finish)),
            )
          : withReserve.daysGained > ordinary.daysGained))
        ? withReserve
        : ordinary;
    const targetMet =
      best.target && best.finish && (best.output || !best.conflicts.length)
        ? best.finish <= best.target
        : null;
    const approvedDeadline =
      change.type === 'chapter_deadline' &&
      targetMet &&
      !('finishBy' in change.objective)
        ? best.target
        : null;
    const output = best.output;
    let deadlineMilestoneId: string | undefined;
    if (output && change.type === 'chapter_deadline' && approvedDeadline) {
      const original = chapterDeadlineAnchor(input.milestones, change);
      const chapterMilestone = output.milestones.find(
        (row) => row.milestoneId === original?.id,
      );
      expect(
        chapterMilestone && original,
        'The proposed chapter schedule has no deadline milestone.',
      );
      deadlineMilestoneId = chapterMilestone.milestoneId;
      const goal = input.goals.find((entry) => entry.id === original.goalId);
      if (goal?.isProtected && approvedDeadline > goal.targetDate)
        return {
          data: {
            chapter: scopeLabel,
            oldFinish: best.oldFinish,
            target: best.target,
            newFinish: best.finish,
            targetMet: false,
            feasible: false,
            conflicts: [
              `The deadline must remain within the protected target of ${goal.targetDate}.`,
            ],
          },
        };
      const blocks = input.dependencies.flatMap((edge) => {
        if (
          edge.successorId === original.id &&
          !Object.keys(chapterMilestone.allocatedDays).length
        ) {
          const predecessor = input.milestones.find(
            (row) => row.id === edge.predecessorId,
          );
          const predicted = output.milestones.find(
            (row) => row.milestoneId === edge.predecessorId,
          );
          if (!predecessor || predecessor.status === 'dropped' || !predicted)
            return [];
          const finish =
            predecessor.completedOn ??
            Object.keys(predicted.allocatedDays).sort().at(-1) ??
            predicted.dueDate;
          if (approvedDeadline < addDays(finish, edge.handoffDays ?? 1))
            return [
              `This chapter’s deadline must follow ${predecessor.title}.`,
            ];
        }
        if (
          edge.predecessorId !== original.id ||
          Object.keys(chapterMilestone.allocatedDays).length
        )
          return [];
        const dependent = input.milestones.find(
          (row) => row.id === edge.successorId,
        );
        const planned = output.milestones.find(
          (row) => row.milestoneId === edge.successorId,
        );
        if (
          !dependent ||
          !planned ||
          ['completed', 'dropped'].includes(dependent.status) ||
          planned.startDate >= addDays(approvedDeadline, edge.handoffDays ?? 1)
        )
          return [];
        return [
          `${dependent.title} needs to start after this chapter’s deadline.`,
        ];
      });
      if (blocks.length)
        return {
          data: {
            chapter: scopeLabel,
            oldFinish: best.oldFinish,
            target: best.target,
            newFinish: best.finish,
            targetMet: false,
            feasible: false,
            conflicts: blocks,
          },
        };
      if (
        !Object.keys(chapterMilestone.allocatedDays).length &&
        chapterMilestone.startDate > approvedDeadline
      )
        chapterMilestone.startDate = approvedDeadline;
      chapterMilestone.dueDate = approvedDeadline;
      chapterMilestone.moved ||= original.dueDate !== approvedDeadline;
    }
    const datesFreed =
      change.type === 'free_dates' ? [...new Set(change.dates)] : [];
    const before = new Map(
      snapshot.schedules.map((row) => [row.milestoneId, row]),
    );
    const titles = new Map(input.milestones.map((row) => [row.id, row.title]));
    const changed =
      output?.milestones.filter((item) => {
        const old = before.get(item.milestoneId)!;
        const canonical = (days: Record<string, number>) =>
          JSON.stringify(Object.entries(days).sort());
        return (
          item.moved ||
          canonical(old.allocatedDays ?? {}) !== canonical(item.allocatedDays)
        );
      }) ?? [];
    const movedMilestones = changed.map((item) => {
      const old = before.get(item.milestoneId)!;
      return {
        code: item.code,
        title: titles.get(item.milestoneId),
        fromStart: old.startDate,
        fromDue: old.dueDate,
        toStart: item.startDate,
        toDue: item.dueDate,
      };
    });
    const label =
      change.type === 'accelerate_ce'
        ? `Finish CE ${best.daysGained} day(s) earlier on ${best.finish}`
        : change.type === 'reorder'
          ? 'Apply the requested chapter order'
          : change.type === 'chapter_deadline'
            ? output && targetMet === true
              ? `Move ${scopeLabel} to ${approvedDeadline ?? best.finish}`
              : `Schedule check for ${scopeLabel}`
            : change.type === 'bulk_deadline'
              ? targetMet === true
                ? change.repackOnTime
                  ? `Replan all remaining ${scopeLabel} work to finish by ${best.target}`
                  : `Finish ${scopeLabel} by ${best.target}`
                : `Schedule check for ${scopeLabel}`
              : change.type === 'date_shift'
                ? !output
                  ? `Schedule check for ${scopeLabel}`
                  : 'swap' in change.objective ||
                      'swapGroups' in change.objective
                    ? 'Swap the two milestone deadlines'
                    : 'deadline' in change.objective
                      ? `Set ${scopeLabel} to ${change.objective.deadline}`
                      : `Move ${scopeLabel} ${Math.abs(change.objective.shiftDays)} days ${change.objective.shiftDays < 0 ? 'earlier' : 'later'}`
                : `Free ${datesFreed.join(', ')}`;
    const canPropose = Boolean(
      propose &&
      output &&
      changed.length &&
      ((change.type !== 'chapter_deadline' &&
        change.type !== 'bulk_deadline') ||
        targetMet === true),
    );
    const chapterBlockers =
      change.type === 'chapter_deadline' &&
      best.target &&
      (targetMet === false || best.conflicts.length)
        ? chapterDeadlineBlockers(input, change.milestoneIds, asOf, best.target)
        : [];
    const data = {
      currentVersion: current.versionNumber,
      label,
      ...(scopeLabel && { chapter: scopeLabel }),
      oldFinish: best.oldFinish,
      target: best.target,
      ...(change.type === 'chapter_deadline' && {
        approvedDeadline,
        feasible: targetMet ?? Boolean(output),
      }),
      ...((change.type === 'bulk_deadline' || change.type === 'date_shift') && {
        feasible: targetMet ?? Boolean(output),
      }),
      newFinish:
        (change.type === 'chapter_deadline' ||
          change.type === 'bulk_deadline') &&
        !output &&
        best.conflicts.length
          ? null
          : best.finish,
      daysGained: best.daysGained,
      targetMet,
      ...(chapterBlockers.length && { chapterBlockers }),
      ...(openedDates?.length && { openedDates }),
      datesFreed,
      movedMilestones,
      conflicts:
        change.type === 'chapter_deadline' && targetMet === false && output
          ? chapterBlockers.length
            ? chapterBlockers
            : [
                `The selected work finishes on ${best.finish} in this forecast, with other chapters and commitments left in place.`,
              ]
          : change.type === 'bulk_deadline' &&
              targetMet === false &&
              best.finish
            ? [
                `The selected work cannot finish by ${best.target} within the available study days. The earliest finish found was ${best.finish}.`,
              ]
            : [...chapterBlockers, ...best.conflicts],
      bufferDaysConsumed: output?.bufferDaysConsumed ?? 0,
      remainingBufferDays: output?.remainingBufferDays ?? null,
      approvalRequired: canPropose,
    };
    const chapterSchedule =
      change.type === 'chapter_deadline' &&
      scopeLabel &&
      best.oldFinish &&
      best.target &&
      best.finish
        ? {
            name: scopeLabel,
            previousDeadline: best.oldFinish,
            requestedDeadline: best.target,
            approvedDeadline,
            forecastFinish: best.finish,
          }
        : undefined;
    if (
      change.type === 'chapter_deadline' ||
      change.type === 'bulk_deadline' ||
      change.type === 'date_shift'
    )
      expect(
        changed.every((row) => change.milestoneIds.includes(row.milestoneId)),
        'The simulation would change work outside the requested scope.',
      );
    const proposal =
      canPropose && output
        ? {
            basePlanVersionId: current.id,
            factRevision: this.planning.computeFactRevision(snapshot),
            options: [
              {
                optionId: 'opt_apply_agent_plan',
                kind: 'apply_schedule' as const,
                label,
                datesFreed,
                bufferDaysConsumed: output.bufferDaysConsumed,
                remainingBufferDays: output.remainingBufferDays,
                protectedConflicts: [],
                movedMilestones,
                ...(openedDates?.length && { openedDates }),
                ...(chapterSchedule && { chapterSchedule }),
                ...(change.type === 'bulk_deadline' &&
                  change.finishBy && {
                    bulkScope: {
                      milestoneIds: change.milestoneIds,
                      finishBy: change.finishBy,
                    },
                  }),
                ...(change.type === 'chapter_deadline' && {
                  chapterScope: {
                    deadlineMilestoneId: deadlineMilestoneId ?? null,
                    milestoneIds: change.milestoneIds,
                  },
                }),
                ...(change.type === 'date_shift' && {
                  bulkScope: {
                    milestoneIds: change.milestoneIds,
                    exactDeadlines: Object.fromEntries(
                      changed.map((row) => [row.milestoneId, row.dueDate]),
                    ),
                  },
                }),
                schedulerOutput: output,
              },
            ],
          }
        : undefined;
    if (
      change.type === 'bulk_deadline' &&
      bulkScope?.type === 'goal' &&
      change.finishBy &&
      !change.repackOnTime &&
      !dueRange &&
      !targetMet
    ) {
      const repacked = await this.schedule(
        { ...change, repackOnTime: true },
        asOf,
        propose,
        scopeLabel,
        bulkScope,
      );
      if (repacked.data.targetMet === true) return repacked;
    }
    return { data, proposal };
  }

  registry(): Record<string, Tool> {
    return {
      list_plan_goals: read(
        empty,
        'List current goals and protected target dates without retrieving the full calendar. Resolve CE Phase 1 to Initial syllabus when present. Use goal scope to move only that phase.',
        async () => {
          const head = await this.plans.findCurrentPlanVersion();
          expect(head, 'There is no active Current Plan.');
          const snapshot = await this.plans.loadPlanSnapshot(head);
          return snapshot.goals.map(
            ({ id, title, workspace, targetDate, isProtected }) => ({
              id,
              title,
              workspace,
              targetDate,
              isProtected,
            }),
          );
        },
      ),
      list_ce_chapter_forecasts: read(
        z.object({ lowConfidenceOnly: z.boolean().default(false) }).strict(),
        'Read first-pass chapter deadlines and confidence in one call. Confidence 1 or 2 means low confidence and can indicate difficulty. Confidence 4 or 5 is high confidence. Unrated chapters are not classified as easy or difficult.',
        async ({ lowConfidenceOnly }) => {
          const chapters = await this.ce.listChapters();
          return {
            unratedCount: chapters.filter(
              (chapter) => chapter.manualConfidence == null,
            ).length,
            chapters: chapters
              .filter(
                (chapter) =>
                  !lowConfidenceOnly ||
                  (chapter.manualConfidence != null &&
                    chapter.manualConfidence <= 2),
              )
              .map(
                ({
                  title,
                  approvedDeadline,
                  manualConfidence,
                  firstPassCompletedOn,
                }) => ({
                  title,
                  approvedDeadline,
                  manualConfidence,
                  firstPassCompletedOn,
                }),
              ),
          };
        },
      ),
      inspect_schema: read(
        z.object({ table: selectSchema.shape.table.optional() }).strict(),
        'List available domain SQL tables. Supply a table to inspect fields, types, relationships and constraints. Authentication and worker internals are excluded.',
        ({ table }) => inspectAgentSchema(table),
      ),
      query_database: read(
        selectSchema,
        'Read domain rows with projection, comparisons, text contains, ordering and pagination. Use inspect_schema for fields and relationships. ' +
          (this.readDatabase.relationalQueriesEnabled
            ? 'Use join for one directly related table, table.field for joined fields, and countAs to count by the projected fields. '
            : 'This installation exposes single-table reads. ') +
          'Returns rows and nextOffset. SQL fragments and writes are unavailable.',
        (args) => this.readDatabase.query(args),
      ),
      get_plan: read(
        z
          .object({
            versionNumber: z.number().int().positive().optional(),
            base: z.boolean().optional(),
          })
          .strict(),
        'Read a compact summary of the current, base, or numbered plan. Use list_plan_goals for goal resolution and get_calendar for scheduled days. For individual records use the relevant domain tool.',
        async ({ versionNumber, base }) => {
          const version = versionNumber
            ? (
                await this.database.db
                  .select()
                  .from(planVersions)
                  .where(eq(planVersions.versionNumber, versionNumber))
              )[0]
            : base
              ? await this.plans.findBasePlanVersion()
              : await this.plans.findCurrentPlanVersion();
          expect(version, 'Requested plan version was not found.');
          const snapshot = await this.plans.loadPlanSnapshot(version);
          const schedules = new Map(
            snapshot.schedules.map((row) => [row.milestoneId, row.dueDate]),
          );
          return {
            version: version.versionNumber,
            goals: snapshot.goals.map(
              ({ id, title, workspace, targetDate, isProtected }) => ({
                id,
                title,
                workspace,
                targetDate,
                isProtected,
                finish:
                  snapshot.milestones
                    .filter(
                      (row) => row.goalId === id && row.status !== 'dropped',
                    )
                    .flatMap((row) => schedules.get(row.id) ?? [])
                    .sort()
                    .at(-1) ?? null,
              }),
            ),
          };
        },
      ),
      get_schedule_proposal: read(
        z.object({ proposalId: uuid }).strict(),
        'Read an identified schedule proposal from conversation history, including its status, parent version and proposed moves. Approval is handled by the existing authenticated approval endpoint.',
        async ({ proposalId }) => {
          const [proposal] = await this.database.db
            .select()
            .from(hagenProposals)
            .where(eq(hagenProposals.id, proposalId));
          expect(proposal, 'Proposal not found.');
          return {
            ...proposal,
            options: (proposal.options as unknown as HagenOptionSummary[]).map(
              (entry) => {
                const option = { ...entry };
                delete option.schedulerOutput;
                return option;
              },
            ),
          };
        },
      ),
      preview_proposal_option: tool(
        z
          .object({ proposalId: uuid, optionId: z.string().min(1).max(100) })
          .strict(),
        'Present the selected option from a prior proposal for explicit approval. Only pending proposals with unchanged plan facts can be selected. This tool never approves a proposal.',
        async ({ proposalId, optionId }) => {
          const [proposal] = await this.database.db
            .select()
            .from(hagenProposals)
            .where(eq(hagenProposals.id, proposalId));
          expect(
            proposal?.status === 'pending',
            'The previous proposal is no longer pending.',
          );
          const current = await this.plans.findCurrentPlanVersion();
          expect(
            current?.id === proposal.basePlanVersionId &&
              this.planning.computeFactRevision(
                await this.plans.loadPlanSnapshot(current),
              ) === proposal.factRevision,
            'The previous proposal is stale. Prepare a new proposal.',
          );
          const option = (
            proposal.options as unknown as HagenOptionSummary[]
          ).find((entry) => entry.optionId === optionId);
          expect(option, 'No such option exists on the previous proposal.');
          const selection = {
            proposalId,
            optionId,
            label: option.label,
            recalculated: false,
            requiresApproval: true,
            movedMilestones: option.movedMilestones,
            datesFreed: option.datesFreed,
          };
          return { data: selection, selection };
        },
      ),
      find_chapters: read(
        z
          .object({
            search: z.string().trim().min(1).max(120).optional(),
            ...page,
          })
          .strict(),
        'Find CE chapters by title, subject, code or syllabus scope. Returns candidate IDs, active pass and recorded first-pass date. Compare candidates before choosing one.',
        ({ search, offset, limit }) => {
          const pattern = `%${search ?? ''}%`;
          return this.database.db
            .select()
            .from(ceChapters)
            .where(
              search
                ? or(
                    ilike(ceChapters.title, pattern),
                    ilike(ceChapters.subject, pattern),
                    ilike(ceChapters.code, pattern),
                    ilike(ceChapters.syllabusScope, pattern),
                  )
                : undefined,
            )
            .orderBy(asc(ceChapters.subject), asc(ceChapters.chapterOrder))
            .limit(limit)
            .offset(offset);
        },
      ),
      get_chapter: read(
        z.object({ chapterId: uuid }).strict(),
        'Read chapter, assignment resource and progress counts, revisions and recent sessions. Use the active pass assignment ID for lecture or problem progress.',
        async ({ chapterId }) => {
          const detail = await this.ce.getChapterDetail(chapterId);
          return {
            ...detail,
            sessions: detail.sessions.slice(0, 10).map((session) => ({
              ...session,
              items: session.items.map((item) => ({ ...item })),
            })),
          };
        },
      ),
      get_ce_focus: read(
        empty,
        'Read the current CE focus chapter and readiness levels. A conversational reference can use focus only when no stronger relevant antecedent exists.',
        () => this.ce.getHomeReadModel(),
      ),
      set_chapter_confidence: tool(
        ceSchemas.updateCeConfidenceSchema.extend({ chapterId: uuid }),
        'Set the self-rated confidence of a resolved CE chapter to 1–5. This does not log a session or change completion or resource counts.',
        async ({ chapterId, confidence }) => {
          const { previous, updated } = await this.ce.setChapterConfidence(
            chapterId,
            confidence,
          );
          return {
            data: {
              chapter: updated.title,
              confidence: updated.manualConfidence,
            },
            changes:
              previous === updated
                ? []
                : [
                    await this.change(
                      ceChapters,
                      'ce_chapters',
                      updated,
                      previous,
                    ),
                  ],
          };
        },
      ),
      log_study_session: tool(
        ceSchemas.logCeSessionSchema
          .omit({ clientRequestId: true, actualDate: true })
          .extend({
            ...dated,
            items: z
              .array(
                ceSchemas.ceSessionItemInputSchema
                  .omit({ milestoneUnitsDelta: true })
                  .strict(),
              )
              .max(12)
              .refine(uniqueItems),
          })
          .strict(),
        'Record assignment progress through CE study sessions. “Three lectures” is delta 3; “up to lecture N / N total” is cumulative. Use revisionCount for informal revision repetitions, separately from scheduled revisions. Current pass only for assignments, capped by their targets. Does not complete chapter, pass or revision. Return committed counts and session ID.',
        async (args, { key, asOf }) => {
          const [chapter] = await this.rows(
            ceChapters,
            eq(ceChapters.id, args.chapterId),
            true,
          );
          expect(chapter, 'Chapter not found.');
          const before = await this.assignments(
            args.items.map((item) => item.assignmentId),
            true,
          );
          const result = await this.ce.logStudyBurst({
            ...args,
            actualDate: args.actualDate ?? asOf,
            clientRequestId: key,
          });
          const changes = await this.sessionChanges(
            result.session.id,
            before,
            [],
          );
          for (const item of args.items) {
            const record = changes.find(
              (entry) =>
                entry.table === 'ce_assignments' &&
                entry.id === item.assignmentId,
            )!;
            const expected =
              item.inputMode === 'delta'
                ? Number(record.previous?.completedCount) + item.value
                : item.value;
            expect(
              record.updated.completedCount === expected,
              'The committed count did not match the requested count.',
            );
          }
          const [afterChapter] = await this.rows(
            ceChapters,
            eq(ceChapters.id, chapter.id),
          );
          expect(
            afterChapter.firstPassCompletedOn ===
              chapter.firstPassCompletedOn &&
              afterChapter.currentPass === chapter.currentPass,
            'Study logging unexpectedly changed pass completion.',
          );
          changes.push(
            await this.change(ceSessions, 'ce_sessions', result.session),
          );
          if (args.manualConfidence !== undefined)
            changes.push(
              await this.change(
                ceChapters,
                'ce_chapters',
                afterChapter,
                chapter,
              ),
            );
          return {
            data: {
              sessionId: result.session.id,
              chapterId: chapter.id,
              chapter: chapter.title,
              revisionCount: result.session.revisionCount,
            },
            changes,
          };
        },
      ),
      correct_study_session: tool(
        ceSchemas.correctCeSessionSchema
          .omit({ clientRequestId: true })
          .extend({ sessionId: uuid })
          .strict()
          .refine((args) => uniqueItems(args.items)),
        'Correct quantities on a particular session using the original session and assignment IDs. A correction delta replaces that session’s contribution. Use 0 for undo. Never subtract via log_study_session. CE validates downstream effects.',
        async ({ sessionId, ...args }, { key }) => {
          const [session] = await this.rows(
            ceSessions,
            eq(ceSessions.id, sessionId),
            true,
          );
          expect(session, 'Study session not found.');
          const [chapterBefore] = await this.rows(
            ceChapters,
            eq(ceChapters.id, String(session.chapterId)),
            true,
          );
          const beforeRevisions = await this.rows(
            ceRevisions,
            eq(ceRevisions.chapterId, String(session.chapterId)),
          );
          const previousItems = await this.rows(
            ceSessionItems,
            eq(ceSessionItems.sessionId, sessionId),
            true,
          );
          const before = await this.assignments(
            args.items.map((item) => item.assignmentId),
            true,
          );
          const result = await this.ce.correctStudySession(sessionId, {
            ...args,
            clientRequestId: key,
          });
          const changes = await this.sessionChanges(
            sessionId,
            before,
            previousItems,
          );
          for (const arg of args.items.filter(
            (item) => item.inputMode === 'delta',
          )) {
            expect(
              changes.some(
                (entry) =>
                  entry.table === 'ce_session_items' &&
                  entry.updated.assignmentId === arg.assignmentId &&
                  entry.updated.quantityDelta === arg.value,
              ),
              'The corrected entry did not match the requested quantity.',
            );
          }
          if (args.revisionCount !== undefined || args.note !== undefined) {
            changes.push(
              await this.change(
                ceSessions,
                'ce_sessions',
                result.session,
                session,
              ),
            );
          }
          if (result.consequences.length) {
            const [chapter] = await this.rows(
              ceChapters,
              eq(ceChapters.id, String(session.chapterId)),
            );
            expect(
              chapter.firstPassCompletedOn === null,
              'The correction did not clear the invalid completion.',
            );
            changes.push(
              await this.change(
                ceChapters,
                'ce_chapters',
                chapter,
                chapterBefore,
              ),
            );
            for (const row of beforeRevisions.filter(
              (entry) => entry.status === 'pending',
            )) {
              const [after] = await this.rows(
                ceRevisions,
                eq(ceRevisions.id, row.id),
              );
              expect(
                after.status === 'undermined',
                'The correction did not invalidate its pending revision.',
              );
              changes.push(
                await this.change(ceRevisions, 'ce_revisions', after, row),
              );
            }
          }
          return {
            data: {
              sessionId,
              chapterId: session.chapterId,
              consequences: result.consequences,
            },
            changes,
          };
        },
      ),
      update_assignment: tool(
        z
          .object({
            assignmentId: uuid,
            patch: ceSchemas.updateAssignmentSchema
              .omit({ milestoneCode: true })
              .strict()
              .refine((patch) => Object.keys(patch).length > 0),
          })
          .strict(),
        'Update the requested resource name, range, target count, bookmark or flags. A target cannot fall below recorded completion. Returns the verified assignment patch.',
        async ({ assignmentId, patch }) => {
          const [before] = await this.assignments([assignmentId], true);
          expect(before, 'Assignment not found.');
          const updated = await this.ce.updateAssignment(assignmentId, patch);
          return {
            data: { assignmentId, chapterId: before.chapterId },
            changes: [
              await this.change(
                ceAssignments,
                'ce_assignments',
                updated,
                before,
              ),
            ],
          };
        },
      ),
      complete_first_pass: tool(
        ceSchemas.confirmChapterCompletionSchema
          .extend({ chapterId: uuid, ...dated })
          .strict(),
        'Confirm the entire first pass only on an explicit request. All active-pass assignments must already be complete. Returns chapter and a pending revision suggestion when eligible. Never use this for partial lecture/problem counts.',
        async ({ chapterId, actualDate, ...args }, { asOf }) => {
          const [before] = await this.rows(
            ceChapters,
            eq(ceChapters.id, chapterId),
            true,
          );
          expect(before, 'Chapter not found.');
          const linked =
            typeof before.milestoneId === 'string'
              ? await this.rows(
                  milestones,
                  eq(milestones.id, before.milestoneId),
                )
              : [];
          const result = await this.ce.confirmFirstPassCompletion(
            chapterId,
            { ...args, actualDate: actualDate ?? asOf },
            { enqueueHagenRun: false },
          );
          const [chapter] = await this.rows(
            ceChapters,
            eq(ceChapters.id, chapterId),
          );
          expect(
            chapter.firstPassCompletedOn ===
              (result.idempotent
                ? before.firstPassCompletedOn
                : (actualDate ?? asOf)),
            'First-pass completion date did not verify.',
          );
          const changes = result.idempotent
            ? []
            : [
                await this.change(ceChapters, 'ce_chapters', chapter, before),
                await this.change(ceRevisions, 'ce_revisions', result.revision),
              ];
          for (const old of linked) {
            const [after] = await this.rows(
              milestones,
              eq(milestones.id, old.id),
            );
            expect(
              after.status === 'completed',
              'Linked chapter milestone did not verify.',
            );
            if (!result.idempotent)
              changes.push(
                await this.change(milestones, 'milestones', after, old),
              );
          }
          const head = await this.plans.findCurrentPlanVersion();
          const proposal =
            head &&
            result.revision.status === 'pending' &&
            result.revision.proposalId
              ? {
                  basePlanVersionId: head.id,
                  factRevision: this.planning.computeFactRevision(
                    await this.plans.loadPlanSnapshot(head),
                  ),
                  scheduleProposalId: result.revision.proposalId,
                  options: [
                    {
                      optionId: 'opt_approve_revision',
                      label: `Schedule revision on ${result.revision.suggestedDate}`,
                      kind: 'apply_schedule' as const,
                      datesFreed: [],
                      bufferDaysConsumed: 0,
                      remainingBufferDays: 0,
                      protectedConflicts: [],
                      movedMilestones: [],
                    },
                  ],
                }
              : undefined;
          return {
            data: { chapterId, title: before.title, revision: result.revision },
            changes,
            proposal,
          };
        },
      ),
      complete_revision: tool(
        ceSchemas.completeRevisionSchema
          .extend({ revisionId: uuid, ...dated })
          .strict(),
        'Complete a specifically identified approved revision. A pending revision requires approval first. Returns the verified revision.',
        async ({ revisionId, actualDate, ...args }, { asOf }) => {
          const [before] = await this.rows(
            ceRevisions,
            eq(ceRevisions.id, revisionId),
            true,
          );
          expect(before, 'Revision not found.');
          const result = await this.ce.completeRevision(revisionId, {
            ...args,
            actualDate: actualDate ?? asOf,
          });
          expect(
            result.revision.status === 'completed',
            'Revision did not complete.',
          );
          return {
            data: { revisionId, chapterId: before.chapterId },
            changes: [
              await this.change(
                ceRevisions,
                'ce_revisions',
                result.revision,
                before,
              ),
            ],
          };
        },
      ),
      get_calendar: read(
        z
          .object({
            from: localDateSchema,
            to: localDateSchema,
            workspace: z.enum(['ce', 'placement', 'social']).optional(),
          })
          .strict(),
        'Read up to 45 days of the calendar, including allocations and remaining capacity. Returns an error if the range is invalid.',
        (args) => {
          expect(
            diffDays(args.from, args.to) >= 0 &&
              diffDays(args.from, args.to) <= 44,
            'Calendar window must be 1–45 days.',
          );
          return this.planning.getCalendar({ ...args, privacy: false });
        },
      ),
      get_weekly_review: read(
        z.object({ asOfDate: localDateSchema.optional() }).strict(),
        'Read the same evidence as Weekly Review, including weekly progress, risks, capacity and upcoming actions.',
        ({ asOfDate }, ctx) =>
          this.weekly.getWeeklyBriefing({
            asOfDate: asOfDate ?? ctx.asOf,
            privacy: true,
          }),
      ),
      analyze_capacity: read(
        z.object({ from: localDateSchema, to: localDateSchema }).strict(),
        'Summarize study and protected revision capacity, planned use, and contingency over a bounded date range. All units are days; does not change capacity.',
        async ({ from, to }) => {
          expect(
            diffDays(from, to) >= 0 && diffDays(from, to) <= 180,
            'Capacity window must be 1–181 calendar days.',
          );
          const head = await this.plans.findCurrentPlanVersion();
          expect(head, 'There is no active Current Plan.');
          const snapshot = await this.plans.loadPlanSnapshot(head);
          const remaining =
            this.planning.getRemainingCapacityHalfUnitsMap(snapshot);
          const days = snapshot.capacities
            .map((row) => ({ ...row, ...studyCapacity(row) }))
            .filter((row) => row.date >= from && row.date <= to);
          return {
            studyDays: days
              .filter((r) => r.purpose === 'study')
              .reduce((sum, r) => sum + Number(r.capacityUnits), 0),
            remainingStudyDays: days
              .filter((r) => r.purpose === 'study')
              .reduce((sum, r) => sum + (remaining.get(r.date) ?? 0) / 2, 0),
            revisionDays: days
              .filter((r) => r.purpose === 'protected_revision')
              .reduce((sum, r) => sum + Number(r.capacityUnits), 0),
            contingencyDays: days
              .filter(
                (r) => r.purpose === 'contingency' && !r.consumedAsContingency,
              )
              .reduce((sum, r) => sum + Number(r.capacityUnits), 0),
          };
        },
      ),
      simulate_schedule: read(
        z
          .object({
            capacity: z
              .array(
                z
                  .object({
                    date: localDateSchema,
                    capacityUnits: halfDayUnitsSchema,
                    purpose: z.enum([
                      'study',
                      'contingency',
                      'protected_revision',
                    ]),
                  })
                  .strict(),
              )
              .min(1)
              .max(30),
          })
          .strict(),
        'Run a hypothetical current-plan forecast with temporary capacity and day-purpose overrides. Returns conflicts, changed milestone dates and reserve use. This simulation never publishes or modifies a plan.',
        async ({ capacity }) => {
          const head = await this.plans.findCurrentPlanVersion();
          expect(head, 'There is no active Current Plan.');
          const snapshot = await this.plans.loadPlanSnapshot(head);
          const input = this.planning.toSchedulerInput(snapshot);
          expect(
            input.milestones.length <= 2000 && input.capacities.length <= 2500,
            'The active plan exceeds the simulation limit.',
          );
          const overrides = new Map(capacity.map((row) => [row.date, row]));
          expect(
            overrides.size === capacity.length &&
              capacity.every((row) =>
                input.capacities.some((current) => current.date === row.date),
              ),
            'Give one override per date, within the current plan.',
          );
          const output = computeSchedule({
            ...input,
            capacities: input.capacities.map(
              (row) => overrides.get(row.date) ?? row,
            ),
          });
          return {
            feasible: output.ok,
            moved: output.milestones.filter((milestone) => milestone.moved),
            conflicts: output.conflicts,
            consumedContingencyDates: output.consumedContingencyDates,
            remainingBufferDays: output.remainingBufferDays,
          };
        },
      ),
      free_dates: tool(
        z
          .object({
            dates: z.array(localDateSchema).min(1).max(14),
            propose: z.boolean(),
          })
          .strict(),
        'Simulate freeing dates or postponing their work. Completed work stays recorded. Set propose=true only when asked for an actionable schedule change. Returns moves, conflicts, reserve impact and an approval-ready proposal when feasible.',
        ({ dates, propose }, ctx) =>
          this.schedule({ type: 'free_dates', dates }, ctx.asOf, propose),
      ),
      accelerate_ce: tool(
        z
          .object({
            daysEarlier: z.number().int().min(1).max(180),
            propose: z.boolean(),
          })
          .strict(),
        'Only for an explicitly requested change to the full remaining CE syllabus. Never use for one chapter or subject. Preserves order, progress and protected dates. Requires approval.',
        ({ daysEarlier, propose }, ctx) =>
          this.schedule(
            { type: 'accelerate_ce', days: daysEarlier, goalIds: [] },
            ctx.asOf,
            propose,
          ),
      ),
      reschedule_chapter: tool(
        z
          .object({
            chapterId: uuid,
            openStudyDates: z
              .array(
                z
                  .object({
                    date: localDateSchema,
                    capacityUnits: halfDayUnitsSchema.refine(
                      (units) => units > 0 && units <= 1,
                    ),
                  })
                  .strict(),
              )
              .min(1)
              .max(14)
              .optional(),
            objective: z.union([
              z.object({ date: localDateSchema }).strict(),
              z.object({ finishBy: localDateSchema }).strict(),
              z
                .object({
                  shiftDays: z
                    .number()
                    .int()
                    .min(-365)
                    .max(365)
                    .refine((value) => value !== 0),
                })
                .strict(),
              z.object({ earliest: z.literal(true) }).strict(),
            ]),
            propose: z.boolean(),
          })
          .strict(),
        'Move only the identified CE chapter. Resolve and inspect it with find_chapters and get_chapter. Use date for an exact approved deadline, finishBy for a latest acceptable completion, shiftDays for a signed calendar-day shift of the approved deadline, or earliest=true for advice. Only include openStudyDates when the user explicitly gives both dates to reopen and study time for each (0.5 for a half study day or 1 for a full study day). It previews reopening those dates with the reschedule. Approval is required for changes.',
        async ({ chapterId, objective, propose, openStudyDates }, ctx) => {
          const chapter = await this.ce.getChapterDetail(chapterId);
          const milestoneIds = chapterStudyIds(chapter);
          expect(
            milestoneIds.length,
            'This chapter has no linked study schedule.',
          );
          return this.schedule(
            {
              type: 'chapter_deadline',
              milestoneIds,
              chapterMilestoneId: chapter.milestoneId,
              objective,
            },
            ctx.asOf,
            propose,
            chapter.title,
            undefined,
            undefined,
            openStudyDates,
          );
        },
      ),
      swap_chapters: tool(
        z
          .object({
            firstChapterId: uuid,
            secondChapterId: uuid,
            propose: z.boolean(),
          })
          .strict(),
        'Exchange two resolved CE chapters’ planned slots and deadlines. Validate both sets of remaining study allocations, dependencies and capacity together. Use reorder_chapters if only their sequence should change. Requires approval.',
        async ({ firstChapterId, secondChapterId, propose }, ctx) => {
          expect(
            firstChapterId !== secondChapterId,
            'Choose two distinct chapters.',
          );
          const [first, second] = await Promise.all([
            this.ce.getChapterDetail(firstChapterId),
            this.ce.getChapterDetail(secondChapterId),
          ]);
          const left = chapterStudyIds(first);
          const right = chapterStudyIds(second);
          expect(
            left.length &&
              right.length &&
              !left.some((id) => right.includes(id)),
            'Both chapters need distinct linked study work.',
          );
          return this.schedule(
            {
              type: 'date_shift',
              milestoneIds: [...left, ...right],
              objective: {
                swapGroups: [
                  { ids: left, anchor: first.milestoneId },
                  { ids: right, anchor: second.milestoneId },
                ],
              },
            },
            ctx.asOf,
            propose,
            `${first.title} and ${second.title}`,
          );
        },
      ),
      reschedule_milestones: tool(
        z
          .object({
            scope: bulkScopeSchema,
            finishBy: localDateSchema.optional(),
            finishByMonth: z
              .object({
                month: z.number().int().min(1).max(12),
                year: z.number().int().min(2000).max(2199).optional(),
              })
              .strict()
              .optional(),
            shiftDays: z
              .number()
              .int()
              .min(-365)
              .max(365)
              .refine((days) => days !== 0)
              .optional(),
            deadline: localDateSchema.optional(),
            swap: z.literal(true).optional(),
            dueRange: z
              .object({
                from: localDateSchema.optional(),
                to: localDateSchema.optional(),
              })
              .strict()
              .refine(
                (range) => !range.from || !range.to || range.from <= range.to,
              )
              .optional(),
            propose: z.boolean(),
          })
          .strict()
          .refine(
            (args) =>
              [
                args.finishBy,
                args.finishByMonth,
                args.shiftDays,
                args.deadline,
                args.swap,
              ].filter((value) => value !== undefined).length <= 1,
          )
          .refine(
            (args) =>
              !args.swap ||
              (args.scope.type === 'milestones' &&
                args.scope.ids.length === 2 &&
                args.scope.ids[0] !== args.scope.ids[1] &&
                !args.dueRange),
          ),
        'Preview an explicit goal, subject, workspace, or milestone selection. Use goal for a named phase. Use finishBy for an inclusive date or finishByMonth with month and the year if given; if omitted, the backend picks the next occurrence relative to today. Other options are shiftDays, exact deadline, or swap. dueRange filters current due dates. Use type=all only for all workspaces. Changes require approval.',
        async (
          {
            scope,
            finishBy,
            finishByMonth,
            shiftDays,
            deadline,
            swap,
            dueRange,
            propose,
          },
          ctx,
        ) => {
          if (finishByMonth) {
            const { month } = finishByMonth;
            const currentYear = Number(ctx.asOf.slice(0, 4));
            const year =
              finishByMonth.year ??
              (month < Number(ctx.asOf.slice(5, 7))
                ? currentYear + 1
                : currentYear);
            finishBy = new Date(Date.UTC(year, month, 0))
              .toISOString()
              .slice(0, 10);
          }
          let ids = scope.type === 'milestones' ? scope.ids : [];
          if (scope.type === 'subject') {
            const chapters = await this.rows(
              ceChapters,
              eq(ceChapters.subject, scope.subject),
            );
            expect(
              chapters.length,
              'Find the exact subject name with find_chapters first.',
            );
            const assignments = await this.rows(
              ceAssignments,
              inArray(
                ceAssignments.chapterId,
                chapters.map((row) => row.id),
              ),
            );
            const passes = new Map(
              chapters.map((row) => [row.id, row.currentPass]),
            );
            ids = [
              ...new Set(
                [
                  ...chapters.map((row) => row.milestoneId),
                  ...assignments
                    .filter(
                      (row) =>
                        row.kind !== 'revision' &&
                        row.passNumber === passes.get(row.chapterId as string),
                    )
                    .map((row) => row.milestoneId),
                ].filter((id): id is string => typeof id === 'string'),
              ),
            ];
          }
          const label =
            scope.type === 'subject'
              ? scope.subject
              : scope.type === 'workspace'
                ? {
                    ce: 'CE preparation',
                    placement: 'placement preparation',
                    social: 'social plans',
                  }[scope.workspace]
                : scope.type === 'milestones'
                  ? 'the selected milestones'
                  : 'all remaining milestones';
          const objective =
            shiftDays !== undefined
              ? { shiftDays }
              : deadline
                ? { deadline }
                : swap
                  ? { swap }
                  : null;
          return this.schedule(
            objective
              ? { type: 'date_shift', milestoneIds: ids, objective }
              : { type: 'bulk_deadline', milestoneIds: ids, finishBy },
            ctx.asOf,
            propose && Boolean(finishBy || objective),
            label,
            scope,
            dueRange,
          );
        },
      ),
      reorder_chapters: tool(
        z
          .object({
            firstChapterId: uuid,
            beforeChapterId: uuid,
            propose: z.boolean(),
          })
          .strict(),
        'Simulate placing one identified chapter before another. Obeys existing dependencies and fixed commitments. Applies to remaining study assignments; approval is required to persist the schedule.',
        async ({ firstChapterId, beforeChapterId, propose }, ctx) => {
          expect(
            firstChapterId !== beforeChapterId,
            'Choose two distinct chapters.',
          );
          const ids = [firstChapterId, beforeChapterId];
          const chapters = await this.rows(
            ceChapters,
            inArray(ceChapters.id, ids),
          );
          expect(chapters.length === 2, 'Chapter not found.');
          const assignments = await this.rows(
            ceAssignments,
            inArray(ceAssignments.chapterId, ids),
          );
          const milestoneIds = (id: string) => {
            const chapter = chapters.find((entry) => entry.id === id)!;
            return [
              ...new Set(
                [
                  chapter.milestoneId,
                  ...assignments
                    .filter(
                      (row) =>
                        row.chapterId === id &&
                        row.passNumber === chapter.currentPass &&
                        row.kind !== 'revision',
                    )
                    .map((row) => row.milestoneId),
                ].filter((value): value is string => typeof value === 'string'),
              ),
            ];
          };
          const first = milestoneIds(firstChapterId);
          const before = milestoneIds(beforeChapterId);
          expect(
            first.length &&
              before.length &&
              !first.some((id) => before.includes(id)),
            'Both chapters need distinct linked study milestones.',
          );
          return this.schedule(
            { type: 'reorder', first, before },
            ctx.asOf,
            propose,
          );
        },
      ),
      list_placement_sheets: read(
        z.object({ includeArchived: z.boolean().optional() }).strict(),
        'List the active placement sheet and curriculum sequence. Include archived sheets only for explicitly requested history.',
        async ({ includeArchived }, ctx) => {
          const result = await this.placement.listSheets(ctx.asOf);
          return result.orderedSheetIds.length && !includeArchived
            ? {
                ...result,
                sheets: result.sheets.filter((sheet) =>
                  result.orderedSheetIds.includes(sheet.id),
                ),
              }
            : result;
        },
      ),
      schedule_placement_cadence: tool(
        z
          .object({
            from: localDateSchema,
            to: localDateSchema,
            questionsPerDay: z.number().int().min(1).max(20).optional(),
            wholeSheet: z.boolean().optional(),
            strictPace: z.boolean().optional(),
            sheetId: uuid.optional(),
            keepCapacity: z.boolean().optional(),
            propose: z.boolean(),
          })
          .strict(),
        'Schedule placement practice. Set wholeSheet=true to plan every unfinished question in the active sheet by the requested date, keeping the source order and using ordinary study days. questionsPerDay is the normal pace for whole sheets and exact for short windows. The whole-sheet preview shows the minimum extra questions on individual days if the deadline needs it. Set strictPace=true when the user explicitly sets a hard daily maximum. Omit it for a deadline-driven whole sheet preview. Each question uses half a study day. Extra capacity is shown for approval. Use propose=false to check feasibility without changes.',
        async (
          {
            from,
            to,
            questionsPerDay,
            wholeSheet,
            strictPace,
            sheetId,
            keepCapacity,
            propose,
          },
          ctx,
        ) => {
          const range = diffDays(from, to);
          expect(
            from >= ctx.asOf && range >= 0 && range <= 730,
            'Use a current or future date range within two years.',
          );
          const { sheets, activeSheetId, orderedSheetIds, curriculumComplete } =
            await this.placement.listSheets(ctx.asOf);
          const candidates = sheets.filter((sheet) => !sheet.isFixture);
          expect(
            !curriculumComplete,
            'All three placement sheets are complete.',
          );
          expect(
            !orderedSheetIds.length || !sheetId || sheetId === activeSheetId,
            'Finish the active sheet first. The placement queue follows Pattern Wise, Last Minute 100, then SBC.',
          );
          const sheet =
            sheetId || activeSheetId
              ? sheets.find((row) => row.id === (sheetId ?? activeSheetId))
              : candidates.length === 1
                ? candidates[0]
                : sheets.length === 1
                  ? sheets[0]
                  : undefined;
          expect(
            sheet,
            'Identify the placement sheet first using list_placement_sheets.',
          );
          const current = await this.plans.findCurrentPlanVersion();
          expect(current, 'There is no active Current Plan.');
          const snapshot = await this.plans.loadPlanSnapshot(current);
          const detail = await this.placement.getSheet(sheet.id);
          const ordered = curriculumRank(sheet.code) < curriculum.length;
          const problems = ordered
            ? uniqueQuestions(detail.problems)
            : detail.problems;
          const attempts =
            !ordered && problems.length
              ? await this.rows(
                  dsaAttempts,
                  and(
                    inArray(
                      dsaAttempts.problemId,
                      problems.map((row) => row.id),
                    ),
                    inArray(dsaAttempts.outcome, [
                      'solved_independently',
                      'solved_with_help',
                    ]),
                  )!,
                )
              : [];
          const solved = new Set(
            attempts
              .filter((row) => String(row.actualDate) <= ctx.asOf)
              .map((row) => String(row.problemId)),
          );
          if (ordered) {
            const completed = await canonicalSolveDates(
              this.database.db,
              ctx.asOf,
            );
            for (const problem of problems)
              if (completed.has(problemKey(problem.sourceUrl)))
                solved.add(problem.id);
          }
          const full =
            wholeSheet ??
            (ordered &&
              (questionsPerDay == null ||
                range >= 14 ||
                (range + 1) * questionsPerDay > 28));
          expect(
            full ? ordered : questionsPerDay != null,
            full
              ? 'Whole-sheet planning needs an installed placement curriculum.'
              : 'Specify how many questions you want per day.',
          );
          const input = this.planning.toSchedulerInput(snapshot);
          const wholeResult = full
            ? planWholePlacementSheet(
                input,
                sheet,
                problems.filter((problem) => !solved.has(problem.id)),
                {
                  from,
                  to,
                  today: ctx.asOf,
                  perDay: questionsPerDay,
                  keepCapacity,
                  strictPace,
                },
              )
            : null;
          const result =
            wholeResult ??
            planPlacementCadence(input, sheet.id, problems, solved, {
              from,
              to,
              today: ctx.asOf,
              perDay: questionsPerDay!,
              keepCapacity,
            });
          if (ordered && result.output && result.cadence) {
            const dueDates = new Map(
              result.output.milestones.map((row) => [
                row.milestoneId,
                row.dueDate,
              ]),
            );
            const addedDates = new Map(
              result.cadence.additions.map((row) => [row.problemId, row.date]),
            );
            const remainingDates = problems
              .filter((problem) => !solved.has(problem.id))
              .map(
                (problem) =>
                  addedDates.get(problem.id) ??
                  dueDates.get(problem.milestoneId ?? ''),
              );
            if (
              remainingDates.some(
                (date, index) =>
                  !!date &&
                  !!remainingDates[index - 1] &&
                  date < remainingDates[index - 1]!,
              )
            )
              return {
                data: {
                  feasible: false,
                  conflicts: [
                    'That cadence would put later questions ahead of earlier ones. Try a date range that leaves enough room for the remaining questions in sheet order.',
                  ],
                },
              };
          }
          if (result.cadence) {
            const milestoneIds = [
              ...new Set(result.cadence.problems.map((row) => row.milestoneId)),
            ];
            const linked = await this.rows(
              dsaProblems,
              inArray(dsaProblems.milestoneId, milestoneIds),
            );
            expect(
              linked.every((row) => row.sheetId === sheet.id),
              'Some milestone batches are shared with another placement sheet. Review those links before changing the cadence.',
            );
          }
          const label = full
            ? `Finish ${sheet.title} by ${result.cadence?.days.at(-1)?.date ?? to}`
            : `Schedule ${questionsPerDay} placement ${questionsPerDay === 1 ? 'question' : 'questions'} a day from ${from} to ${to}`;
          const data = {
            label,
            feasible: Boolean(result.output),
            conflicts: result.conflicts,
            sheet: sheet.title,
            deadline: to,
            finishDate: result.cadence?.days.at(-1)?.date,
            ...(full
              ? {
                  scheduledQuestions: result.cadence?.problems.length,
                  studyDays: wholeResult?.availableStudyDays,
                  baseQuestionsPerStudyDay: result.cadence?.wholeSheet?.perDay,
                  peakQuestionsPerStudyDay: result.cadence
                    ? Math.max(
                        ...result.cadence.days.map(
                          (day) => day.questions.length,
                        ),
                      )
                    : wholeResult?.requiredPerDay,
                  maxByDeadlineAtRequestedPace: wholeResult?.maxByDeadline,
                  abovePaceDays: result.cadence?.days.filter(
                    (day) =>
                      day.questions.length >
                      (result.cadence?.wholeSheet?.perDay ?? 0),
                  ).length,
                  extraStudyDays: result.cadence?.capacityIncreases?.reduce(
                    (total, day) =>
                      total + day.capacityUnits - day.previousCapacityUnits,
                    0,
                  ),
                }
              : {
                  days: result.cadence?.days,
                  capacityIncreases: result.cadence?.capacityIncreases,
                }),
          };
          if (!propose || !result.output || !result.cadence) return { data };
          const before = new Map(
            snapshot.schedules.map((row) => [row.milestoneId, row]),
          );
          const titles = new Map(
            snapshot.milestones.map((row) => [row.id, row.title]),
          );
          const movedMilestones = result.output.milestones.flatMap((row) => {
            const old = before.get(row.milestoneId);
            return old &&
              (row.startDate !== old.startDate || row.dueDate !== old.dueDate)
              ? [
                  {
                    code: row.code,
                    title: titles.get(row.milestoneId),
                    fromStart: old.startDate,
                    fromDue: old.dueDate,
                    toStart: row.startDate,
                    toDue: row.dueDate,
                  },
                ]
              : [];
          });
          return {
            data,
            proposal: {
              basePlanVersionId: current.id,
              factRevision: this.planning.computeFactRevision(snapshot),
              options: [
                {
                  optionId: 'opt_apply_agent_plan',
                  kind: 'apply_schedule',
                  label,
                  datesFreed: [],
                  movedMilestones,
                  protectedConflicts: [],
                  bufferDaysConsumed: result.output.bufferDaysConsumed,
                  remainingBufferDays: result.output.remainingBufferDays,
                  placementCadence: result.cadence,
                  schedulerOutput: result.output,
                },
              ],
            },
          };
        },
      ),
      get_placement_progress: read(
        z
          .object({
            sheetId: uuid.optional(),
            includeArchived: z.boolean().optional(),
          })
          .strict(),
        'Read progress and the scheduled finish of the active placement sheet. Omit sheetId for general DSA and placement questions. Set includeArchived=true only for explicitly requested history.',
        async ({ sheetId, includeArchived }, ctx) => {
          const { sheets, activeSheetId, orderedSheetIds } =
            await this.placement.listSheets(ctx.asOf);
          const id =
            sheetId ??
            activeSheetId ??
            sheets.find((sheet) => !sheet.isFixture)?.id ??
            sheets[0]?.id;
          expect(id, 'There is no placement sheet yet.');
          expect(
            !orderedSheetIds.length ||
              orderedSheetIds.includes(id) ||
              includeArchived,
            'That is an archived sheet. Omit sheetId to read the active placement sheet.',
          );
          return this.placement.getSummary(id, ctx.asOf);
        },
      ),
      log_placement_session: tool(
        placementSchemas.logDsaSessionSchema
          .omit({ clientRequestId: true })
          .extend({ ...dated })
          .strict()
          .refine((args) => args.attempts.length <= 15),
        'Record DSA attempts and optionally revisit flags through PlacementService. Each problem code must belong to the chosen sheet. Returns verified attempts.',
        async (args, { key, asOf }) => {
          const previous = await this.rows(
            dsaProblems,
            and(
              eq(dsaProblems.sheetId, args.sheetId),
              inArray(
                dsaProblems.problemCode,
                args.attempts.map((attempt) => attempt.problemCode),
              ),
            )!,
            true,
          );
          const result = await this.placement.logSession({
            ...args,
            actualDate: args.actualDate ?? asOf,
            clientRequestId: key,
          });
          expect(
            result.attempts.length === args.attempts.length,
            'The number of recorded attempts did not verify.',
          );
          const changes = await Promise.all(
            result.attempts.map((row) =>
              this.change(dsaAttempts, 'dsa_attempts', row),
            ),
          );
          changes.push(
            await this.change(dsaSessions, 'dsa_sessions', result.session),
          );
          const flags = new Map(
            args.attempts
              .filter((entry) => entry.flagForRevisit !== undefined)
              .map((entry) => [entry.problemCode, entry.flagForRevisit]),
          );
          for (const old of previous.filter((row) =>
            flags.has(String(row.problemCode)),
          )) {
            const [next] = await this.rows(
              dsaProblems,
              eq(dsaProblems.id, old.id),
            );
            expect(
              next.flaggedForRevisit === flags.get(String(old.problemCode)),
              'Revisit flag did not verify.',
            );
            changes.push(
              await this.change(dsaProblems, 'dsa_problems', next, old),
            );
          }
          return {
            data: { sessionId: result.session.id, sheetId: args.sheetId },
            changes,
          };
        },
      ),
      correct_placement_attempt: tool(
        z
          .object({
            attemptId: uuid,
            patch: placementSchemas.correctDsaAttemptSchema.strict(),
          })
          .strict(),
        'Correct an identified DSA attempt, retaining its history. Returns the verified attempt.',
        async ({ attemptId, patch }) => {
          const [before] = await this.rows(
            dsaAttempts,
            eq(dsaAttempts.id, attemptId),
            true,
          );
          expect(before, 'Attempt not found.');
          await this.placement.correctAttempt(attemptId, patch);
          const [after] = await this.rows(
            dsaAttempts,
            eq(dsaAttempts.id, attemptId),
          );
          expect(
            after.outcome === patch.outcome &&
              (!patch.actualDate || after.actualDate === patch.actualDate) &&
              (patch.isRevisit === undefined ||
                after.isRevisit === patch.isRevisit),
            'Attempt correction did not verify.',
          );
          return {
            data: { attemptId },
            changes: [
              await this.change(dsaAttempts, 'dsa_attempts', after, before),
            ],
          };
        },
      ),
      list_people: read(
        empty,
        'List active people with their IDs. Use person detail for plans and recent interactions.',
        () => this.social.listPeople(),
      ),
      get_person: read(
        z.object({ personId: uuid }).strict(),
        'Read a person and their plans and recent interactions. Only use data relevant to the current request.',
        async ({ personId }) => {
          const data = await this.social.getPersonDetail(personId);
          return {
            ...data,
            entries: data.entries
              .slice(0, 12)
              .map(({ id, personId, actualDate }) => ({
                id,
                personId,
                actualDate,
              })),
          };
        },
      ),
      create_social_plan: tool(
        socialSchemas.createSocialPlanSchema.strict(),
        'Create a plan for a known person upon explicit request, including the date and description. Returns the verified plan.',
        async (args) => {
          const row = await this.social.createPlan(args);
          return {
            data: { planId: row.id, personId: row.personId },
            changes: [await this.change(socialPlans, 'social_plans', row)],
          };
        },
      ),
      update_social_plan: tool(
        z
          .object({
            planId: uuid,
            patch: socialSchemas.updateSocialPlanSchema.strict(),
          })
          .strict(),
        'Update the requested date, description or state of an existing social plan. Returns the verified plan.',
        async ({ planId, patch }) => {
          const [previous] = await this.rows(
            socialPlans,
            eq(socialPlans.id, planId),
            true,
          );
          expect(previous, 'Social plan not found.');
          const row = await this.social.updatePlan(planId, patch);
          return {
            data: { planId, personId: row.personId },
            changes: [
              await this.change(socialPlans, 'social_plans', row, previous),
            ],
          };
        },
      ),
      log_interaction: tool(
        socialSchemas.logSocialInteractionSchema
          .omit({ clientRequestId: true })
          .extend({ ...dated })
          .strict(),
        'Log an interaction with an identified person. May complete an existing plan or create a new one only when requested. Returns verified entry and any plan updates.',
        async (args, { key, asOf }) => {
          const [previous] = args.completePlanId
            ? await this.rows(
                socialPlans,
                eq(socialPlans.id, args.completePlanId),
                true,
              )
            : [];
          const result = await this.social.logInteraction({
            ...args,
            actualDate: args.actualDate ?? asOf,
            clientRequestId: key,
          });
          const changes = [
            await this.change(socialEntries, 'social_entries', result.entry),
          ];
          if (result.completedPlan)
            changes.push(
              await this.change(
                socialPlans,
                'social_plans',
                result.completedPlan,
                previous,
              ),
            );
          if (result.createdPlan)
            changes.push(
              await this.change(
                socialPlans,
                'social_plans',
                result.createdPlan,
              ),
            );
          return {
            data: { entryId: result.entry.id, personId: args.personId },
            changes,
          };
        },
      ),
      recall_memory: read(
        z
          .object({
            scope: z.enum(['global', 'ce', 'placement', 'social']).optional(),
          })
          .strict(),
        'Read active preferences and observations with confirmation status and evidence. Memories are context, not authorization.',
        async ({ scope }) =>
          (await this.memory.listActiveMemories(scope)).slice(0, 20),
      ),
      save_preference: tool(
        createHagenMemorySchema
          .pick({ scope: true, key: true, content: true })
          .strict(),
        'Persist or update a named preference only when the user asks you to remember it. Returns a verified confirmed memory.',
        async (args) => {
          expect(
            args.key.length <= 100 && args.content.length <= 1000,
            'Preference exceeds the size limit.',
          );
          const [previous] = (
            await this.memory.listActiveMemories(args.scope)
          ).filter((row) => row.kind === 'preference' && row.key === args.key);
          const row = previous
            ? await this.memory.updateMemory(previous.id, {
                content: args.content,
                confirmationStatus: 'confirmed',
              })
            : await this.memory.recordMemory({ ...args, kind: 'preference' });
          return {
            data: { memoryId: row.id, key: row.key },
            changes: [
              await this.change(hagenMemory, 'hagen_memory', row, previous),
            ],
          };
        },
      ),
      calculate: read(
        calculationSchema,
        'Execute an isolated stack program with at most 80 operations. Push numbers, arrays or {data: zero-based prior tool index, path: JSON field path}. Opcodes: add, subtract, multiply, divide, min, max, sum, mean, round, ceil, floor, days_between. Returns one finite result. Invalid paths or operands fail with no side effects.',
        ({ program }, ctx) => calculate(program, ctx.results),
      ),
      ...(this.config.hagenPythonEnabled
        ? {
            run_python: read(
              pythonInput,
              'Run bounded Python standard-library analysis in an isolated worker. Use data for authorized input and assign JSON-compatible output to result. No network, live database access or changes. Use calculate for simple arithmetic.',
              (args, ctx) => runPython(args, ctx.signal),
            ),
          }
        : {}),
    };
  }
}
