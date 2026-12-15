import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as crypto from 'node:crypto';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import {
  dsaAttempts,
  dsaProblems,
  dsaSessions,
  dsaSheets,
  type DsaAttemptRecord,
  type DsaProblemRecord,
  goals,
  milestoneSchedule,
  milestones,
} from '../database/schema';
import {
  addDays,
  compareDates,
  diffDays,
  maxDate,
  todayInKolkata,
} from '../planning/date-utils';
import { PlanningRepository } from '../planning/planning.repository';
import {
  canonicalSolveDates,
  curriculum,
  curriculumRank,
  problemKey,
  uniqueQuestions,
} from './placement-curriculum';
import type {
  CorrectDsaAttemptInput,
  CreateSheetInput,
  ImportDsaAttemptsInput,
  LogDsaSessionInput,
} from './placement.schemas';

const PACE_WINDOW_DAYS = 28; // 4-week rolling pace window including quiet weeks
const NEETCODE_SECTIONS = [
  'arrays hashing',
  'two pointers',
  'sliding window',
  'stack',
  'binary search',
  'linked list',
  'trees',
  'tries',
  'heap priority queue',
  'backtracking',
  'graphs',
  'advanced graphs',
  '1 d dynamic programming',
  '2 d dynamic programming',
  'greedy',
  'intervals',
  'math geometry',
  'bit manipulation',
];

function sheetOrder(
  problems: DsaProblemRecord[],
  baseDates: ReadonlyMap<string, string>,
  source: string,
) {
  if (
    new Set(problems.map((problem) => problem.position)).size ===
    problems.length
  )
    return (a: DsaProblemRecord, b: DsaProblemRecord) =>
      a.position - b.position;
  const sectionStart = new Map<string, string>();
  for (const problem of problems) {
    const date = problem.milestoneId && baseDates.get(problem.milestoneId);
    if (
      date &&
      (!sectionStart.has(problem.section) ||
        date < sectionStart.get(problem.section)!)
    )
      sectionStart.set(problem.section, date);
  }
  const rank = (section: string) =>
    /neet\s*code/i.test(source)
      ? NEETCODE_SECTIONS.indexOf(
          section
            .toLowerCase()
            .replace(/[^a-z\d]+/g, ' ')
            .trim(),
        )
      : -1;
  return (a: DsaProblemRecord, b: DsaProblemRecord) => {
    if (a.section === b.section) return a.position - b.position;
    const left = sectionStart.get(a.section);
    const right = sectionStart.get(b.section);
    if (left && right && left !== right) return left.localeCompare(right);
    const leftRank = rank(a.section);
    const rightRank = rank(b.section);
    return leftRank >= 0 && rightRank >= 0 ? leftRank - rightRank : 0;
  };
}

@Injectable()
export class PlacementService {
  constructor(
    private readonly database: DatabaseService,
    private readonly planningRepo: PlanningRepository,
  ) {}

  async createSheet(input: CreateSheetInput) {
    if (compareDates(input.startDate, input.targetDate) > 0) {
      throw new BadRequestException('startDate must be <= targetDate.');
    }

    return this.database.db.transaction(async (tx) => {
      const [sheet] = await tx
        .insert(dsaSheets)
        .values({
          code: input.code,
          title: input.title,
          sourceLabel: input.sourceLabel,
          isFixture: input.isFixture,
          startDate: input.startDate,
          targetDate: input.targetDate,
          timedSetTargetPct: input.timedSetTargetPct,
        })
        .returning();

      const milestoneCodes = [
        ...new Set(
          input.problems
            .map((p) => p.milestoneCode)
            .filter((c): c is string => Boolean(c)),
        ),
      ];
      const milestoneByCode = new Map<string, string>();
      if (milestoneCodes.length > 0) {
        const rows = await tx
          .select()
          .from(milestones)
          .where(inArray(milestones.code, milestoneCodes));
        for (const row of rows) {
          milestoneByCode.set(row.code, row.id);
        }
      }

      const insertedProblems = await tx
        .insert(dsaProblems)
        .values(
          input.problems.map((p) => ({
            sheetId: sheet.id,
            problemCode: p.problemCode,
            section: p.section,
            position: p.position,
            title: p.title,
            sourceUrl: p.sourceUrl,
            milestoneId: p.milestoneCode
              ? (milestoneByCode.get(p.milestoneCode) ?? null)
              : null,
            flaggedForRevisit: p.flaggedForRevisit,
          })),
        )
        .returning();

      return {
        sheet,
        problemCount: insertedProblems.length,
        problems: insertedProblems,
      };
    });
  }

