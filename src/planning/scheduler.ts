import {
  addDays,
  compareDates,
  diffDays,
  fromHalfUnits,
  LocalDate,
  maxDate,
  parseLocalDate,
  toHalfUnits,
} from './date-utils';

export type DayPurpose =
  'study' | 'contingency' | 'protected_revision' | 'unavailable';

export type MilestonePolicy = 'fixed' | 'movable';
export type MilestoneStatus =
  'pending' | 'in_progress' | 'completed' | 'dropped';

export interface SchedulerGoalInput {
  id: string;
  title: string;
  targetDate: LocalDate;
  isProtected: boolean;
}

export interface SchedulerMilestoneInput {
  id: string;
  code: string;
  title: string;
  goalId: string;
  kind: string;
  status: MilestoneStatus;
  completedOn: LocalDate | null;
  startDate: LocalDate;
  dueDate: LocalDate;
  originalEstimateDays: number;
  remainingEstimateDays: number;
  policy: MilestonePolicy;
  allocatedDays: Record<LocalDate, number>;
}

export interface SchedulerDependencyInput {
  predecessorId: string;
  successorId: string;
  handoffDays?: 0 | 1;
}

export interface SchedulerDayCapacityInput {
  date: LocalDate;
  capacityUnits: number;
  purpose: DayPurpose;
}

export interface SchedulerInput {
  mode: 'baseline' | 'forecast';
  allowEarlyContingency?: boolean;
  goals: SchedulerGoalInput[];
  milestones: SchedulerMilestoneInput[];
  dependencies: SchedulerDependencyInput[];
  capacities: SchedulerDayCapacityInput[];
}

export interface ScheduledMilestoneResult {
  milestoneId: string;
  code: string;
  startDate: LocalDate;
  dueDate: LocalDate;
  remainingEstimateDays: number;
  allocatedDays: Record<LocalDate, number>;
  moved: boolean;
}

export interface ScheduleConflict {
  type:
    | 'dependency_cycle'
    | 'fixed_deadline_infeasible'
    | 'protected_goal_threatened'
    | 'insufficient_horizon'
    | 'invalid_input';
  message: string;
  milestoneId?: string;
  milestoneCode?: string;
  goalId?: string;
  runwayLostDays?: number;
}

export interface SchedulerOutput {
  ok: boolean;
  milestones: ScheduledMilestoneResult[];
  consumedContingencyDates: LocalDate[];
  bufferDaysConsumed: number;
  remainingBufferDays: number;
  conflicts: ScheduleConflict[];
}

interface CapacitySlot {
  date: LocalDate;
  totalHalfUnits: number;
  remainingHalfUnits: number;
  purpose: DayPurpose;
}

/**
 * Pure, deterministic scheduler using Asia/Kolkata local dates and half-day units.
 * Used identically for Base Plan validation, forecast preview, and approval.
 */
