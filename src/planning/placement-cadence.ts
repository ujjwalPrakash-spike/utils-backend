import { randomUUID } from 'node:crypto';
import { addDays, diffDays, toHalfUnits } from './date-utils';
import type { SchedulerInput, SchedulerOutput } from './scheduler';

type Problem = { id: string; title: string; milestoneId: string | null };
type CapacityIncrease = {
  date: string;
  previousCapacityUnits: number;
  capacityUnits: number;
};
export type PlacementCadence = {
  sheetId: string;
  problems: Array<{ id: string; milestoneId: string }>;
  solved: string[];
  additions: Array<{
    id: string;
    goalId: string;
    problemId: string;
    title: string;
    date: string;
  }>;
  days: Array<{ date: string; questions: string[] }>;
  capacityIncreases?: CapacityIncrease[];
  wholeSheet?: { title: string; deadline: string; perDay: number };
};

const cadenceDateFormatter = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});

function formatCadenceDate(date: string) {
  return cadenceDateFormatter.format(new Date(`${date}T00:00:00Z`));
}

export function describePlacementCadence(cadence: PlacementCadence) {
  const increases = cadence.capacityIncreases ?? [];
  if (cadence.wholeSheet) {
    const { title, perDay } = cadence.wholeSheet;
    const count = cadence.days.reduce(
      (total, day) => total + day.questions.length,
      0,
    );
    const added = increases.reduce(
      (total, day) => total + day.capacityUnits - day.previousCapacityUnits,
      0,
    );
    const adjusted = cadence.days.filter(
      (day) => day.questions.length > perDay,
    );
    const adjustment =
      adjusted.length === 1
        ? ` One day needs ${adjusted[0].questions.length} questions, on ${formatCadenceDate(adjusted[0].date)}.`
        : adjusted.length > 1
          ? ` To hit the deadline, ${adjusted.length} days go above ${perDay}.`
          : '';
    return `The proposal schedules all ${count} remaining ${title} questions in order, at a base pace of ${perDay} per study day, finishing on ${formatCadenceDate(cadence.days.at(-1)!.date)}.${adjustment}${added ? ` It adds ${added} study-day units across ${increases.length} dates.` : ''} Review and approve to update the calendar.`;
  }
  const changes = increases.map((day) => {
    const added = day.capacityUnits - day.previousCapacityUnits;
    const time =
      added === 0.5
        ? 'half a study day'
        : `${added} study ${added === 1 ? 'day' : 'days'}`;
    return { date: formatCadenceDate(day.date), time };
  });
  const list = new Intl.ListFormat('en-IN');
  const sameTime =
    changes[0] && changes.every(({ time }) => time === changes[0].time);
  const addedTime = sameTime
    ? `${changes[0].time} on ${changes.length > 1 ? 'each of ' : ''}${list.format(changes.map(({ date }) => date))}`
    : list.format(changes.map(({ date, time }) => `${time} on ${date}`));
  const extraTime = addedTime
    ? ` To keep your other commitments in place, the plan adds ${addedTime}.`
    : '';
  return `I’ve put together your daily placement plan.${extraTime} Review the questions and approve the plan to add them to your calendar.`;
}

