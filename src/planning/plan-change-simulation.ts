import { addDays, diffDays, fromHalfUnits, toHalfUnits } from './date-utils';
import { simulateDateShift, type DateShift } from './plan-date-shift';
import {
  computeSchedule,
  type SchedulerInput,
  type SchedulerOutput,
} from './scheduler';

export type PlanChange =
  | DateShift
  | { type: 'free_dates'; dates: string[] }
  | { type: 'accelerate_ce'; days: number; goalIds: string[] }
  | { type: 'reorder'; first: string[]; before: string[] }
  | {
      type: 'bulk_deadline';
      milestoneIds: string[];
      finishBy?: string;
      repackOnTime?: boolean;
    }
  | {
      type: 'chapter_deadline';
      milestoneIds: string[];
      chapterMilestoneId?: string | null;
      objective:
        | { date: string }
        | { finishBy: string }
        | { shiftDays: number }
        | { earliest: true };
    };

export function chapterDeadlineAnchor(
  milestones: SchedulerInput['milestones'],
  change: Extract<PlanChange, { type: 'chapter_deadline' }>,
) {
  const closesWork = (status: string) =>
    status === 'completed' || status === 'dropped';
  const primary = milestones.find(
    (row) => row.id === change.chapterMilestoneId,
  );
  if (primary && !closesWork(primary.status)) return primary;
  const ids = new Set(change.milestoneIds);
  return milestones
    .filter(
      (row) =>
        ids.has(row.id) &&
        !closesWork(row.status) &&
        row.remainingEstimateDays > 0,
    )
    .sort(
      (a, b) => b.dueDate.localeCompare(a.dueDate) || a.id.localeCompare(b.id),
    )[0];
}