  async listSheets(asOf = todayInKolkata()) {
    const sheets = await this.database.db
      .select()
      .from(dsaSheets)
      .orderBy(desc(dsaSheets.createdAt), asc(dsaSheets.code));
    const ordered = sheets.toSorted(
      (a, b) => curriculumRank(a.code) - curriculumRank(b.code),
    );
    const stages = ordered.filter(
      (sheet) => curriculumRank(sheet.code) < curriculum.length,
    );
    if (!stages.length)
      return {
        sheets: ordered,
        activeSheetId: null,
        orderedSheetIds: [] as string[],
      };
    const [problems, solved] = await Promise.all([
      this.database.db
        .select()
        .from(dsaProblems)
        .where(
          inArray(
            dsaProblems.sheetId,
            stages.map((sheet) => sheet.id),
          ),
        ),
      canonicalSolveDates(this.database.db, asOf),
    ]);
    const active = stages.find((sheet) =>
      problems.some(
        (problem) =>
          problem.sheetId === sheet.id &&
          !solved.has(problemKey(problem.sourceUrl)),
      ),
    );
    return {
      sheets: ordered,
      activeSheetId: active?.id ?? stages.at(-1)!.id,
      orderedSheetIds: stages.map((sheet) => sheet.id),
      curriculumComplete: !active,
    };
  }

  async getSheet(sheetId: string) {
    const [sheet] = await this.database.db
      .select()
      .from(dsaSheets)
      .where(eq(dsaSheets.id, sheetId))
      .limit(1);
    if (!sheet) {
      throw new NotFoundException(`DSA sheet "${sheetId}" not found.`);
    }

    const { problems, order } = await this.sheetProblems(
      this.database.db,
      sheet,
    );
    problems.sort(order);

    const problemIds = problems.map((p) => p.id);
    const attempts =
      problemIds.length > 0
        ? await this.database.db
            .select()
            .from(dsaAttempts)
            .where(inArray(dsaAttempts.problemId, problemIds))
            .orderBy(desc(dsaAttempts.actualDate), desc(dsaAttempts.recordedAt))
            .limit(50)
        : [];

    const solves =
      curriculumRank(sheet.code) < curriculum.length
        ? await canonicalSolveDates(this.database.db, todayInKolkata())
        : null;
    return {
      sheet,
      problems,
      attempts,
      ...(solves && {
        solvedProblemIds: problems
          .filter((problem) => solves.has(problemKey(problem.sourceUrl)))
          .map((problem) => problem.id),
      }),
    };
  }

