import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { eq, inArray } from 'drizzle-orm';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateEnv } from '../config/env.schema';
import { DatabaseModule } from '../database/database.module';
import { DatabaseService } from '../database/database.service';
import {
  dsaProblems,
  dsaSheets,
  goals,
  planVersions,
} from '../database/schema';
import { addDays, todayInKolkata, toHalfUnits } from '../planning/date-utils';
import { PlanningRepository } from '../planning/planning.repository';
import { PlanningModule } from '../planning/planning.module';
import { PlanningService } from '../planning/planning.service';
import type { PlacementCadence } from '../planning/placement-cadence';
import { studyCapacity } from '../planning/study-capacity';
import {
  canonicalSolveDates,
  curriculum,
  problemKey,
} from '../placement/placement-curriculum';

const finish = '2027-06-30';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    DatabaseModule,
    PlanningModule,
  ],
})
class PlacementImportModule {}

function parseSheet(content: string, code: string) {
  let section = '';
  let pattern = '';
  const problems: Pick<
    typeof dsaProblems.$inferSelect,
    'id' | 'problemCode' | 'section' | 'title' | 'sourceUrl' | 'position'
  >[] = [];
  for (const line of content.split(/\r?\n/)) {
    if (line.startsWith('## ')) {
      section = line
        .slice(3)
        .replace(/^\d+\.\s*/, '')
        .trim();
      pattern = '';
    } else if (line.startsWith('### ')) {
      pattern = line.slice(4).trim();
    } else if (/^\|\s*\d+\s*\|/.test(line)) {
      const [, , title, , , links] = line.split('|').map((cell) => cell.trim());
      const url =
        /\[LC\]\((https?:[^)]+)\)/i.exec(links)?.[1] ??
        /\[GFG\]\((https?:[^)]+)\)/i.exec(links)?.[1] ??
        /\((https?:[^)]+)\)/.exec(links)?.[1];
      if (!url || !title || !section)
        throw new Error(`Invalid row in ${code}: ${line}`);
      const position = problems.length + 1;
      problems.push({
        id: randomUUID(),
        problemCode: `${code}-${position}`,
        section:
          pattern && pattern !== section ? `${section} / ${pattern}` : section,
        title,
        sourceUrl: url,
        position,
      });
    }
  }
  if (!problems.length) throw new Error(`No problem rows found in ${code}.`);
  return problems;
}

