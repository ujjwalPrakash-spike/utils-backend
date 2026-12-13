import { randomUUID } from 'node:crypto';
import { addDays, diffDays, toHalfUnits } from './date-utils';
import type { SchedulerInput, SchedulerOutput } from './scheduler';

type Problem = { id: string; title: string; milestoneId: string | null };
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
};

export function planPlacementCadence(
  plan: SchedulerInput,
  sheetId: string,
  problems: Problem[],
  solved: Set<string>,
  request: { today: string; from: string; to: string; perDay: number },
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
      `Only ${selected.length} unsolved questions remain. This cadence requires ${days.length * perDay}.`,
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
  for (const row of plan.milestones)
    if (!touched.has(row.id) && live(row))
      for (const [date, amount] of Object.entries(row.allocatedDays))
        if (capacity.has(date))
          capacity.set(
            date,
            Math.max(0, capacity.get(date)! - toHalfUnits(amount)),
          );
  const goalDates = new Map(
    plan.goals
      .filter((goal) => goal.isProtected)
      .map((goal) => [goal.id, goal.targetDate]),
  );
  const reserve = new Map<string, number>();
  const book = (date: string, units: number) => {
    if ((capacity.get(date) ?? 0) < units) return false;
    capacity.set(date, capacity.get(date)! - units);
    reserve.set(date, (reserve.get(date) ?? 0) + units);
    return true;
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
      if (due > protectedDate || !book(due, 1))
        return failure(
          `There is no half-day slot for ${reused.title} on ${due} without moving other commitments.`,
        );
      allocation = { [due]: 0.5 };
      effort = 0.5;
    }
    for (const problem of chosen) {
      const date = selectedDates.get(problem.id)!;
      if (date > protectedDate || !book(date, 1))
        return failure(
          `There is no half-day slot for ${problem.title} on ${date} without moving other commitments.`,
        );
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
        const take = Math.min(needed, capacity.get(date) ?? 0);
        if (!take) continue;
        book(date, take);
        allocation[date] = take / 2;
        due = date;
        needed -= take;
        if (!needed) break;
      }
      if (needed)
        return failure(
          `There is not enough study time after ${to} for the remaining questions in ${row.title}.`,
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
      (sum, day) => sum + (capacity.get(day.date) ?? 0) / 2,
      0,
    ),
  };
  const cadence: PlacementCadence = {
    sheetId,
    additions,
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