/** Replan the affected work, preserving other calendars, recorded work and hard dependencies. */
export function simulatePlanChange(
  original: SchedulerInput,
  change: PlanChange,
  today: string,
  allowContingency: boolean,
  accelerationStartOffset = 0,
) {
  if (change.type === 'date_shift')
    return simulateDateShift(original, change, today, allowContingency);
  const isOpen = (m: SchedulerInput['milestones'][number]) =>
    m.status !== 'completed' &&
    m.status !== 'dropped' &&
    m.remainingEstimateDays > 0;
  const active = original.milestones.filter(isOpen);
  const byId = new Map(original.milestones.map((m) => [m.id, m]));
  const free = new Set(change.type === 'free_dates' ? change.dates : []);
  if ([...free].some((date) => date < today))
    throw new Error('Past dates cannot be freed.');
  const order = (a: (typeof active)[number], b: (typeof active)[number]) =>
    a.startDate.localeCompare(b.startDate) ||
    a.dueDate.localeCompare(b.dueDate) ||
    a.code.localeCompare(b.code);
  const syllabus =
    change.type === 'accelerate_ce'
      ? active
          .filter(
            (m) => change.goalIds.includes(m.goalId) && m.kind === 'study',
          )
          .sort(order)
      : [];
  const bulk = change.type === 'bulk_deadline' ? change : undefined;
  const finishOf = (m: (typeof active)[number]) =>
    Object.keys(m.allocatedDays).sort().at(-1) ?? m.dueDate;
  const fitsExistingDeadline = (m: (typeof active)[number], deadline: string) =>
    Object.entries(m.allocatedDays).reduce(
      (capacity, [date, amount]) =>
        date >= today && date <= deadline
          ? capacity + toHalfUnits(amount)
          : capacity,
      0,
    ) >= toHalfUnits(m.remainingEstimateDays) && finishOf(m) <= deadline;
  const selected = bulk
    ? active.filter((m) => bulk.milestoneIds.includes(m.id))
    : [];
  const focus =
    change.type === 'accelerate_ce'
      ? syllabus
      : change.type === 'free_dates'
        ? active.filter((m) =>
            [...free].some((date) => (m.allocatedDays[date] ?? 0) > 0),
          )
        : bulk
          ? selected.filter(
              (m) =>
                bulk.repackOnTime ||
                !bulk.finishBy ||
                !fitsExistingDeadline(m, bulk.finishBy),
            )
          : active.filter((m) =>
              (change.type === 'chapter_deadline'
                ? change.milestoneIds
                : change.type === 'reorder'
                  ? [...change.first, ...change.before]
                  : []
              ).includes(m.id),
            );
  const deadlineChange = change.type === 'chapter_deadline';
  const anchor = deadlineChange
    ? chapterDeadlineAnchor(original.milestones, change)
    : undefined;
  const oldFinish =
    (bulk ? selected.map(finishOf).sort().at(-1) : anchor?.dueDate) ??
    (deadlineChange ? focus : syllabus)
      .map((m) => m.dueDate)
      .sort()
      .at(-1) ??
    null;
  const target = bulk
    ? (bulk.finishBy ?? null)
    : oldFinish && change.type === 'accelerate_ce'
      ? addDays(oldFinish, -change.days)
      : oldFinish && deadlineChange
        ? 'date' in change.objective
          ? change.objective.date
          : 'finishBy' in change.objective
            ? change.objective.finishBy
            : 'shiftDays' in change.objective
              ? addDays(oldFinish, change.objective.shiftDays)
              : null
        : null;
  const affected = new Set(
    focus
      .filter((m) => m.policy === 'movable' || change.type === 'free_dates')
      .map((m) => m.id),
  );
  const unchanged = () => ({
    output: null,
    oldFinish,
    target,
    finish: oldFinish,
    daysGained: 0,
    conflicts: [] as string[],
  });
  if (bulk && target && target < today)
    return {
      ...unchanged(),
      conflicts: ['The requested finish date has already passed.'],
    };
  if (bulk && !selected.length)
    return {
      ...unchanged(),
      conflicts: ['There is no unfinished scheduled work in this scope.'],
    };
  if (bulk?.finishBy && focus.some((m) => m.policy === 'fixed'))
    return {
      ...unchanged(),
      conflicts: focus
        .filter((m) => m.policy === 'fixed')
        .map((m) =>
          target && finishOf(m) > target
            ? `${m.title} is fixed and finishes on ${finishOf(m)}.`
            : `${m.title} is fixed and has too little remaining scheduled time.`,
        ),
    };
  if (!focus.length)
    return deadlineChange
      ? {
          ...unchanged(),
          conflicts: ['This chapter has no remaining scheduled study work.'],
        }
      : unchanged();
  if (deadlineChange && anchor && anchor.policy === 'fixed')
    return {
      ...unchanged(),
      conflicts: ['The chapter deadline is fixed.'],
    };
  if (
    deadlineChange &&
    oldFinish === target &&
    !('finishBy' in change.objective)
  )
    return unchanged();
  if (deadlineChange && 'finishBy' in change.objective) {
    const currentForecast = focus
      .map((row) => Object.keys(row.allocatedDays).sort().at(-1) ?? row.dueDate)
      .sort()
      .at(-1)!;
    if (currentForecast <= change.objective.finishBy)
      return { ...unchanged(), finish: currentForecast };
  }
  if (
    deadlineChange &&
    (focus.some((m) => m.policy === 'fixed') || (target && target < today))
  )
    return {
      ...unchanged(),
      conflicts: [
        target && target < today
          ? 'The requested deadline has already passed.'
          : 'This chapter has fixed study work that needs a separate change.',
      ],
    };
  if (change.type === 'reorder') {
    for (const ids of [change.first, change.before]) {
      if (!focus.some((m) => ids.includes(m.id)))
        throw new Error(
          'Both chapters need active scheduled study milestones.',
        );
    }
    const first = focus.filter((m) => change.first.includes(m.id));
    const second = focus.filter((m) => change.before.includes(m.id));
    if (first.every((a) => second.every((b) => a.dueDate <= b.startDate)))
      return unchanged();
    if (focus.some((m) => m.policy === 'fixed' || m.status === 'in_progress'))
      throw new Error(
        'The requested chapter order would move fixed or already-started work.',
      );
  }

  // Freeing a day or changing chapter order may push downstream work. During
  // acceleration external deadlines stay anchored to their existing dates.
  if (change.type === 'free_dates' || change.type === 'reorder') {
    for (let expanded = true; expanded;) {
      expanded = false;
      for (const edge of original.dependencies) {
        if (
          affected.has(edge.predecessorId) &&
          !affected.has(edge.successorId) &&
          isOpen(byId.get(edge.successorId)!)
        ) {
          affected.add(edge.successorId);
          expanded = true;
        }
      }
    }
  }

  const reserved = new Map<string, number>();
  for (const m of active) {
    if (affected.has(m.id)) continue;
    for (const [date, amount] of Object.entries(m.allocatedDays)) {
      if (date >= today)
        reserved.set(date, (reserved.get(date) ?? 0) + toHalfUnits(amount));
    }
  }
  const moving = active.filter((m) => affected.has(m.id));
  if (!moving.length)
    return { ...unchanged(), conflicts: ['The remaining CE work is fixed.'] };

  const externalPred = (id: string) => {
    const m = byId.get(id)!;
    if (m.status === 'dropped') return null;
    if (
      deadlineChange &&
      anchor?.id === id &&
      target &&
      !('finishBy' in change.objective) &&
      !Object.keys(m.allocatedDays).length
    )
      return target;
    return (
      m.completedOn ?? Object.keys(m.allocatedDays).sort().at(-1) ?? m.dueDate
    );
  };
  const reorderOrigin =
    change.type === 'reorder' ? focus.map((m) => m.startDate).sort()[0] : today;
  const visibleOrder =
    change.type === 'reorder'
      ? [
          ...focus.filter((m) => change.first.includes(m.id)).sort(order),
          ...focus.filter((m) => change.before.includes(m.id)).sort(order),
        ]
      : syllabus;
  const dependencies = original.dependencies.filter(
    (d) => affected.has(d.predecessorId) && affected.has(d.successorId),
  );
  for (let i = 1; i < visibleOrder.length; i++) {
    const predecessorId = visibleOrder[i - 1].id;
    const successorId = visibleOrder[i].id;
    if (
      affected.has(predecessorId) &&
      affected.has(successorId) &&
      !dependencies.some(
        (edge) =>
          edge.predecessorId === predecessorId &&
          edge.successorId === successorId,
      )
    ) {
      dependencies.push({ predecessorId, successorId, handoffDays: 0 });
    }
  }

  const result = computeSchedule({
    mode: 'forecast',
    allowEarlyContingency: allowContingency,
    goals: original.goals,
    dependencies,
    milestones: moving.map((m) => {
      const isTarget = focus.some((entry) => entry.id === m.id);
      const isAccelerated =
        (change.type === 'accelerate_ce' || deadlineChange || Boolean(bulk)) &&
        isTarget;
      const cutoff = isAccelerated
        ? addDays(today, accelerationStartOffset)
        : change.type === 'reorder' && isTarget
          ? reorderOrigin
          : m.startDate;
      const externalStarts = original.dependencies
        .filter((d) => d.successorId === m.id && !affected.has(d.predecessorId))
        .flatMap((edge) => {
          const date = externalPred(edge.predecessorId);
          return date ? [addDays(date, edge.handoffDays ?? 1)] : [];
        });
      const startDate = [today, cutoff, ...externalStarts].sort().at(-1)!;
      const dueDate =
        m.policy === 'fixed'
          ? m.dueDate
          : [startDate, deadlineChange && target ? target : m.dueDate]
              .sort()
              .at(-1)!;
      return {
        ...m,
        startDate,
        dueDate,
        allocatedDays:
          isAccelerated || (change.type === 'reorder' && isTarget)
            ? {}
            : Object.fromEntries(
                Object.entries(m.allocatedDays).filter(
                  ([date]) => date >= today && !free.has(date),
                ),
              ),
      };
    }),
    capacities: original.capacities
      .filter((c) => c.date >= today)
      .map((c) => {
        const capacityUnits = fromHalfUnits(
          Math.max(
            0,
            toHalfUnits(c.capacityUnits) - (reserved.get(c.date) ?? 0),
          ),
        );
        return {
          ...c,
          capacityUnits,
          purpose:
            free.has(c.date) ||
            (c.purpose === 'contingency' && !allowContingency)
              ? 'unavailable'
              : c.purpose,
        };
      }),
  });
  if (!result.ok)
    return {
      ...unchanged(),
      conflicts: result.conflicts.map((conflict) => conflict.message),
    };

  const replacements = new Map(
    result.milestones.map((m) => [m.milestoneId, m]),
  );
  const conflicts: string[] = [];
  for (const edge of original.dependencies) {
    if (!affected.has(edge.predecessorId) && !affected.has(edge.successorId))
      continue;
    const successor = byId.get(edge.successorId)!;
    if (!isOpen(successor)) continue;
    const predecessorFinish =
      replacements.get(edge.predecessorId)?.dueDate ??
      externalPred(edge.predecessorId);
    const successorStart =
      replacements.get(successor.id)?.startDate ?? successor.startDate;
    if (
      predecessorFinish &&
      successorStart < addDays(predecessorFinish, edge.handoffDays ?? 1)
    ) {
      conflicts.push(
        `${successor.title} must start after ${byId.get(edge.predecessorId)!.title}.`,
      );
    }
  }
  for (let i = 1; i < visibleOrder.length; i++) {
    const before = visibleOrder[i - 1];
    const after = visibleOrder[i];
    if (
      (replacements.get(before.id)?.dueDate ?? before.dueDate) >
      (replacements.get(after.id)?.startDate ?? after.startDate)
    ) {
      conflicts.push(
        `The available days cannot preserve the requested sequence at ${after.title}.`,
      );
    }
  }
  if (conflicts.length) return { ...unchanged(), conflicts };

  const finish =
    (bulk ? selected : deadlineChange ? focus : syllabus)
      .map(
        (m) =>
          replacements.get(m.id)?.dueDate ?? (bulk ? finishOf(m) : m.dueDate),
      )
      .sort()
      .at(-1) ?? null;
  const daysGained = oldFinish && finish ? diffDays(finish, oldFinish) : 0;
  const output: SchedulerOutput = {
    ...result,
    remainingBufferDays: original.capacities
      .filter((c) => c.date >= today && c.purpose === 'contingency')
      .reduce(
        (total, capacity) =>
          total +
          Math.max(
            0,
            capacity.capacityUnits -
              fromHalfUnits(reserved.get(capacity.date) ?? 0) -
              result.milestones.reduce(
                (sum, m) => sum + (m.allocatedDays[capacity.date] ?? 0),
                0,
              ),
          ),
        0,
      ),
    milestones: original.milestones.map((m) => {
      const next = replacements.get(m.id);
      if (!next)
        return {
          milestoneId: m.id,
          code: m.code,
          startDate: m.startDate,
          dueDate: m.dueDate,
          remainingEstimateDays: m.remainingEstimateDays,
          allocatedDays: m.allocatedDays,
          moved: false,
        };
      const history = Object.fromEntries(
        Object.entries(m.allocatedDays).filter(
          ([date]) => date < today && m.status === 'in_progress',
        ),
      );
      const startDate = [...Object.keys(history), next.startDate].sort()[0];
      return {
        ...next,
        startDate,
        allocatedDays: { ...history, ...next.allocatedDays },
        moved: startDate !== m.startDate || next.dueDate !== m.dueDate,
      };
    }),
  };
  return {
    output: change.type === 'accelerate_ce' && daysGained <= 0 ? null : output,
    oldFinish,
    target,
    finish,
    daysGained,
    conflicts,
  };
}