async function main() {
  const [mode = '--preview', input = '..'] = process.argv.slice(2);
  if (mode !== '--preview' && mode !== '--apply')
    throw new Error('Use --preview or --apply.');
  const sheets = await Promise.all(
    curriculum.map(async (stage) => ({
      ...stage,
      id: randomUUID(),
      problems: parseSheet(
        await readFile(resolve(input, stage.file), 'utf8'),
        stage.code,
      ),
    })),
  );
  const app = await NestFactory.createApplicationContext(
    PlacementImportModule,
    {
      logger: ['error'],
    },
  );
  try {
    const db = app.get(DatabaseService);
    const repo = app.get(PlanningRepository);
    const planning = app.get(PlanningService);
    const today = todayInKolkata();
    await db.inTransaction(async (tx) => {
      const [head] = await tx
        .select()
        .from(planVersions)
        .where(eq(planVersions.isCurrent, true))
        .for('update');
      if (!head) throw new Error('No current plan.');
      const existing = await tx
        .select()
        .from(dsaSheets)
        .where(
          inArray(
            dsaSheets.code,
            sheets.map((sheet) => sheet.code),
          ),
        );
      if (existing.length) {
        if (existing.length !== sheets.length)
          throw new Error('The three sheets are only partially installed.');
        console.log('The placement curriculum is already installed.');
        return;
      }
      const snapshot = await repo.loadPlanSnapshot(head, tx);
      const planningInput = planning.toSchedulerInput(snapshot);
      const workspaceByGoal = new Map(
        snapshot.goals.map((goal) => [goal.id, goal.workspace]),
      );
      const retired = new Set(
        planningInput.milestones
          .filter(
            (milestone) =>
              workspaceByGoal.get(milestone.goalId) === 'placement' &&
              ['dsa_batch', 'dsa_question'].includes(milestone.kind),
          )
          .map((milestone) => milestone.id),
      );
      if (
        snapshot.dependencies.some(
          (edge) =>
            retired.has(edge.predecessorId) !== retired.has(edge.successorId),
        )
      )
        throw new Error(
          'An old DSA task has a dependency outside DSA. Review that dependency before replacing it.',
        );
      const reservations = new Map<string, number>();
      for (const row of planningInput.milestones) {
        if (
          retired.has(row.id) ||
          ['completed', 'dropped'].includes(row.status)
        )
          continue;
        for (const [date, days] of Object.entries(row.allocatedDays))
          reservations.set(
            date,
            (reservations.get(date) ?? 0) + toHalfUnits(days),
          );
      }
      const slots = snapshot.capacities
        .map(studyCapacity)
        .filter((day) => day.date >= today && day.purpose === 'study');
      const addedCapacity: NonNullable<PlacementCadence['capacityIncreases']> =
        [];
      const additions: PlacementCadence['additions'] = [];
      const seen = new Set((await canonicalSolveDates(tx, today)).keys());
      const plans: {
        sheet: (typeof sheets)[number];
        goalId: string;
        startDate: string;
        targetDate: string;
        questions: number;
        lastScheduledDate: string;
      }[] = [];
      let start = today;
      for (const [index, sheet] of sheets.entries()) {
        const goalId = randomUUID();
        const queue = sheet.problems.filter((problem) => {
          const key = problemKey(problem.sourceUrl);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        const allowed = slots.filter(
          (day) => day.date >= start && (index !== 0 || day.date <= finish),
        );
        let cursor = 0;
        let last = start;
        for (const [dayIndex, day] of allowed.entries()) {
          if (cursor === queue.length) break;
          const total = toHalfUnits(day.capacityUnits);
          const reserved = reservations.get(day.date) ?? 0;
          const free = Math.max(0, total - reserved);
          // Evenly spread Pattern Wise across its study dates. Later sheets use spare capacity.
          const quota =
            index === 0
              ? Math.ceil((queue.length - cursor) / (allowed.length - dayIndex))
              : free;
          const count = Math.min(quota, queue.length - cursor);
          if (count === 0) continue;
          if (count > free)
            addedCapacity.push({
              date: day.date,
              previousCapacityUnits: day.capacityUnits,
              capacityUnits: (reserved + count) / 2,
            });
          for (const problem of queue.slice(cursor, cursor + count))
            additions.push({
              id: randomUUID(),
              goalId,
              problemId: problem.id,
              title: problem.title,
              date: day.date,
            });
          last = day.date;
          cursor += count;
        }
        if (cursor < queue.length)
          throw new Error(
            `The current horizon accommodates only ${cursor} of ${queue.length} questions for ${sheet.title}.`,
          );
        const targetDate = index === 0 ? finish : last;
        plans.push({
          sheet,
          goalId,
          startDate: start,
          targetDate,
          questions: cursor,
          lastScheduledDate: last,
        });
        start = addDays(targetDate, 1);
      }
      console.log(
        JSON.stringify(
          {
            fromPlan: head.versionNumber,
            sheets: plans.map(
              ({
                sheet,
                questions,
                startDate,
                targetDate,
                lastScheduledDate,
              }) => ({
                title: sheet.title,
                rows: sheet.problems.length,
                questions,
                startDate,
                targetDate,
                lastScheduledDate,
              }),
            ),
            extraStudyDays: addedCapacity.reduce(
              (total, day) =>
                total + day.capacityUnits - day.previousCapacityUnits,
              0,
            ),
            daysWithExtraStudy: addedCapacity.length,
            retiredMilestones: retired.size,
          },
          null,
          2,
        ),
      );
      if (mode !== '--apply') return;
      for (const { sheet, goalId, startDate, targetDate } of plans) {
        await tx.insert(goals).values({
          id: goalId,
          workspace: 'placement',
          title: sheet.title,
          outcome: `Finish ${sheet.title}`,
          targetDate,
          isProtected: sheet.code === curriculum[0].code,
        });
        await tx.insert(dsaSheets).values({
          id: sheet.id,
          code: sheet.code,
          title: sheet.title,
          sourceLabel: 'Placement curriculum',
          startDate,
          targetDate,
        });
        await tx.insert(dsaProblems).values(
          sheet.problems.map((problem) => ({
            ...problem,
            sheetId: sheet.id,
          })),
        );
      }
      const schedules = planningInput.milestones.map((row) => ({
        milestoneId: row.id,
        code: row.code,
        startDate: row.startDate,
        dueDate: row.dueDate,
        remainingEstimateDays: retired.has(row.id)
          ? 0
          : row.remainingEstimateDays,
        allocatedDays: retired.has(row.id)
          ? Object.fromEntries(
              Object.entries(row.allocatedDays).filter(
                ([date]) => date < today,
              ),
            )
          : row.allocatedDays,
        moved: retired.has(row.id),
      }));
      const newVersion = await planning.commitApprovedPlanVersionInTx(tx, {
        currentHead: head,
        snapshot: {
          ...snapshot,
          dependencies: snapshot.dependencies.filter(
            (edge) => !retired.has(edge.predecessorId),
          ),
        },
        output: {
          ok: true,
          conflicts: [],
          milestones: schedules,
          consumedContingencyDates: [],
          bufferDaysConsumed: 0,
          remainingBufferDays: 0,
        },
        approvalReason:
          'Replace the placement calendar with the ordered three-sheet curriculum',
        placementCadence: {
          sheetId: sheets[0].id,
          problems: [],
          solved: [],
          additions,
          days: [],
          capacityIncreases: addedCapacity,
        },
      });
      await repo.appendChangeEvent(tx, {
        entityType: 'plan_version',
        entityId: newVersion.id,
        action: 'placement_curriculum_installed',
        beforePayload: { version: head.versionNumber },
        afterPayload: {
          version: newVersion.versionNumber,
          sheets: sheets.map((sheet) => sheet.code),
          scheduledQuestions: additions.length,
        },
      });
      console.log(
        `Installed placement calendar version ${newVersion.versionNumber}.`,
      );
    });
  } finally {
    await app.close();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
