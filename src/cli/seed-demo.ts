import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { CeModule } from '../ce/ce.module';
import { CeService } from '../ce/ce.service';
import { validateEnv } from '../config/env.schema';
import { DatabaseModule } from '../database/database.module';
import { DatabaseService } from '../database/database.service';
import {
  ceChapters,
  dsaSheets,
  people,
  planVersions,
} from '../database/schema';
import { PlacementModule } from '../placement/placement.module';
import { PlacementService } from '../placement/placement.service';
import { addDays, todayInKolkata } from '../planning/date-utils';
import { PlanningModule } from '../planning/planning.module';
import { createBasePlanSchema } from '../planning/planning.schemas';
import { PlanningService } from '../planning/planning.service';
import { SocialModule } from '../social/social.module';
import { SocialService } from '../social/social.service';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    DatabaseModule,
    PlanningModule,
    CeModule,
    PlacementModule,
    SocialModule,
  ],
})
class DemoModule {}

async function main() {
  const app = await NestFactory.createApplicationContext(DemoModule, {
    logger: ['error'],
  });
  try {
    const today = todayInKolkata();
    const targetDate = addDays(today, 13);
    const planning = app.get(PlanningService);
    const ce = app.get(CeService);
    const placement = app.get(PlacementService);
    const social = app.get(SocialService);
    await app.get(DatabaseService).inTransaction(async (tx) => {
      if (
        (await tx.select({ id: planVersions.id }).from(planVersions).limit(1))
          .length ||
        (await tx.select({ id: ceChapters.id }).from(ceChapters).limit(1))
          .length ||
        (await tx.select({ id: dsaSheets.id }).from(dsaSheets).limit(1))
          .length ||
        (await tx.select({ id: people.id }).from(people).limit(1)).length
      ) {
        throw new Error(
          'The demo needs a fresh workspace. This database already has planner data.',
        );
      }

      const chapterCode = 'DEMO-STATICS';
      const placementCode = 'DEMO-ARRAYS';
      await planning.createBasePlan(
        createBasePlanSchema.parse({
          approvalReason: 'Dockstation starter demo',
          goals: [
            {
              workspace: 'ce',
              title: 'Initial syllabus',
              outcome: 'Review statics',
              targetDate,
              isProtected: true,
            },
            {
              workspace: 'placement',
              title: 'Placement practice',
              outcome: 'Practise three array questions',
              targetDate,
            },
          ],
          milestones: [
            {
              code: chapterCode,
              title: 'Engineering Mechanics — Statics',
              goalIndex: 0,
              startDate: today,
              dueDate: addDays(today, 3),
              estimateDays: 1,
            },
            {
              code: placementCode,
              title: 'Array practice',
              goalIndex: 1,
              kind: 'dsa_batch',
              startDate: addDays(today, 2),
              dueDate: addDays(today, 5),
              estimateDays: 1.5,
            },
          ],
          capacities: Array.from({ length: 14 }, (_, index) => ({
            date: addDays(today, index),
            capacityUnits: 1,
            purpose: index === 6 || index === 12 ? 'contingency' : 'study',
          })),
        }),
      );

      const chapter = await ce.createChapter({
        subject: 'Engineering Mechanics',
        subjectCategory: 'technical',
        chapterOrder: 1,
        code: chapterCode,
        title: 'Statics',
        syllabusScope: 'Force systems, free-body diagrams, and equilibrium.',
        sourceReference: 'Sample chapter',
        isVerifiedCurriculum: false,
        milestoneCode: chapterCode,
      });
      await ce.addAssignment(chapter.id, {
        passNumber: 1,
        kind: 'lectures',
        resourceName: 'Sample lecture set',
        targetCount: 4,
        completedCount: 0,
        flaggedItems: [],
      });
      await ce.addAssignment(chapter.id, {
        passNumber: 1,
        kind: 'workbook',
        resourceName: 'Sample worksheet',
        targetCount: 10,
        completedCount: 0,
        flaggedItems: [],
      });
      await placement.createSheet({
        code: 'DEMO-PLACEMENT',
        title: 'Sample DSA sheet',
        sourceLabel: 'Dockstation demo',
        isFixture: true,
        startDate: today,
        targetDate,
        timedSetTargetPct: 70,
        problems: [
          { title: 'Two Sum', slug: 'two-sum' },
          { title: 'Contains Duplicate', slug: 'contains-duplicate' },
          { title: 'Valid Anagram', slug: 'valid-anagram' },
        ].map(({ title, slug }, index) => ({
          problemCode: `DEMO-Q${index + 1}`,
          section: 'Arrays & Hashing',
          position: index + 1,
          title,
          sourceUrl: `https://leetcode.com/problems/${slug}/`,
          milestoneCode: placementCode,
          flaggedForRevisit: false,
        })),
      });
      const contact = await social.createPerson({
        name: 'Sample contact',
        pinnedToHome: true,
      });
      await social.createPlan({
        personId: contact.id,
        kind: 'confirmed',
        scheduledDate: addDays(today, 4),
        description: 'Coffee after class',
      });
    });
    console.log(
      'Loaded the sample chapter, placement sheet, social plan, and 14-day calendar.',
    );
  } finally {
    await app.close();
  }
}
void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
