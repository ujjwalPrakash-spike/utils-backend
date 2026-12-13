import { addDays, diffDays, toHalfUnits } from './date-utils';
import type { SchedulerInput } from './scheduler';

const splitBase = (code: string) => code.replace(/-part\d+$/i, '');
const unfinished = (row: SchedulerInput['milestones'][number]) =>
  row.status !== 'completed' &&
  row.status !== 'dropped' &&
  row.remainingEstimateDays > 0;

/** Include legacy allocation splits only when an explicit dependency links the same resource. */
export function chapterScheduleMembers(
  plan: SchedulerInput,
  linkedIds: string[],
) {
  const ids = new Set(linkedIds);
  const rows = new Map(plan.milestones.map((row) => [row.id, row]));
  const adjacent = new Map<string, string[]>();
  for (const edge of plan.dependencies) {
    adjacent.set(edge.predecessorId, [
      ...(adjacent.get(edge.predecessorId) ?? []),
      edge.successorId,
    ]);
    adjacent.set(edge.successorId, [
      ...(adjacent.get(edge.successorId) ?? []),
      edge.predecessorId,
    ]);
  }
  for (const id of ids) {
    const row = rows.get(id);
    if (!row) continue;
    for (const otherId of adjacent.get(id) ?? []) {
      const other = rows.get(otherId);
      if (
        other &&
        other.title === row.title &&
        other.goalId === row.goalId &&
        other.kind === row.kind &&
        splitBase(other.code) === splitBase(row.code) &&
        (splitBase(row.code) !== row.code ||
          splitBase(other.code) !== other.code)
      )
        ids.add(otherId);
    }
  }
  return [...ids];
}

export function chapterDeadlineBlockers(
  plan: SchedulerInput,
  ids: string[],
  today: string,
  deadline: string,
) {
  if (deadline < today) return [];
  const chapter = new Set(ids);
  const remaining = plan.milestones.filter(unfinished);
  const work = remaining.filter((row) => chapter.has(row.id));
  if (!work.length) return [];
  const required =
    work.reduce((sum, row) => sum + toHalfUnits(row.remainingEstimateDays), 0) /
    2;
  const byDate = new Map<string, number>();
  for (const row of remaining) {
    if (chapter.has(row.id)) continue;
    for (const [day, amount] of Object.entries(row.allocatedDays))
      if (day >= today && day <= deadline)
        byDate.set(day, (byDate.get(day) ?? 0) + toHalfUnits(amount));
  }
  const eligible = plan.capacities.filter(
    (slot) =>
      slot.date >= today &&
      slot.date <= deadline &&
      slot.purpose !== 'unavailable' &&
      slot.capacityUnits > 0 &&
      (slot.purpose !== 'protected_revision' ||
        work.some((row) => row.kind === 'revision')),
  );
  const available =
    eligible.reduce(
      (sum, slot) =>
        sum +
        Math.max(
          0,
          toHalfUnits(slot.capacityUnits) - (byDate.get(slot.date) ?? 0),
        ),
      0,
    ) / 2;
  const days = diffDays(today, deadline) + 1;
  const blocked: string[] = [];
  if (!eligible.length) {
    blocked.push(
      `There is zero study capacity for this chapter across all ${days} calendar ${days === 1 ? 'day' : 'days'} from ${today} through ${deadline}. Its unfinished scheduled work needs ${required} study ${required === 1 ? 'day' : 'days'}. To use that deadline, specify which dates you can reopen and how much time you have on each.`,
    );
  } else if (available < required) {
    blocked.push(
      `The chapter needs ${required} study days. Only ${available} remain through ${deadline} while other commitments keep their allocations.`,
    );
  }
  const rows = new Map(plan.milestones.map((row) => [row.id, row]));
  for (const edge of plan.dependencies) {
    if (!chapter.has(edge.successorId) || chapter.has(edge.predecessorId))
      continue;
    const pred = rows.get(edge.predecessorId);
    const next = rows.get(edge.successorId);
    if (!pred || !next || !unfinished(next) || pred.status === 'dropped')
      continue;
    const finish =
      pred.completedOn ??
      Object.keys(pred.allocatedDays).sort().at(-1) ??
      pred.dueDate;
    if (addDays(finish, edge.handoffDays ?? 1) > deadline)
      blocked.push(
        `${next.title} depends on ${pred.title}, which finishes on ${finish} in the current plan.`,
      );
  }
  return [...new Set(blocked)];
}
