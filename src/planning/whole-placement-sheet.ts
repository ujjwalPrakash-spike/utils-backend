import { toHalfUnits } from './date-utils';
import type { PlacementCadence } from './placement-cadence';
import type { SchedulerInput, SchedulerOutput } from './scheduler';

export function planWholePlacementSheet(
  plan: SchedulerInput,
  sheet: { id: string; title: string },
  remaining: Array<{ id: string; title: string; milestoneId: string | null }>,
  request: {
    today: string;
    from: string;
    to: string;
    perDay?: number;
    keepCapacity?: boolean;
    strictPace?: boolean;
  },
): {
  conflicts: string[];
  output: SchedulerOutput | null;
  cadence: PlacementCadence | null;
  availableStudyDays?: number;
  requiredPerDay?: number;
  maxByDeadline?: number;
} {
  const { today, from, to, keepCapacity } = request;
  const fail = (message: string) => ({
    conflicts: [message],
    output: null,
    cadence: null,
  });
  if (!remaining.length) return fail(`${sheet.title} is already complete.`);
  const byId = new Map(plan.milestones.map((row) => [row.id, row]));
  const moved = new Set(
    remaining.flatMap((problem) =>
      problem.milestoneId ? [problem.milestoneId] : [],
    ),
  );
  if (
    moved.size !== remaining.length ||
    [...moved].some((id) => {
      const row = byId.get(id);
      return (
        !row ||
        row.status !== 'pending' ||
        row.kind !== 'dsa_question' ||
        row.policy !== 'movable'
      );
    }) ||
    plan.dependencies.some(
      (edge) => moved.has(edge.predecessorId) || moved.has(edge.successorId),
    )
  ) {
    return fail(
      'Some unfinished questions have missing or fixed calendar entries. Review those entries before moving the whole sheet.',
    );
  }

  const targets = new Map(
    plan.goals
      .filter((goal) => goal.isProtected)
      .map((goal) => [goal.id, goal.targetDate]),
  );
  const finishBy = [...moved]
    .map((id) => targets.get(byId.get(id)!.goalId) ?? to)
    .reduce((earliest, date) => (date < earliest ? date : earliest), to);
  const used = new Map<string, number>();
  for (const row of plan.milestones) {
    if (
      moved.has(row.id) ||
      ['completed', 'dropped'].includes(row.status) ||
      row.remainingEstimateDays <= 0
    )
      continue;
    for (const [date, units] of Object.entries(row.allocatedDays)) {
      if (date >= from && date <= finishBy)
        used.set(date, (used.get(date) ?? 0) + toHalfUnits(units));
    }
  }
  const slots = plan.capacities
    .filter(
      (day) =>
        day.purpose === 'study' && day.date >= from && day.date <= finishBy,
    )
    .toSorted((a, b) => a.date.localeCompare(b.date))
    .map((day) => {
      const usedHalf = used.get(day.date) ?? 0;
      return {
        ...day,
        usedHalf,
        free: Math.max(0, toHalfUnits(day.capacityUnits) - usedHalf),
      };
    });
  const availableStudyDays = slots.length;
  if (!availableStudyDays)
    return fail(`There are no study days available through ${finishBy}.`);
  const requiredPerDay = Math.ceil(remaining.length / availableStudyDays);
  const perDay =
    request.perDay ??
    (keepCapacity
      ? Math.max(1, ...slots.map((slot) => slot.free))
      : Math.max(1, Math.floor(remaining.length / availableStudyDays)));
  const capacity = (limit: number) =>
    slots.reduce(
      (total, day) =>
        total + (keepCapacity ? Math.min(limit, day.free) : limit),
      0,
    );
  const maxByDeadline = capacity(perDay);
  if (
    maxByDeadline < remaining.length &&
    (request.strictPace || keepCapacity)
  ) {
    const answer = `At up to ${perDay} questions per study day, ${sheet.title} can fit ${maxByDeadline} of ${remaining.length} remaining questions by ${finishBy}.`;
    const next = keepCapacity
      ? ' Meeting that deadline would require more study time.'
      : ` At least one day needs to allow ${requiredPerDay} questions.`;
    return {
      ...fail(answer + next),
      availableStudyDays,
      requiredPerDay,
      maxByDeadline,
    };
  }

  const overflow = Math.max(0, remaining.length - maxByDeadline);
  // Spread only the questions that do not fit at the requested pace.

  const updates = new Map<string, { date: string; title: string }>();
  const days: PlacementCadence['days'] = [];
  const capacityIncreases: NonNullable<PlacementCadence['capacityIncreases']> =
    [];
  let cursor = 0;
  for (const [index, slot] of slots.entries()) {
    if (cursor === remaining.length) break;
    const extra =
      Math.floor(((index + 1) * overflow) / availableStudyDays) -
      Math.floor((index * overflow) / availableStudyDays);
    const count = Math.min(
      keepCapacity ? Math.min(perDay, slot.free) : perDay + extra,
      remaining.length - cursor,
    );
    if (!count) continue;
    const questions = remaining.slice(cursor, cursor + count);
    days.push({
      date: slot.date,
      questions: questions.map((problem) => problem.title),
    });
    for (const problem of questions)
      updates.set(problem.milestoneId!, {
        date: slot.date,
        title: problem.title,
      });
    if (count > slot.free) {
      const capacityUnits = (slot.usedHalf + count) / 2;
      if (capacityUnits > 99.5)
        return fail(`The proposed workload is too large on ${slot.date}.`);
      capacityIncreases.push({
        date: slot.date,
        previousCapacityUnits: slot.capacityUnits,
        capacityUnits,
      });
    }
    cursor += count;
  }
  const output: SchedulerOutput = {
    ok: true,
    conflicts: [],
    bufferDaysConsumed: 0,
    remainingBufferDays: plan.capacities
      .filter((day) => day.date >= today && day.purpose === 'contingency')
      .reduce((total, day) => total + day.capacityUnits, 0),
    consumedContingencyDates: [],
    milestones: plan.milestones.map((row) => {
      const update = updates.get(row.id);
      const historical = Object.fromEntries(
        Object.entries(row.allocatedDays).filter(([date]) => date < today),
      );
      return {
        milestoneId: row.id,
        code: row.code,
        startDate: update
          ? (Object.keys(historical).sort()[0] ?? update.date)
          : row.startDate,
        dueDate: update?.date ?? row.dueDate,
        remainingEstimateDays: update ? 0.5 : row.remainingEstimateDays,
        allocatedDays: update
          ? { ...historical, [update.date]: 0.5 }
          : row.allocatedDays,
        moved: !!update,
      };
    }),
  };
  return {
    conflicts: [],
    output,
    availableStudyDays,
    requiredPerDay,
    maxByDeadline,
    cadence: {
      sheetId: sheet.id,
      problems: remaining.map((problem) => ({
        id: problem.id,
        milestoneId: problem.milestoneId!,
      })),
      solved: [],
      additions: [],
      days,
      capacityIncreases,
      wholeSheet: { title: sheet.title, deadline: to, perDay },
    },
  };
}
