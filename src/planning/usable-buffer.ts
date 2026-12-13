import type { DayCapacityRecord } from '../database/schema';

export function usableBufferDays(
  capacities: DayCapacityRecord[],
  asOfDate: string,
  newlyUsed: ReadonlySet<string> = new Set(),
): number {
  return capacities.reduce(
    (total, day) =>
      day.date >= asOfDate &&
      day.purpose === 'contingency' &&
      !day.consumedAsContingency &&
      !newlyUsed.has(day.date)
        ? total + Number(day.capacityUnits)
        : total,
    0,
  );
}
