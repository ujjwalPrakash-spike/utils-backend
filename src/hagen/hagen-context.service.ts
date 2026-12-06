import { Injectable } from '@nestjs/common';
import {
  addDays,
  compareDates,
  LocalDate,
  parseLocalDate,
} from '../planning/date-utils';
import {
  PlanningRepository,
  type PlanSnapshotData,
} from '../planning/planning.repository';
import { PlanningService } from '../planning/planning.service';
import {
  computeSchedule,
  type DayPurpose,
  type MilestonePolicy,
  type MilestoneStatus,
  type SchedulerOutput,
} from '../planning/scheduler';
import { HagenMemoryService } from './hagen-memory.service';

const WEEKDAY_NAMES: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

export interface HagenOptionSummary {
  optionId: string;
  label: string;
  kind: 'apply_schedule' | 'keep_current';
  datesFreed: LocalDate[];
  bufferDaysConsumed: number;
  remainingBufferDays: number;
  protectedConflicts: string[];
  movedMilestones: Array<{
    code: string;
    fromStart: LocalDate;
    fromDue: LocalDate;
    toStart: LocalDate;
    toDue: LocalDate;
  }>;
  schedulerOutput?: SchedulerOutput;
}

@Injectable()
export class HagenContextService {
  constructor(
    private readonly planningRepo: PlanningRepository,
    private readonly planningService: PlanningService,
    private readonly memoryService: HagenMemoryService,
  ) {}

  resolveTargetDatesFromText(
    text: string,
    asOfDate: LocalDate,
    inheritedDates: LocalDate[] = [],
  ): LocalDate[] {
    const dates = new Set<LocalDate>(inheritedDates);

    // Explicit YYYY-MM-DD dates in text
    const isoMatches = text.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [];
    for (const d of isoMatches) {
      try {
        parseLocalDate(d);
        dates.add(d);
      } catch {
        // ignore invalid dates
      }
    }

    // Weekday names in text (next occurrence >= asOfDate)
    const lower = text.toLowerCase();
    for (const [name, targetDay] of Object.entries(WEEKDAY_NAMES)) {
      if (lower.includes(name)) {
        const { year, month, day } = parseLocalDate(asOfDate);
        const currentDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
        const delta = (targetDay - currentDay + 7) % 7;
        dates.add(addDays(asOfDate, delta));
      }
    }

    return [...dates].sort(compareDates);
  }