export function planPlacementCadence(
  plan: SchedulerInput,
  sheetId: string,
  problems: Problem[],
  solved: Set<string>,
  request: {
    today: string;
    from: string;
    to: string;
    perDay: number;
    keepCapacity?: boolean;
  },
) {
  const { today, from, to, perDay } = request;
  const days = Array.from({ length: diffDays(from, to) + 1 }, (_, index) =>
    addDays(from, index),
  );
  const available = problems.filter((problem) => !solved.has(problem.id));
  const selected = available.slice(0, days.length * perDay);
  const failure = (message: string) => ({
    conflicts: [message],
    output: null,
    cadence: null,
  });
  if (selected.length !== days.length * perDay)
    return failure(
      `You have ${selected.length} unsolved questions left on this sheet. This plan needs ${days.length * perDay}.`,
    );
  if (selected.some((problem) => !problem.milestoneId))
    return failure(
      'Some next questions are not linked to the calendar. They need calendar assignments before setting a cadence.',
    );

  const live = (row: SchedulerInput['milestones'][number]) =>
    !['completed', 'dropped'].includes(row.status) &&
    row.remainingEstimateDays > 0;
  const byMilestone = new Map<string, Problem[]>();
  for (const problem of problems)
    if (problem.milestoneId) {
      const batch = byMilestone.get(problem.milestoneId) ?? [];
      batch.push(problem);
      byMilestone.set(problem.milestoneId, batch);
    }
  const selectedIds = new Set(selected.map((row) => row.id));
  const touched = new Set(selected.flatMap((row) => row.milestoneId ?? []));
  for (const row of plan.milestones)
    if (
      live(row) &&
      byMilestone.get(row.id)?.some((problem) => !solved.has(problem.id)) &&
      Object.keys(row.allocatedDays).some((date) => date >= from && date <= to)
    )
      touched.add(row.id);
  const affected = plan.milestones.filter((row) => touched.has(row.id));
  if (affected.length !== touched.size)
    return failure('Some selected questions have no current schedule.');
  for (const row of affected) {
    if (
      !live(row) ||
      row.status !== 'pending' ||
      row.policy !== 'movable' ||
      !['dsa_batch', 'dsa_question'].includes(row.kind) ||
      plan.dependencies.some(
        (edge) => edge.predecessorId === row.id || edge.successorId === row.id,
      )
    )
      return failure(
        `${row.title} is fixed, started, completed, or linked to a schedule dependency. Its existing plan needs review first.`,
      );
  }

  const capacity = new Map(
    plan.capacities
      .filter(
        (day) =>
          day.date >= from &&
          (day.purpose === 'study' || day.purpose === 'contingency'),
      )
      .map((day) => [day.date, toHalfUnits(day.capacityUnits)]),
  );
  const booked = new Map<string, Set<string>>();
  for (const row of plan.milestones)
    if (!touched.has(row.id) && live(row))
      for (const [date, amount] of Object.entries(row.allocatedDays))
        if (capacity.has(date) && amount > 0) {
          capacity.set(date, capacity.get(date)! - toHalfUnits(amount));
          const titles = booked.get(date) ?? new Set<string>();
          titles.add(row.title);
          booked.set(date, titles);
        }

  const dayByDate = new Map(plan.capacities.map((day) => [day.date, day]));
  const capacityIncreases: CapacityIncrease[] = [];
  for (const date of days) {
    const day = dayByDate.get(date);
    const shortfall = perDay - (capacity.get(date) ?? 0);
    if (shortfall <= 0) continue;
    const capacityUnits = (day?.capacityUnits ?? 0) + shortfall / 2;
    if (
      day?.purpose !== 'study' ||
      request.keepCapacity ||
      capacityUnits > 99.5
    ) {
      const title = booked.get(date)?.values().next().value;
      const dateLabel = formatCadenceDate(date);
      return failure(
        title
          ? `There isn’t enough time on ${dateLabel} for placement practice alongside ${title}.`
          : `There isn’t enough study time on ${dateLabel} for the requested placement practice.`,
      );
    }
    capacityIncreases.push({
      date,
      previousCapacityUnits: day.capacityUnits,
      capacityUnits,
    });
    capacity.set(date, perDay);
  }
  const goalDates = new Map(
    plan.goals
      .filter((goal) => goal.isProtected)
      .map((goal) => [goal.id, goal.targetDate]),
  );
  const reserve = new Map<string, number>();
  const book = (date: string, units: number) => {
    capacity.set(date, capacity.get(date)! - units);
    reserve.set(date, (reserve.get(date) ?? 0) + units);
  };
  const selectedDates = new Map(
    selected.map((row, index) => [row.id, days[Math.floor(index / perDay)]]),
  );
  const moves = new Map<string, SchedulerOutput['milestones'][number]>();
  const additions: PlacementCadence['additions'] = [];
  const datesAfter = [...capacity.keys()].filter((date) => date > to).sort();
  for (const row of affected) {
    const group = byMilestone.get(row.id)!;
    const chosen = group.filter((problem) => selectedIds.has(problem.id));
    const rest = group.filter((problem) => !selectedIds.has(problem.id));
    const unfinished = rest.filter((problem) => !solved.has(problem.id));
    const historical = Object.fromEntries(
      Object.entries(row.allocatedDays).filter(([date]) => date < today),
    );
    const protectedDate = goalDates.get(row.goalId) ?? '9999-12-31';
    let reused: Problem | undefined;
    let allocation: Record<string, number> = {};
    let due = row.dueDate;
    let effort = 0;
    if (!rest.length) reused = chosen.shift();
    if (reused) {
      due = selectedDates.get(reused.id)!;
      if (due > protectedDate)
        return failure(
          `${reused.title} would fall after the placement target on ${formatCadenceDate(protectedDate)}.`,
        );
      book(due, 1);
      allocation = { [due]: 0.5 };
      effort = 0.5;
    }
    for (const problem of chosen) {
      const date = selectedDates.get(problem.id)!;
      if (date > protectedDate)
        return failure(
          `${problem.title} would fall after the placement target on ${formatCadenceDate(protectedDate)}.`,
        );
      book(date, 1);
      additions.push({
        id: randomUUID(),
        goalId: row.goalId,
        problemId: problem.id,
        title: problem.title,
        date,
      });
    }
    if (unfinished.length) {
      // Reserve the original batch's time for the questions left in it.
      effort = row.remainingEstimateDays;
      let needed = toHalfUnits(effort);
      for (const date of datesAfter) {
        if (date > protectedDate) break;
        const take = Math.min(needed, Math.max(0, capacity.get(date) ?? 0));
        if (!take) continue;
        book(date, take);
        allocation[date] = take / 2;
        due = date;
        needed -= take;
        if (!needed) break;
      }
      if (needed)
        return failure(
          `I couldn’t find enough time after ${formatCadenceDate(to)} for the other questions in ${row.title}.`,
        );
    }
    moves.set(row.id, {
      milestoneId: row.id,
      code: row.code,
      startDate: Object.keys({ ...historical, ...allocation }).sort()[0] ?? due,
      dueDate: due,
      remainingEstimateDays: effort,
      allocatedDays: { ...historical, ...allocation },
      moved: true,
    });
  }
  const buffers = plan.capacities.filter(
    (day) => day.date >= today && day.purpose === 'contingency',
  );
  const output: SchedulerOutput = {
    ok: true,
    conflicts: [],
    milestones: plan.milestones.map(
      (row) =>
        moves.get(row.id) ?? {
          milestoneId: row.id,
          code: row.code,
          startDate: row.startDate,
          dueDate: row.dueDate,
          remainingEstimateDays: row.remainingEstimateDays,
          allocatedDays: row.allocatedDays,
          moved: false,
        },
    ),
    consumedContingencyDates: buffers
      .filter((day) => reserve.has(day.date))
      .map((day) => day.date),
    bufferDaysConsumed: buffers.reduce(
      (sum, day) => sum + (reserve.get(day.date) ?? 0) / 2,
      0,
    ),
    remainingBufferDays: buffers.reduce(
      (sum, day) => sum + Math.max(0, capacity.get(day.date) ?? 0) / 2,
      0,
    ),
  };
  const cadence: PlacementCadence = {
    sheetId,
    additions,
    ...(capacityIncreases.length > 0 && { capacityIncreases }),
    problems: problems
      .filter((row) => row.milestoneId && touched.has(row.milestoneId))
      .map((row) => ({ id: row.id, milestoneId: row.milestoneId! })),
    solved: problems
      .filter(
        (row) =>
          row.milestoneId && touched.has(row.milestoneId) && solved.has(row.id),
      )
      .map((row) => row.id),
    days: days.map((date) => ({
      date,
      questions: selected
        .filter((row) => selectedDates.get(row.id) === date)
        .map((row) => row.title),
    })),
  };
  return { conflicts: [], output, cadence };
}
