export type LocalDate = string;

const LOCAL_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseLocalDate(dateStr: string): {
  year: number;
  month: number;
  day: number;
} {
  const match = LOCAL_DATE_REGEX.exec(dateStr);
  if (!match) {
    throw new Error(`Invalid local date "${dateStr}". Expected YYYY-MM-DD.`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));

  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    throw new Error(`Non-existent calendar date "${dateStr}".`);
  }

  return { year, month, day };
}

export function formatUtcDate(utc: Date): LocalDate {
  const y = utc.getUTCFullYear();
  const m = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(dateStr: LocalDate, days: number): LocalDate {
  const { year, month, day } = parseLocalDate(dateStr);
  const utc = new Date(Date.UTC(year, month - 1, day + days));
  return formatUtcDate(utc);
}

export function diffDays(from: LocalDate, to: LocalDate): number {
  const a = parseLocalDate(from);
  const b = parseLocalDate(to);
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((msB - msA) / 86_400_000);
}

export function compareDates(a: LocalDate, b: LocalDate): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function maxDate(a: LocalDate, b: LocalDate): LocalDate {
  return a >= b ? a : b;
}

export function todayInKolkata(): LocalDate {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/**
 * Converts study days (whole or half, e.g. 0.5, 1, 1.5) to exact integer half-units.
 */
export function toHalfUnits(days: number): number {
  if (!Number.isFinite(days) || days < 0) {
    throw new Error(`Study days must be non-negative; got ${days}.`);
  }
  const doubled = days * 2;
  const rounded = Math.round(doubled);
  if (Math.abs(doubled - rounded) > 1e-6) {
    throw new Error(
      `Study days must be whole or half increments (0.5); got ${days}.`,
    );
  }
  return rounded;
}

export function fromHalfUnits(halfUnits: number): number {
  return halfUnits / 2;
}