export function computeSchedule(input: SchedulerInput): SchedulerOutput {
  const conflicts: ScheduleConflict[] = [];

  // 1. Validate dates & estimates
  const milestoneMap = new Map<string, SchedulerMilestoneInput>();
  for (const m of input.milestones) {
    try {
      parseLocalDate(m.startDate);
      parseLocalDate(m.dueDate);
      if (m.completedOn) parseLocalDate(m.completedOn);
      toHalfUnits(m.originalEstimateDays);
      toHalfUnits(m.remainingEstimateDays);
    } catch (err: unknown) {
      return {
        ok: false,
        milestones: [],
        consumedContingencyDates: [],
        bufferDaysConsumed: 0,
        remainingBufferDays: 0,
        conflicts: [
          {
            type: 'invalid_input',
            milestoneId: m.id,
            milestoneCode: m.code,
            message: err instanceof Error ? err.message : 'Invalid milestone.',
          },
        ],
      };
    }

    if (compareDates(m.startDate, m.dueDate) > 0) {
      return {
        ok: false,
        milestones: [],
        consumedContingencyDates: [],
        bufferDaysConsumed: 0,
        remainingBufferDays: 0,
        conflicts: [
          {
            type: 'invalid_input',
            milestoneId: m.id,
            milestoneCode: m.code,
            message: `Milestone ${m.code} has startDate (${m.startDate}) after dueDate (${m.dueDate}).`,
          },
        ],
      };
    }
    milestoneMap.set(m.id, m);
  }

  // 2. Build capacity timeline
  const capacitySlots: CapacitySlot[] = [...input.capacities]
    .sort((a, b) => compareDates(a.date, b.date))
    .map((c) => {
      parseLocalDate(c.date);
      const half = toHalfUnits(c.capacityUnits);
      return {
        date: c.date,
        totalHalfUnits: half,
        remainingHalfUnits: c.purpose === 'unavailable' ? 0 : half,
        purpose: c.purpose,
      };
    });
  const slotByDate = new Map<LocalDate, CapacitySlot>(
    capacitySlots.map((s) => [s.date, s]),
  );

  // 3. Validate dependencies & compute deterministic topological order
  const preds = new Map<string, SchedulerDependencyInput[]>();
  const succs = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const m of input.milestones) {
    preds.set(m.id, []);
    succs.set(m.id, []);
    inDegree.set(m.id, 0);
  }

  for (const dep of input.dependencies) {
    if (dep.predecessorId === dep.successorId) {
      return {
        ok: false,
        milestones: [],
        consumedContingencyDates: [],
        bufferDaysConsumed: 0,
        remainingBufferDays: 0,
        conflicts: [
          {
            type: 'dependency_cycle',
            milestoneId: dep.predecessorId,
            message: 'Milestone cannot depend on itself.',
          },
        ],
      };
    }
    if (
      !milestoneMap.has(dep.predecessorId) ||
      !milestoneMap.has(dep.successorId)
    ) {
      return {
        ok: false,
        milestones: [],
        consumedContingencyDates: [],
        bufferDaysConsumed: 0,
        remainingBufferDays: 0,
        conflicts: [
          {
            type: 'invalid_input',
            message: 'Dependency references an unknown milestone.',
          },
        ],
      };
    }
    preds.get(dep.successorId)!.push(dep);
    succs.get(dep.predecessorId)!.push(dep.successorId);
    inDegree.set(dep.successorId, (inDegree.get(dep.successorId) ?? 0) + 1);
  }

  const compareMilestoneTieBreak = (aId: string, bId: string): number => {
    const a = milestoneMap.get(aId)!;
    const b = milestoneMap.get(bId)!;
    const startCmp = compareDates(a.startDate, b.startDate);
    if (startCmp !== 0) return startCmp;
    const dueCmp = compareDates(a.dueDate, b.dueDate);
    if (dueCmp !== 0) return dueCmp;
    const policyA = a.policy === 'fixed' ? 0 : 1;
    const policyB = b.policy === 'fixed' ? 0 : 1;
    if (policyA !== policyB) return policyA - policyB;
    return a.code.localeCompare(b.code);
  };

  const ready: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) ready.push(id);
  }
  ready.sort(compareMilestoneTieBreak);

  const topoOrder: string[] = [];
  while (ready.length > 0) {
    const current = ready.shift()!;
    topoOrder.push(current);
    for (const nextId of succs.get(current) ?? []) {
      const nextDeg = (inDegree.get(nextId) ?? 0) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) {
        ready.push(nextId);
        ready.sort(compareMilestoneTieBreak);
      }
    }
  }

  if (topoOrder.length !== input.milestones.length) {
    return {
      ok: false,
      milestones: [],
      consumedContingencyDates: [],
      bufferDaysConsumed: 0,
      remainingBufferDays: 0,
      conflicts: [
        {
          type: 'dependency_cycle',
          message: 'Dependency graph contains a cycle.',
        },
      ],
    };
  }

  // 4. Schedule milestones in deterministic topological order
  const scheduledMap = new Map<string, ScheduledMilestoneResult>();
  const consumedContingencySet = new Set<LocalDate>();

  for (const milestoneId of topoOrder) {
    const m = milestoneMap.get(milestoneId)!;
    const predIds = preds.get(milestoneId) ?? [];

    let earliestFromDeps: LocalDate | null = null;
    for (const { predecessorId: pId, handoffDays } of predIds) {
      const predInput = milestoneMap.get(pId)!;
      const predScheduled = scheduledMap.get(pId)!;
      const predFinish =
        predInput.status === 'completed' && predInput.completedOn
          ? predInput.completedOn
          : (Object.keys(predScheduled.allocatedDays).sort().at(-1) ??
            predScheduled.dueDate);
      const handoffDate = addDays(predFinish, handoffDays ?? 1);
      earliestFromDeps = earliestFromDeps
        ? maxDate(earliestFromDeps, handoffDate)
        : handoffDate;
    }

    // Completed or dropped milestones preserve their record and consume no future capacity
    if (m.status === 'completed' || m.status === 'dropped') {
      scheduledMap.set(m.id, {
        milestoneId: m.id,
        code: m.code,
        startDate: m.startDate,
        dueDate: m.completedOn ?? m.dueDate,
        remainingEstimateDays: 0,
        allocatedDays: { ...m.allocatedDays },
        moved: false,
      });
      continue;
    }

    const neededHalf = toHalfUnits(m.remainingEstimateDays);
    if (neededHalf === 0) {
      scheduledMap.set(m.id, {
        milestoneId: m.id,
        code: m.code,
        startDate: m.startDate,
        dueDate: m.dueDate,
        remainingEstimateDays: 0,
        allocatedDays: {},
        moved: false,
      });
      continue;
    }

    const effectiveEarliestStart = earliestFromDeps
      ? maxDate(earliestFromDeps, m.startDate)
      : m.startDate;

    // Try preserving existing allocations if milestone wasn't pushed and capacity still fits
    const preserved = tryPreserveExistingAllocations(
      m,
      neededHalf,
      effectiveEarliestStart,
      slotByDate,
    );
    if (preserved) {
      for (const [d, units] of Object.entries(preserved)) {
        const slot = slotByDate.get(d)!;
        slot.remainingHalfUnits -= toHalfUnits(units);
        if (slot.purpose === 'contingency') {
          consumedContingencySet.add(d);
        }
      }
      const dates = Object.keys(preserved).sort(compareDates);
      scheduledMap.set(m.id, {
        milestoneId: m.id,
        code: m.code,
        startDate: dates[0],
        dueDate:
          input.mode === 'forecast'
            ? maxDate(m.dueDate, dates[dates.length - 1])
            : dates[dates.length - 1],
        remainingEstimateDays: m.remainingEstimateDays,
        allocatedDays: preserved,
        moved: false,
      });
      continue;
    }

    // Fixed milestone: must fit within [effectiveEarliestStart, m.dueDate]
    if (
      m.policy === 'fixed' &&
      compareDates(effectiveEarliestStart, m.dueDate) > 0
    ) {
      conflicts.push({
        type: 'fixed_deadline_infeasible',
        milestoneId: m.id,
        milestoneCode: m.code,
        message: `Fixed milestone ${m.code} cannot start until ${effectiveEarliestStart}, after its fixed due date ${m.dueDate}.`,
      });
    }

    // Allocate forward across capacity slots
    let remainingToPlace = neededHalf;
    const allocated: Record<LocalDate, number> = {};

    for (const slot of capacitySlots) {
      if (compareDates(slot.date, effectiveEarliestStart) < 0) {
        continue;
      }
      if (m.policy === 'fixed' && compareDates(slot.date, m.dueDate) > 0) {
        break;
      }
      if (!isSlotEligible(slot, m, input, effectiveEarliestStart)) {
        continue;
      }
      if (slot.remainingHalfUnits <= 0) {
        continue;
      }

      const take = Math.min(remainingToPlace, slot.remainingHalfUnits);
      slot.remainingHalfUnits -= take;
      remainingToPlace -= take;
      allocated[slot.date] = fromHalfUnits(take);
      if (slot.purpose === 'contingency') {
        consumedContingencySet.add(slot.date);
      }

      if (remainingToPlace === 0) {
        break;
      }
    }

    if (remainingToPlace > 0) {
      if (m.policy === 'fixed') {
        conflicts.push({
          type: 'fixed_deadline_infeasible',
          milestoneId: m.id,
          milestoneCode: m.code,
          message: `Fixed milestone ${m.code} does not have enough usable capacity between ${effectiveEarliestStart} and ${m.dueDate}.`,
        });
      } else {
        conflicts.push({
          type: 'insufficient_horizon',
          milestoneId: m.id,
          milestoneCode: m.code,
          message: `Insufficient capacity horizon to schedule ${m.code} (${fromHalfUnits(remainingToPlace)} study day(s) unplaced).`,
        });
      }

      scheduledMap.set(m.id, {
        milestoneId: m.id,
        code: m.code,
        startDate: m.startDate,
        dueDate: m.dueDate,
        remainingEstimateDays: m.remainingEstimateDays,
        allocatedDays: allocated,
        moved: true,
      });
      continue;
    }

    const allocatedDates = Object.keys(allocated).sort(compareDates);
    const newStart = allocatedDates[0];
    const newDue = allocatedDates[allocatedDates.length - 1];
    scheduledMap.set(m.id, {
      milestoneId: m.id,
      code: m.code,
      startDate: newStart,
      dueDate: newDue,
      remainingEstimateDays: m.remainingEstimateDays,
      allocatedDays: allocated,
      moved: newStart !== m.startDate || newDue !== m.dueDate,
    });
  }

  // 5. Check protected goal targets
  const goalMap = new Map(input.goals.map((g) => [g.id, g]));
  for (const goal of goalMap.values()) {
    if (!goal.isProtected) continue;
    let worstDue: LocalDate | null = null;
    for (const m of input.milestones) {
      if (m.goalId !== goal.id) continue;
      const sched = scheduledMap.get(m.id)!;
      if (compareDates(sched.dueDate, goal.targetDate) > 0) {
        worstDue = worstDue ? maxDate(worstDue, sched.dueDate) : sched.dueDate;
      }
    }
    if (worstDue) {
      const runwayLostDays = diffDays(goal.targetDate, worstDue);
      conflicts.push({
        type: 'protected_goal_threatened',
        goalId: goal.id,
        runwayLostDays,
        message: `Protected goal "${goal.title}" (${goal.targetDate}) is threatened by ${runwayLostDays} day(s) (projected finish ${worstDue}).`,
      });
    }
  }

  const totalContingencyHalf = capacitySlots
    .filter((s) => s.purpose === 'contingency')
    .reduce((sum, s) => sum + s.totalHalfUnits, 0);
  const remainingContingencyHalf = capacitySlots
    .filter((s) => s.purpose === 'contingency')
    .reduce((sum, s) => sum + s.remainingHalfUnits, 0);

  return {
    ok: conflicts.length === 0,
    milestones: input.milestones.map((m) => scheduledMap.get(m.id)!),
    consumedContingencyDates: [...consumedContingencySet].sort(compareDates),
    bufferDaysConsumed: fromHalfUnits(
      totalContingencyHalf - remainingContingencyHalf,
    ),
    remainingBufferDays: fromHalfUnits(remainingContingencyHalf),
    conflicts,
  };
}