  async logSession(input: LogDsaSessionInput) {
    const inputHash = this.hashObject(input);

    return this.database.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(dsaSessions)
        .where(eq(dsaSessions.clientRequestId, input.clientRequestId))
        .limit(1);
      if (existing) {
        if (existing.inputHash !== inputHash) {
          throw new ConflictException(
            'clientRequestId was already used with different DSA session input.',
          );
        }
        const attempts = await tx
          .select()
          .from(dsaAttempts)
          .where(eq(dsaAttempts.sessionId, existing.id));
        const summary = await this.computeSummaryInTx(
          tx,
          existing.sheetId,
          maxDate(todayInKolkata(), existing.actualDate),
        );
        return {
          idempotent: true,
          session: existing,
          attempts,
          summary,
        };
      }

      const [sheet] = await tx
        .select()
        .from(dsaSheets)
        .where(eq(dsaSheets.id, input.sheetId))
        .for('update');
      if (!sheet) {
        throw new NotFoundException(`DSA sheet "${input.sheetId}" not found.`);
      }

      const codes = [...new Set(input.attempts.map((a) => a.problemCode))];
      const problemRows = await tx
        .select()
        .from(dsaProblems)
        .where(
          and(
            eq(dsaProblems.sheetId, sheet.id),
            inArray(dsaProblems.problemCode, codes),
          ),
        )
        .for('update');
      const problemByCode = new Map(problemRows.map((p) => [p.problemCode, p]));

      const [session] = await tx
        .insert(dsaSessions)
        .values({
          sheetId: sheet.id,
          actualDate: input.actualDate,
          isTimedSet: input.isTimedSet,
          timedScorePct: input.timedScorePct ?? null,
          note: input.note ?? null,
          clientRequestId: input.clientRequestId,
          inputHash,
        })
        .returning();

      const insertedAttempts: DsaAttemptRecord[] = [];
      for (const att of input.attempts) {
        const problem = problemByCode.get(att.problemCode);
        if (!problem) {
          throw new BadRequestException(
            `Problem "${att.problemCode}" does not belong to sheet "${sheet.id}".`,
          );
        }

        const [createdAttempt] = await tx
          .insert(dsaAttempts)
          .values({
            sessionId: session.id,
            problemId: problem.id,
            actualDate: input.actualDate,
            outcome: att.outcome,
            isRevisit: att.isRevisit,
          })
          .returning();
        insertedAttempts.push(createdAttempt);

        if (att.flagForRevisit !== undefined) {
          await tx
            .update(dsaProblems)
            .set({ flaggedForRevisit: att.flagForRevisit })
            .where(eq(dsaProblems.id, problem.id));
        }
      }

      await this.planningRepo.appendChangeEvent(tx, {
        entityType: 'dsa_session',
        entityId: session.id,
        action: 'dsa_session_logged',
        afterPayload: {
          sheetId: sheet.id,
          actualDate: input.actualDate,
          attemptCount: insertedAttempts.length,
        },
        reason: input.note ?? null,
      });

      const summary = await this.computeSummaryInTx(
        tx,
        sheet.id,
        maxDate(todayInKolkata(), input.actualDate),
      );
      return {
        idempotent: false,
        session,
        attempts: insertedAttempts,
        summary,
      };
    });
  }

  async correctAttempt(attemptId: string, input: CorrectDsaAttemptInput) {
    return this.database.db.transaction(async (tx) => {
      const [attempt] = await tx
        .select()
        .from(dsaAttempts)
        .where(eq(dsaAttempts.id, attemptId))
        .for('update');
      if (!attempt) {
        throw new NotFoundException(`DSA attempt "${attemptId}" not found.`);
      }

      const [problem] = await tx
        .select()
        .from(dsaProblems)
        .where(eq(dsaProblems.id, attempt.problemId))
        .limit(1);

      const [updated] = await tx
        .update(dsaAttempts)
        .set({
          outcome: input.outcome,
          actualDate: input.actualDate ?? attempt.actualDate,
          isRevisit: input.isRevisit ?? attempt.isRevisit,
        })
        .where(eq(dsaAttempts.id, attempt.id))
        .returning();

      await this.planningRepo.appendChangeEvent(tx, {
        entityType: 'dsa_attempt',
        entityId: attempt.id,
        action: 'dsa_attempt_corrected',
        beforePayload: {
          outcome: attempt.outcome,
          actualDate: attempt.actualDate,
          isRevisit: attempt.isRevisit,
        },
        afterPayload: {
          outcome: updated.outcome,
          actualDate: updated.actualDate,
          isRevisit: updated.isRevisit,
        },
        reason: input.note ?? null,
      });

      const summary = await this.computeSummaryInTx(
        tx,
        problem.sheetId,
        maxDate(todayInKolkata(), updated.actualDate),
      );
      return { attempt: updated, summary };
    });
  }

  async importAttempts(input: ImportDsaAttemptsInput) {
    return this.database.db.transaction(async (tx) => {
      const [sheet] = await tx
        .select()
        .from(dsaSheets)
        .where(eq(dsaSheets.id, input.sheetId))
        .limit(1);
      if (!sheet) {
        throw new NotFoundException(`DSA sheet "${input.sheetId}" not found.`);
      }

      const problems = await tx
        .select()
        .from(dsaProblems)
        .where(eq(dsaProblems.sheetId, sheet.id));
      const problemByCode = new Map(problems.map((p) => [p.problemCode, p]));

      let importedCount = 0;
      let deduplicatedCount = 0;
      let matchedCount = 0;

      for (const item of input.items) {
        const problem = problemByCode.get(item.problemCode);
        if (!problem) {
          throw new BadRequestException(
            `Unknown problemCode "${item.problemCode}" for sheet "${sheet.id}".`,
          );
        }

        const [alreadyImported] = await tx
          .select()
          .from(dsaAttempts)
          .where(
            and(
              eq(dsaAttempts.importSource, item.importSource),
              eq(dsaAttempts.externalRef, item.externalRef),
            ),
          )
          .limit(1);

        if (alreadyImported) {
          deduplicatedCount++;
          continue;
        }

        if (item.matchExistingAttemptId) {
          const [matched] = await tx
            .select()
            .from(dsaAttempts)
            .where(eq(dsaAttempts.id, item.matchExistingAttemptId))
            .for('update');
          if (!matched || matched.problemId !== problem.id) {
            throw new BadRequestException(
              `matchExistingAttemptId "${item.matchExistingAttemptId}" does not match problem "${item.problemCode}".`,
            );
          }
          await tx
            .update(dsaAttempts)
            .set({
              importSource: item.importSource,
              externalRef: item.externalRef,
            })
            .where(eq(dsaAttempts.id, matched.id));
          matchedCount++;
          continue;
        }

        await tx.insert(dsaAttempts).values({
          sessionId: null,
          problemId: problem.id,
          actualDate: item.actualDate,
          outcome: item.outcome,
          isRevisit: false,
          importSource: item.importSource,
          externalRef: item.externalRef,
        });
        importedCount++;
      }

      const latestImportDate = input.items.reduce(
        (acc, item) => maxDate(acc, item.actualDate),
        todayInKolkata(),
      );
      const summary = await this.computeSummaryInTx(
        tx,
        sheet.id,
        latestImportDate,
      );
      return {
        importedCount,
        deduplicatedCount,
        matchedCount,
        summary,
      };
    });
  }

  private async sheetProblems(
    tx: typeof this.database.db,
    sheet: typeof dsaSheets.$inferSelect,
  ) {
    const problems = await tx
      .select()
      .from(dsaProblems)
      .where(eq(dsaProblems.sheetId, sheet.id));
    const linkedIds = [
      ...new Set(problems.flatMap((problem) => problem.milestoneId ?? [])),
    ];
    const base = linkedIds.length
      ? await this.planningRepo.findBasePlanVersion(tx)
      : null;
    const baseSchedules = base
      ? await tx
          .select({
            id: milestoneSchedule.milestoneId,
            date: milestoneSchedule.startDate,
          })
          .from(milestoneSchedule)
          .where(
            and(
              eq(milestoneSchedule.planVersionId, base.id),
              inArray(milestoneSchedule.milestoneId, linkedIds),
            ),
          )
      : [];
    return {
      problems,
      order: sheetOrder(
        problems,
        new Map(baseSchedules.map((row) => [row.id, row.date])),
        `${sheet.code} ${sheet.title} ${sheet.sourceLabel}`,
      ),
    };
  }

  async getSummary(sheetId: string, asOfDate?: string) {
    return this.computeSummaryInTx(
      this.database.db,
      sheetId,
      asOfDate ?? todayInKolkata(),
    );
  }

  private async computeSummaryInTx(
    tx: typeof this.database.db,
    sheetId: string,
    asOfDate: string = todayInKolkata(),
  ) {
    const [sheet] = await tx
      .select()
      .from(dsaSheets)
      .where(eq(dsaSheets.id, sheetId))
      .limit(1);
    if (!sheet) {
      throw new NotFoundException(`DSA sheet "${sheetId}" not found.`);
    }

    const { problems, order } = await this.sheetProblems(tx, sheet);

    const problemIds = problems.map((p) => p.id);
    const allAttempts =
      problemIds.length > 0
        ? await tx
            .select()
            .from(dsaAttempts)
            .where(inArray(dsaAttempts.problemId, problemIds))
        : [];
    const attempts = allAttempts.filter(
      (a) => compareDates(a.actualDate, asOfDate) <= 0,
    );

    const allSessions = await tx
      .select()
      .from(dsaSessions)
      .where(eq(dsaSessions.sheetId, sheet.id));
    const sessions = allSessions.filter(
      (s) => compareDates(s.actualDate, asOfDate) <= 0,
    );

    // Measure 1: unique problems solved (with help or independently)
    const firstSolveDateByProblem = new Map<string, string>();
    for (const att of attempts) {
      if (
        att.outcome === 'solved_with_help' ||
        att.outcome === 'solved_independently'
      ) {
        const prev = firstSolveDateByProblem.get(att.problemId);
        if (!prev || compareDates(att.actualDate, prev) < 0) {
          firstSolveDateByProblem.set(att.problemId, att.actualDate);
        }
      }
    }
    const ordered = curriculumRank(sheet.code) < curriculum.length;
    const measured = ordered
      ? uniqueQuestions(problems.toSorted(order))
      : problems;
    if (ordered) {
      const allSolves = await canonicalSolveDates(tx, asOfDate);
      firstSolveDateByProblem.clear();
      for (const problem of measured) {
        const date = allSolves.get(problemKey(problem.sourceUrl));
        if (date) firstSolveDateByProblem.set(problem.id, date);
      }
    }
    const uniqueSolvedCount = firstSolveDateByProblem.size;

    // Measure 2: flagged problems independently re-solved
    const flaggedProblemIds = new Set(
      problems.filter((p) => p.flaggedForRevisit).map((p) => p.id),
    );
    const qualifyingRevisitIds = new Set<string>();
    for (const att of attempts) {
      if (
        flaggedProblemIds.has(att.problemId) &&
        att.isRevisit &&
        att.outcome === 'solved_independently'
      ) {
        qualifyingRevisitIds.add(att.problemId);
      }
    }

    // Measure 3: timed sets meeting configured target
    const qualifyingTimedSets = sessions.filter(
      (s) =>
        s.isTimedSet &&
        s.timedScorePct !== null &&
        s.timedScorePct >= sheet.timedSetTargetPct,
    ).length;

    const totalProblems = measured.length;
    const remainingProblems = totalProblems - uniqueSolvedCount;
    const unsolved = measured.filter(
      (problem) => !firstSolveDateByProblem.has(problem.id),
    );
    // An unconfigured tie between sections has no authoritative next problem.
    const nextProblem =
      unsolved.find((problem) =>
        unsolved.every(
          (other) => other === problem || order(problem, other) < 0,
        ),
      ) ?? null;

    // Forecast: pace window includes quiet weeks
    const windowStart = maxDate(
      sheet.startDate,
      addDays(asOfDate, -(PACE_WINDOW_DAYS - 1)),
    );
    const elapsedDays = Math.max(1, diffDays(sheet.startDate, asOfDate) + 1);
    const windowDays = Math.max(1, diffDays(windowStart, asOfDate) + 1);
    const weeksInWindow = windowDays / 7;

    let windowUniqueSolves = 0;
    for (const solveDate of firstSolveDateByProblem.values()) {
      if (
        compareDates(solveDate, windowStart) >= 0 &&
        compareDates(solveDate, asOfDate) <= 0
      ) {
        windowUniqueSolves++;
      }
    }

    const weeksRemainingToTarget = Math.max(
      1 / 7,
      diffDays(asOfDate, sheet.targetDate) / 7,
    );
    const requiredPacePerWeek = Number(
      (remainingProblems / weeksRemainingToTarget).toFixed(2),
    );

    const hasSufficientHistory = uniqueSolvedCount > 0 && elapsedDays >= 7;
    const recentPacePerWeek = hasSufficientHistory
      ? Number((windowUniqueSolves / weeksInWindow).toFixed(2))
      : null;

    let estimatedWeeksToFinish: number | null = null;
    let estimatedFinishDate: string | null = null;
    if (hasSufficientHistory && recentPacePerWeek && recentPacePerWeek > 0) {
      estimatedWeeksToFinish = Number(
        (remainingProblems / recentPacePerWeek).toFixed(2),
      );
      estimatedFinishDate = addDays(
        asOfDate,
        Math.ceil(estimatedWeeksToFinish * 7),
      );
    }

    // Next companion milestone (e.g. DBMS) under placement workspace
    const placementGoals = await tx
      .select()
      .from(goals)
      .where(eq(goals.workspace, 'placement'));
    const placementGoalIds = new Set(placementGoals.map((g) => g.id));
    const sheetMilestoneIds = new Set(
      problems
        .map((p) => p.milestoneId)
        .filter((id): id is string => Boolean(id)),
    );
    const allMilestones = await tx
      .select()
      .from(milestones)
      .orderBy(asc(milestones.code));
    const companionMilestone =
      allMilestones.find(
        (m) =>
          placementGoalIds.has(m.goalId) &&
          !sheetMilestoneIds.has(m.id) &&
          (!ordered || !['dsa_batch', 'dsa_question'].includes(m.kind)) &&
          m.status !== 'completed' &&
          m.status !== 'dropped',
      ) ?? null;

    const remainingMilestones = [
      ...new Set(
        unsolved.flatMap((problem) =>
          problem.milestoneId ? [problem.milestoneId] : [],
        ),
      ),
    ];
    const head = remainingMilestones.length
      ? await this.planningRepo.findCurrentPlanVersion(tx)
      : null;
    const scheduled = head
      ? await tx
          .select({
            id: milestoneSchedule.milestoneId,
            due: milestoneSchedule.dueDate,
            allocated: milestoneSchedule.allocatedDays,
          })
          .from(milestoneSchedule)
          .where(
            and(
              eq(milestoneSchedule.planVersionId, head.id),
              inArray(milestoneSchedule.milestoneId, remainingMilestones),
            ),
          )
      : [];
    const scheduledIds = new Set(
      scheduled
        .filter((row) =>
          Object.entries(row.allocated).some(
            ([date, units]) => date >= asOfDate && units > 0,
          ),
        )
        .map((row) => row.id),
    );
    const scheduledFinishDate =
      remainingProblems > 0 &&
      unsolved.every(
        (problem) =>
          problem.milestoneId && scheduledIds.has(problem.milestoneId),
      )
        ? (scheduled
            .map((row) => row.due)
            .sort()
            .at(-1) ?? null)
        : null;

    let forecastStatus:
      'projected' | 'no_recent_solves' | 'insufficient_history' =
      'insufficient_history';
    if (hasSufficientHistory) {
      forecastStatus =
        windowUniqueSolves > 0 ? 'projected' : 'no_recent_solves';
    }

    return {
      sheetId: sheet.id,
      code: sheet.code,
      title: sheet.title,
      asOfDate,
      targetDate: sheet.targetDate,
      totalProblems,
      uniqueSolvedCount,
      remainingProblems,
      qualifyingRevisitCount: qualifyingRevisitIds.size,
      qualifyingTimedSetCount: qualifyingTimedSets,
      totalAttemptsCount: attempts.length,
      interviewReadiness:
        qualifyingTimedSets >= 2 && uniqueSolvedCount >= totalProblems * 0.7
          ? 'on_track'
          : 'insufficient_evidence',
      nextProblem: nextProblem
        ? {
            problemCode: nextProblem.problemCode,
            section: nextProblem.section,
            title: nextProblem.title,
            sourceUrl: nextProblem.sourceUrl,
          }
        : null,
      paceWindowDays: windowDays,
      recentPacePerWeek,
      requiredPacePerWeek,
      estimatedWeeksToFinish,
      estimatedFinishDate,
      scheduledFinishDate,
      forecastStatus,
      nextCompanionMilestone: companionMilestone
        ? {
            id: companionMilestone.id,
            code: companionMilestone.code,
            title: companionMilestone.title,
            status: companionMilestone.status,
          }
        : null,
    };
  }

  private hashObject(value: unknown): string {
    return crypto
      .createHash('sha256')
      .update(JSON.stringify(value))
      .digest('hex');
  }
}
