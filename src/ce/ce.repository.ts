import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, getTableColumns, inArray } from 'drizzle-orm';
import {
  DatabaseService,
  type DrizzleDatabase,
} from '../database/database.service';
import {
  assessmentResults,
  ceAssignments,
  ceChapters,
  ceRevisions,
  ceSessionItems,
  ceSessions,
  milestones,
  milestoneSchedule,
  planVersions,
  type AssessmentResultRecord,
  type CeAssignmentRecord,
  type CeChapterRecord,
  type CeRevisionRecord,
  type CeSessionItemRecord,
  type CeSessionRecord,
  type MilestoneScheduleRecord,
} from '../database/schema';

export type CeMilestoneSchedule = MilestoneScheduleRecord & {
  milestoneStatus: string;
};

@Injectable()
export class CeRepository {
  constructor(private readonly database: DatabaseService) {}

  get db(): DrizzleDatabase {
    return this.database.db;
  }

  async findAllChapters(subject?: string): Promise<CeChapterRecord[]> {
    if (subject) {
      return this.database.db
        .select()
        .from(ceChapters)
        .where(eq(ceChapters.subject, subject))
        .orderBy(asc(ceChapters.subject), asc(ceChapters.chapterOrder));
    }
    return this.database.db
      .select()
      .from(ceChapters)
      .orderBy(asc(ceChapters.subject), asc(ceChapters.chapterOrder));
  }

  async findChapterById(
    chapterId: string,
    tx: DrizzleDatabase = this.database.db,
  ): Promise<CeChapterRecord | null> {
    const rows = await tx
      .select()
      .from(ceChapters)
      .where(eq(ceChapters.id, chapterId))
      .limit(1);
    return rows[0] ?? null;
  }

  async findAssignmentsByChapterIds(
    chapterIds: string[],
    tx: DrizzleDatabase = this.database.db,
  ): Promise<CeAssignmentRecord[]> {
    if (chapterIds.length === 0) return [];
    return tx
      .select()
      .from(ceAssignments)
      .where(inArray(ceAssignments.chapterId, chapterIds))
      .orderBy(asc(ceAssignments.passNumber), asc(ceAssignments.createdAt));
  }

  async findRevisionsByChapterIds(
    chapterIds: string[],
    tx: DrizzleDatabase = this.database.db,
  ): Promise<CeRevisionRecord[]> {
    if (chapterIds.length === 0) return [];
    return tx
      .select()
      .from(ceRevisions)
      .where(inArray(ceRevisions.chapterId, chapterIds))
      .orderBy(asc(ceRevisions.revisionNumber), desc(ceRevisions.createdAt));
  }

  async findSessionsByChapterId(
    chapterId: string,
    tx: DrizzleDatabase = this.database.db,
  ): Promise<{ sessions: CeSessionRecord[]; items: CeSessionItemRecord[] }> {
    const sessionRows = await tx
      .select()
      .from(ceSessions)
      .where(eq(ceSessions.chapterId, chapterId))
      .orderBy(desc(ceSessions.actualDate), desc(ceSessions.recordedAt));

    if (sessionRows.length === 0) {
      return { sessions: [], items: [] };
    }

    const itemRows = await tx
      .select()
      .from(ceSessionItems)
      .where(
        inArray(
          ceSessionItems.sessionId,
          sessionRows.map((s) => s.id),
        ),
      )
      .orderBy(asc(ceSessionItems.createdAt));

    return { sessions: sessionRows, items: itemRows };
  }

  async findCurrentSchedulesByMilestoneIds(
    milestoneIds: string[],
    tx: DrizzleDatabase = this.database.db,
  ): Promise<Map<string, CeMilestoneSchedule>> {
    const map = new Map<string, CeMilestoneSchedule>();
    if (milestoneIds.length === 0) return map;

    const [currentVersion] = await tx
      .select()
      .from(planVersions)
      .where(eq(planVersions.isCurrent, true))
      .limit(1);
    if (!currentVersion) return map;

    const rows = await tx
      .select({
        ...getTableColumns(milestoneSchedule),
        milestoneStatus: milestones.status,
      })
      .from(milestoneSchedule)
      .innerJoin(milestones, eq(milestones.id, milestoneSchedule.milestoneId))
      .where(
        and(
          eq(milestoneSchedule.planVersionId, currentVersion.id),
          inArray(milestoneSchedule.milestoneId, milestoneIds),
        ),
      );

    for (const row of rows) {
      map.set(row.milestoneId, row);
    }
    return map;
  }

  async findMilestoneByCode(
    code: string,
    tx: DrizzleDatabase = this.database.db,
  ) {
    const rows = await tx
      .select()
      .from(milestones)
      .where(eq(milestones.code, code))
      .limit(1);
    return rows[0] ?? null;
  }

  async findAllAssessments(): Promise<AssessmentResultRecord[]> {
    return this.database.db
      .select()
      .from(assessmentResults)
      .orderBy(
        desc(assessmentResults.actualDate),
        desc(assessmentResults.createdAt),
      );
  }
}