function tryPreserveExistingAllocations(
  m: SchedulerMilestoneInput,
  neededHalf: number,
  effectiveEarliestStart: LocalDate,
  slotByDate: Map<LocalDate, CapacitySlot>,
): Record<LocalDate, number> | null {
  if (compareDates(effectiveEarliestStart, m.startDate) > 0) {
    return null;
  }

  const entries = Object.entries(m.allocatedDays)
    .filter(([, units]) => units > 0)
    .sort(([a], [b]) => compareDates(a, b));

  if (entries.length === 0) {
    return null;
  }

  let totalHalf = 0;
  const preserved: Record<LocalDate, number> = {};
  for (const [date, units] of entries) {
    if (compareDates(date, effectiveEarliestStart) < 0) {
      return null;
    }
    const slot = slotByDate.get(date);
    if (
      !slot ||
      slot.purpose === 'unavailable' ||
      (slot.purpose === 'protected_revision' && m.kind !== 'revision') ||
      (m.policy === 'fixed' && compareDates(date, m.dueDate) > 0)
    ) {
      return null;
    }
    const half = toHalfUnits(units);
    if (slot.remainingHalfUnits < half) {
      return null;
    }
    const take = Math.min(half, neededHalf - totalHalf);
    if (take > 0) {
      preserved[date] = fromHalfUnits(take);
      totalHalf += take;
    }
    if (totalHalf === neededHalf) {
      break;
    }
  }

  return totalHalf === neededHalf ? preserved : null;
}

function isSlotEligible(
  slot: CapacitySlot,
  m: SchedulerMilestoneInput,
  input: SchedulerInput,
  effectiveEarliestStart: LocalDate,
): boolean {
  if (slot.purpose === 'unavailable' || slot.remainingHalfUnits <= 0) {
    return false;
  }
  if (slot.purpose === 'study') {
    return true;
  }
  if (slot.purpose === 'protected_revision') {
    return m.kind === 'revision';
  }
  // Contingency days stay reserved during baseline creation, and are consumed in forecast mode
  // only when the milestone is pushed to/past its due date.
  if (slot.purpose === 'contingency') {
    if (input.mode === 'baseline') {
      return false;
    }
    return (
      (input.allowEarlyContingency ||
        compareDates(slot.date, m.dueDate) >= 0) &&
      compareDates(slot.date, effectiveEarliestStart) >= 0
    );
  }
  return false;
}
