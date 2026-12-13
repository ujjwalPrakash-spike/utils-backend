import { addDays, diffDays, toHalfUnits } from './date-utils';
import type { SchedulerInput, SchedulerOutput } from './scheduler';

export type DateShift = {
  type: 'date_shift';
  milestoneIds: string[];
  deadlineMarkers?: string[];
  objective:
    | { shiftDays: number }
    | { deadline: string }
    | { swap: true }
    | {
        swapGroups: [
          { ids: string[]; anchor: string | null },
          { ids: string[]; anchor: string | null },
        ];
      };
};

export function simulateDateShift(
  plan: SchedulerInput,
  change: DateShift,
  today: string,
  allowContingency: boolean,
) {
  const open = (m: SchedulerInput['milestones'][number]) =>
    m.status !== 'completed' &&
    m.status !== 'dropped' &&
    m.remainingEstimateDays > 0;
  const { objective } = change;
  const anchorIds = new Set([
    ...(change.deadlineMarkers ?? []),
    ...('swapGroups' in objective
      ? objective.swapGroups.map((group) => group.anchor)
      : []),
  ]);
  const selected = plan.milestones.filter(
    (m) =>
      change.milestoneIds.includes(m.id) &&
      (open(m) ||
        (anchorIds.has(m.id) && !['completed', 'dropped'].includes(m.status))),
  );
  const oldFinish =
    selected
      .map((m) => m.dueDate)
      .sort()
      .at(-1) ?? null;
  const conflicts: string[] = [];
  const offsets = new Map<string, number>();
  if (!selected.length)
    conflicts.push('There is no unfinished scheduled work in this selection.');
  if ('swap' in objective && selected.length !== 2)
    conflicts.push('Choose two distinct unfinished milestones to swap.');
  for (const [index, m] of selected.entries()) {
    const date =
      'deadline' in objective
        ? objective.deadline
        : 'swap' in objective
          ? selected[1 - index]?.dueDate
          : undefined;
    if (date || 'shiftDays' in objective)
      offsets.set(
        m.id,
        'shiftDays' in objective
          ? objective.shiftDays
          : diffDays(m.dueDate, date!),
      );
  }
  if ('swapGroups' in objective) {
    const groups = objective.swapGroups.map((group) => {
      const work = selected.filter((m) => group.ids.includes(m.id));
      const deadline =
        work.find((m) => m.id === group.anchor)?.dueDate ??
        work
          .map((m) => m.dueDate)
          .sort()
          .at(-1);
      return { work, deadline };
    });
    const [left, right] = groups;
    if (
      !left.deadline ||
      !right.deadline ||
      !left.work.some(open) ||
      !right.work.some(open)
    )
      conflicts.push(
        'Both chapters need unfinished scheduled study work to swap.',
      );
    else {
      const delta = diffDays(left.deadline, right.deadline);
      for (const milestone of left.work) offsets.set(milestone.id, delta);
      for (const milestone of right.work) offsets.set(milestone.id, -delta);
    }
  }
  const capacity = new Map(plan.capacities.map((day) => [day.date, day]));
  const occupied = new Map<string, number>();
  const changedDates = new Set<string>();
  const goals = new Map(plan.goals.map((goal) => [goal.id, goal]));
  const access = new Map(plan.milestones.map((m) => [m.id, m]));
  const rows = plan.milestones.map((m) => {
    const offset = offsets.get(m.id) ?? 0;
    let dueDate = m.dueDate;
    let startDate = m.startDate;
    let allocatedDays = m.allocatedDays;
    if (offset) {
      if (m.policy === 'fixed') conflicts.push(`${m.title} is fixed.`);
      dueDate = addDays(dueDate, offset);
      const future = Object.entries(m.allocatedDays).filter(
        ([day]) => day >= today,
      );
      if (
        future.reduce((total, [, amount]) => total + toHalfUnits(amount), 0) <
        toHalfUnits(m.remainingEstimateDays)
      )
        conflicts.push(
          `${m.title} needs a new allocation because part of its remaining work has no future slot.`,
        );
      allocatedDays = Object.fromEntries(
        Object.entries(m.allocatedDays).filter(([day]) => day < today),
      );
      for (const [day, amount] of future) {
        const destination = addDays(day, offset);
        const slot = capacity.get(destination);
        if (
          destination < today ||
          !slot ||
          slot.purpose === 'unavailable' ||
          (slot.purpose === 'protected_revision' && m.kind !== 'revision') ||
          (slot.purpose === 'contingency' && !allowContingency)
        ) {
          conflicts.push(`${m.title} cannot use ${destination}.`);
          continue;
        }
        allocatedDays[destination] = amount;
        changedDates.add(destination);
      }
      startDate =
        Object.keys(allocatedDays).sort()[0] ?? addDays(startDate, offset);
      if (dueDate < today || startDate > dueDate)
        conflicts.push(`${m.title} would move outside its valid date range.`);
      const goal = goals.get(m.goalId);
      if (goal?.isProtected && dueDate > goal.targetDate)
        conflicts.push(
          `${m.title} would pass the protected target of ${goal.targetDate}.`,
        );
    }
    if (open(m))
      for (const [day, amount] of Object.entries(allocatedDays))
        if (day >= today)
          occupied.set(day, (occupied.get(day) ?? 0) + toHalfUnits(amount));
    return {
      milestoneId: m.id,
      code: m.code,
      startDate,
      dueDate,
      allocatedDays,
      remainingEstimateDays: m.remainingEstimateDays,
      moved: Boolean(offset),
    };
  });
  for (const day of changedDates)
    if (
      (occupied.get(day) ?? 0) > toHalfUnits(capacity.get(day)!.capacityUnits)
    )
      conflicts.push(`There is not enough available study time on ${day}.`);
  const byId = new Map(rows.map((row) => [row.milestoneId, row]));
  for (const edge of plan.dependencies) {
    const previous = byId.get(edge.predecessorId)!;
    const next = byId.get(edge.successorId)!;
    const predecessor = access.get(edge.predecessorId)!;
    const successor = access.get(edge.successorId)!;
    if (
      predecessor.status === 'dropped' ||
      !open(successor) ||
      (!previous.moved && !next.moved)
    )
      continue;
    const finish =
      predecessor.completedOn ??
      Object.keys(previous.allocatedDays).sort().at(-1) ??
      previous.dueDate;
    if (next.startDate < addDays(finish, edge.handoffDays ?? 1))
      conflicts.push(
        `${successor.title} depends on ${predecessor.title} finishing first.`,
      );
  }
  const reserve = plan.capacities.filter(
    (slot) => slot.date >= today && slot.purpose === 'contingency',
  );
  const consumedContingencyDates = reserve
    .filter((slot) => (occupied.get(slot.date) ?? 0) > 0)
    .map((slot) => slot.date);
  const output: SchedulerOutput | null = conflicts.length
    ? null
    : {
        ok: true,
        conflicts: [],
        milestones: rows,
        consumedContingencyDates,
        bufferDaysConsumed: reserve
          .filter((slot) => changedDates.has(slot.date))
          .reduce((sum, slot) => sum + (occupied.get(slot.date) ?? 0) / 2, 0),
        remainingBufferDays: reserve.reduce(
          (sum, slot) =>
            sum +
            Math.max(
              0,
              slot.capacityUnits - (occupied.get(slot.date) ?? 0) / 2,
            ),
          0,
        ),
      };
  const finish =
    output && selected.length
      ? (selected
          .map((m) => byId.get(m.id)!.dueDate)
          .sort()
          .at(-1) ?? null)
      : null;
  return {
    output,
    oldFinish,
    target: 'deadline' in objective ? objective.deadline : null,
    finish,
    daysGained: oldFinish && finish ? diffDays(finish, oldFinish) : 0,
    conflicts: [...new Set(conflicts)],
  };
}
