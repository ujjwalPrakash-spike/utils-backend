import type { SchedulerDayCapacityInput } from './scheduler';

/** Legacy unavailable rows now behave as ordinary open study days. */
export function studyCapacity(day: {
  date: string;
  purpose: string;
  capacityUnits: string | number;
}): SchedulerDayCapacityInput {
  const units = Number(day.capacityUnits);
  if (day.purpose === 'unavailable' || (day.purpose === 'study' && units === 0))
    return { date: day.date, purpose: 'study', capacityUnits: units || 1 };
  return {
    date: day.date,
    purpose: day.purpose as SchedulerDayCapacityInput['purpose'],
    capacityUnits: units,
  };
}
