import { and, eq, inArray, lte } from 'drizzle-orm';
import type { DrizzleDatabase } from '../database/database.service';
import { dsaAttempts, dsaProblems } from '../database/schema';

export const curriculum = [
  {
    code: 'NEETCODE-PATTERN-WISE',
    title: 'Pattern Wise',
    file: 'pattern-wise-sheet.md',
  },
  {
    code: 'NEETCODE-LAST-MINUTE',
    title: 'Last Minute 100',
    file: 'last-minute-100.md',
  },
  { code: 'NEETCODE-SBC', title: 'SBC', file: 'sbc.md' },
];

export function curriculumRank(code: string): number {
  const rank = curriculum.findIndex((stage) => stage.code === code);
  return rank < 0 ? curriculum.length : rank;
}

export function problemKey(url: string): string {
  const parsed = URL.parse(url);
  if (!parsed) return url;
  const host = parsed.hostname.replace(/^(?:www|practice)\./, '');
  const parts = parsed.pathname.toLowerCase().split('/').filter(Boolean);
  if (host === 'leetcode.com' || host === 'leetcode.cn')
    return `leetcode:${parts[1] ?? parsed.pathname}`;
  if (host === 'geeksforgeeks.org' && parts[0] === 'problems')
    return `gfg:${parts[1] ?? parsed.pathname}`;
  return `${host}/${parts.join('/')}`;
}

export function uniqueQuestions<T extends { sourceUrl: string }>(
  problems: T[],
): T[] {
  const seen = new Set<string>();
  return problems.filter((problem) => {
    const key = problemKey(problem.sourceUrl);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function canonicalSolveDates(db: DrizzleDatabase, asOf: string) {
  const attempts = await db
    .select({ url: dsaProblems.sourceUrl, date: dsaAttempts.actualDate })
    .from(dsaAttempts)
    .innerJoin(dsaProblems, eq(dsaProblems.id, dsaAttempts.problemId))
    .where(
      and(
        inArray(dsaAttempts.outcome, [
          'solved_with_help',
          'solved_independently',
        ]),
        lte(dsaAttempts.actualDate, asOf),
      ),
    );
  const dates = new Map<string, string>();
  for (const attempt of attempts) {
    const key = problemKey(attempt.url);
    const old = dates.get(key);
    if (!old || attempt.date < old) dates.set(key, attempt.date);
  }
  return dates;
}