  async prepareAndEvaluateFreeText(params: {
    originalRequest: string;
    asOfDate: LocalDate;
    inheritedDates?: LocalDate[];
    explicitDates?: LocalDate[];
  }) {
    const targetDates =
      params.explicitDates && params.explicitDates.length > 0
        ? [
            ...new Set([
              ...(params.inheritedDates ?? []),
              ...params.explicitDates,
            ]),
          ].sort(compareDates)
        : this.resolveTargetDatesFromText(
            params.originalRequest,
            params.asOfDate,
            params.inheritedDates ?? [],
          );

    const currentVersion = await this.planningRepo.findCurrentPlanVersion();
    const snapshot = currentVersion
      ? await this.planningRepo.loadPlanSnapshot(currentVersion)
      : null;

    const [memories, postponementCount] = await Promise.all([
      this.memoryService.listActiveMemories(),
      this.memoryService.getPostponementCountFromEvents(),
    ]);

    if (!snapshot) {
      const needsClarification = targetDates.length === 0;
      return {
        targetDates,
        basePlanVersionId: null,
        factRevision: null,
        needsClarification,
        clarificationQuestion: needsClarification
          ? 'Which date or weekday would you like to keep free?'
          : null,
        alreadyFree: !needsClarification,
        options: [] as HagenOptionSummary[],
        compactContext: {
          asOfDate: params.asOfDate,
          targetDates,
          planAvailable: false,
          postponementCount,
          memories: memories.map((m) => ({
            kind: m.kind,
            scope: m.scope,
            content: m.content,
          })),
        },
        contextRefs: {
          planVersionId: null,
          memoryIds: memories.map((m) => m.id),
          targetDates,
        },
      };
    }

    const factRevision = this.planningService.computeFactRevision(snapshot);

    // Check if targetDates currently have any scheduled study allocations
    const schedByMilestoneId = new Map(
      snapshot.schedules.map((s) => [s.milestoneId, s]),
    );
    const affectedMilestones = snapshot.milestones.filter((m) => {
      const s = schedByMilestoneId.get(m.id);
      if (!s) return false;
      return targetDates.some((d) => (s.allocatedDays?.[d] ?? 0) > 0);
    });

    const needsClarification = targetDates.length === 0;
    const alreadyFree = !needsClarification && affectedMilestones.length === 0;

    const options: HagenOptionSummary[] = [];
    if (!alreadyFree) {
      const freeSet = new Set(targetDates);
      const output = computeSchedule({
        mode: 'forecast',
        goals: snapshot.goals.map((g) => ({
          id: g.id,
          title: g.title,
          targetDate: g.targetDate,
          isProtected: g.isProtected,
        })),
        milestones: snapshot.milestones
          .filter((m) => schedByMilestoneId.has(m.id))
          .map((m) => {
            const s = schedByMilestoneId.get(m.id)!;
            return {
              id: m.id,
              code: m.code,
              title: m.title,
              goalId: m.goalId,
              kind: m.kind,
              status: m.status as MilestoneStatus,
              completedOn: m.completedOn,
              startDate: s.startDate,
              dueDate: s.dueDate,
              originalEstimateDays: Number(s.originalEstimateDays),
              remainingEstimateDays: Number(s.remainingEstimateDays),
              policy: s.policy as MilestonePolicy,
              allocatedDays: s.allocatedDays ?? {},
            };
          }),
        dependencies: snapshot.dependencies.map((d) => ({
          predecessorId: d.predecessorId,
          successorId: d.successorId,
        })),
        capacities: snapshot.capacities.map((c) => ({
          date: c.date,
          capacityUnits: freeSet.has(c.date) ? 0 : Number(c.capacityUnits),
          purpose: freeSet.has(c.date)
            ? 'unavailable'
            : (c.purpose as DayPurpose),
        })),
      });

      const movedMilestones = output.milestones
        .filter((m) => {
          const prev = schedByMilestoneId.get(m.milestoneId);
          return (
            prev &&
            (prev.startDate !== m.startDate || prev.dueDate !== m.dueDate)
          );
        })
        .map((m) => {
          const prev = schedByMilestoneId.get(m.milestoneId)!;
          return {
            code: m.code,
            fromStart: prev.startDate,
            fromDue: prev.dueDate,
            toStart: m.startDate,
            toDue: m.dueDate,
          };
        });

      if (output.ok) {
        options.push({
          optionId: 'opt_free_days',
          label: `Keep ${targetDates.join(', ')} free and shift affected work`,
          kind: 'apply_schedule',
          datesFreed: targetDates,
          bufferDaysConsumed: output.bufferDaysConsumed,
          remainingBufferDays: output.remainingBufferDays,
          protectedConflicts: [],
          movedMilestones,
          schedulerOutput: output,
        });
      }

      options.push({
        optionId: 'opt_keep_current',
        label: 'Keep current plan unchanged',
        kind: 'keep_current',
        datesFreed: [],
        bufferDaysConsumed: 0,
        remainingBufferDays: output.remainingBufferDays,
        protectedConflicts: output.conflicts.map((c) => c.message),
        movedMilestones: [],
      });
    }

    // Strictly compact, privacy-safe context (NO social journals, NO person names, NO credentials)
    const compactContext = this.buildCompactScheduleContext(
      snapshot,
      params.asOfDate,
      targetDates,
      alreadyFree,
      options,
      postponementCount,
      memories.map((m) => ({
        kind: m.kind,
        scope: m.scope,
        content: m.content,
      })),
    );

    return {
      targetDates,
      basePlanVersionId: currentVersion!.id,
      factRevision,
      needsClarification,
      clarificationQuestion: needsClarification
        ? 'Which date or weekday would you like to keep free?'
        : null,
      alreadyFree,
      options,
      compactContext,
      contextRefs: {
        planVersionId: currentVersion!.id,
        milestoneCodes: affectedMilestones.map((m) => m.code),
        memoryIds: memories.map((m) => m.id),
        targetDates,
      },
    };
  }

  private buildCompactScheduleContext(
    snapshot: PlanSnapshotData,
    asOfDate: LocalDate,
    targetDates: LocalDate[],
    alreadyFree: boolean,
    options: HagenOptionSummary[],
    postponementCount: number,
    memories: Array<{ kind: string; scope: string; content: string }>,
  ): Record<string, unknown> {
    const schedByMilestoneId = new Map(
      snapshot.schedules.map((s) => [s.milestoneId, s]),
    );
    return {
      asOfDate,
      planVersionNumber: snapshot.version.versionNumber,
      targetDates,
      alreadyFree,
      protectedGoals: snapshot.goals
        .filter((g) => g.isProtected)
        .map((g) => ({
          workspace: g.workspace,
          title: g.title,
          targetDate: g.targetDate,
        })),
      affectedWindowMilestones: snapshot.milestones
        .filter((m) => schedByMilestoneId.has(m.id))
        .map((m) => {
          const s = schedByMilestoneId.get(m.id)!;
          return {
            code: m.code,
            startDate: s.startDate,
            dueDate: s.dueDate,
            policy: s.policy,
          };
        }),
      options: options.map((o) => ({
        optionId: o.optionId,
        label: o.label,
        bufferDaysConsumed: o.bufferDaysConsumed,
        remainingBufferDays: o.remainingBufferDays,
        movedMilestones: o.movedMilestones,
        protectedConflicts: o.protectedConflicts,
      })),
      postponementCount,
      memories,
    };
  }
}
