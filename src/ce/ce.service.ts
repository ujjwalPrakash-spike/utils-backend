import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';
import {
  assessmentResults,
  ceAssignments,
  ceChapters,
  type CeAssignmentRecord,
  type CeChapterRecord,
  type MilestoneScheduleRecord,
} from '../database/schema';
import { CeRepository } from './ce.repository';
import type {
  CreateAssignmentInput,
  CreateChapterInput,
  RecordAssessmentInput,
  UpdateAssignmentInput,
} from './ce.schemas';

export interface ReadinessLevelStatus {
  level:
    'syllabus_completion' | 'first_revision' | 'ssc_je' | 'gate_psu' | 'ese';
  label: string;
  status: 'insufficient_evidence' | 'in_progress' | 'on_track' | 'complete';
  basis: string;
  progressPercent: number | null;
}

@Injectable()
export class CeService {
  constructor(private readonly repo: CeRepository) {}

  async createChapter(input: CreateChapterInput) {
    let milestoneId: string | null = null;
    if (input.milestoneCode) {
      const m = await this.repo.findMilestoneByCode(input.milestoneCode);
      if (!m) {
        throw new NotFoundException(
          `Planning milestone "${input.milestoneCode}" not found.`,
        );
      }
      milestoneId = m.id;
    }

    const [created] = await this.repo.db
      .insert(ceChapters)
      .values({
        subject: input.subject,
        subjectCategory: input.subjectCategory,
        chapterOrder: input.chapterOrder,
        code: input.code,
        title: input.title,
        syllabusScope: input.syllabusScope,
        sourceReference: input.sourceReference,
        isVerifiedCurriculum: input.isVerifiedCurriculum,
        milestoneId,
        manualConfidence: input.manualConfidence ?? null,
      })
      .returning();

    return created;
  }

  async addAssignment(chapterId: string, input: CreateAssignmentInput) {
    const chapter = await this.repo.findChapterById(chapterId);
    if (!chapter) {
      throw new NotFoundException(`CE chapter "${chapterId}" not found.`);
    }

    if (input.completedCount > input.targetCount) {
      throw new BadRequestException(
        'completedCount cannot exceed targetCount.',
      );
    }

    let milestoneId: string | null = null;
    if (input.milestoneCode) {
      const m = await this.repo.findMilestoneByCode(input.milestoneCode);
      if (!m) {
        throw new NotFoundException(
          `Planning milestone "${input.milestoneCode}" not found.`,
        );
      }
      milestoneId = m.id;
    }

    const [created] = await this.repo.db
      .insert(ceAssignments)
      .values({
        chapterId: chapter.id,
        milestoneId,
        passNumber: input.passNumber,
        kind: input.kind,
        resourceName: input.resourceName,
        itemRange: input.itemRange ?? null,
        targetCount: input.targetCount,
        completedCount: input.completedCount,
        bookmark: input.bookmark ?? null,
        flaggedItems: input.flaggedItems,
      })
      .returning();

    return created;
  }

  async updateAssignment(assignmentId: string, input: UpdateAssignmentInput) {
    const [existing] = await this.repo.db
      .select()
      .from(ceAssignments)
      .where(eq(ceAssignments.id, assignmentId))
      .limit(1);
    if (!existing) {
      throw new NotFoundException(`Assignment "${assignmentId}" not found.`);
    }

    const nextTarget = input.targetCount ?? existing.targetCount;
    if (existing.completedCount > nextTarget) {
      throw new BadRequestException(
        `targetCount (${nextTarget}) cannot be less than completedCount (${existing.completedCount}).`,
      );
    }

    let nextMilestoneId = existing.milestoneId;
    if (input.milestoneCode !== undefined) {
      if (input.milestoneCode === null) {
        nextMilestoneId = null;
      } else {
        const m = await this.repo.findMilestoneByCode(input.milestoneCode);
        if (!m) {
          throw new NotFoundException(
            `Planning milestone "${input.milestoneCode}" not found.`,
          );
        }
        nextMilestoneId = m.id;
      }
    }

    const [updated] = await this.repo.db
      .update(ceAssignments)
      .set({
        milestoneId: nextMilestoneId,
        resourceName: input.resourceName ?? existing.resourceName,
        itemRange:
          input.itemRange !== undefined ? input.itemRange : existing.itemRange,
        targetCount: nextTarget,
        bookmark:
          input.bookmark !== undefined ? input.bookmark : existing.bookmark,
        flaggedItems: input.flaggedItems ?? existing.flaggedItems,
        updatedAt: new Date(),
      })
      .where(eq(ceAssignments.id, assignmentId))
      .returning();

    return updated;
  }

  async listChapters(subject?: string) {
    const chapters = await this.repo.findAllChapters(subject);
    const chapterIds = chapters.map((c) => c.id);
    const [assignments, revisions] = await Promise.all([
      this.repo.findAssignmentsByChapterIds(chapterIds),
      this.repo.findRevisionsByChapterIds(chapterIds),
    ]);

    const milestoneIds = [
      ...new Set([
        ...chapters
          .map((c) => c.milestoneId)
          .filter((id): id is string => Boolean(id)),
        ...assignments
          .map((a) => a.milestoneId)
          .filter((id): id is string => Boolean(id)),
      ]),
    ];
    const scheduleMap =
      await this.repo.findCurrentSchedulesByMilestoneIds(milestoneIds);

    const assignmentsByChapter = new Map<string, CeAssignmentRecord[]>();
    for (const a of assignments) {
      const list = assignmentsByChapter.get(a.chapterId) ?? [];
      list.push(a);
      assignmentsByChapter.set(a.chapterId, list);
    }

    const revisionsByChapter = new Map<string, typeof revisions>();
    for (const r of revisions) {
      const list = revisionsByChapter.get(r.chapterId) ?? [];
      list.push(r);
      revisionsByChapter.set(r.chapterId, list);
    }

    return chapters.map((ch) =>
      this.formatChapterSummary(
        ch,
        assignmentsByChapter.get(ch.id) ?? [],
        revisionsByChapter.get(ch.id) ?? [],
        scheduleMap,
      ),
    );
  }

  async getChapterDetail(chapterId: string) {
    const chapter = await this.repo.findChapterById(chapterId);
    if (!chapter) {
      throw new NotFoundException(`CE chapter "${chapterId}" not found.`);
    }

    const [assignments, revisions, sessionData] = await Promise.all([
      this.repo.findAssignmentsByChapterIds([chapter.id]),
      this.repo.findRevisionsByChapterIds([chapter.id]),
      this.repo.findSessionsByChapterId(chapter.id),
    ]);

    const milestoneIds = [
      ...new Set([
        ...(chapter.milestoneId ? [chapter.milestoneId] : []),
        ...assignments
          .map((a) => a.milestoneId)
          .filter((id): id is string => Boolean(id)),
        ...revisions
          .map((r) => r.milestoneId)
          .filter((id): id is string => Boolean(id)),
      ]),
    ];
    const scheduleMap =
      await this.repo.findCurrentSchedulesByMilestoneIds(milestoneIds);

    const summary = this.formatChapterSummary(
      chapter,
      assignments,
      revisions,
      scheduleMap,
    );

    const itemsBySessionId = new Map<string, typeof sessionData.items>();
    for (const item of sessionData.items) {
      const list = itemsBySessionId.get(item.sessionId) ?? [];
      list.push(item);
      itemsBySessionId.set(item.sessionId, list);
    }

    return {
      ...summary,
      assignments: assignments.map((a) => {
        const sched = a.milestoneId
          ? scheduleMap.get(a.milestoneId)
          : undefined;
        return {
          id: a.id,
          passNumber: a.passNumber,
          kind: a.kind,
          resourceName: a.resourceName,
          itemRange: a.itemRange,
          targetCount: a.targetCount,
          completedCount: a.completedCount,
          bookmark: a.bookmark,
          nextSequentialItem: this.computeNextSequentialItem(a),
          flaggedItems: a.flaggedItems,
          milestoneId: a.milestoneId,
          approvedDeadline: sched?.dueDate ?? null,
        };
      }),
      revisions: revisions.map((r) => ({
        id: r.id,
        revisionNumber: r.revisionNumber,
        suggestedDate: r.suggestedDate,
        approvedDate: r.approvedDate,
        milestoneId: r.milestoneId,
        proposalId: r.proposalId,
        status: r.status,
        policyBasis: r.policyBasis,
      })),
      sessions: sessionData.sessions.map((s) => ({
        id: s.id,
        actualDate: s.actualDate,
        recordedAt: s.recordedAt,
        manualConfidence: s.manualConfidence,
        note: s.note,
        items: itemsBySessionId.get(s.id) ?? [],
      })),
    };
  }

  async recordAssessment(input: RecordAssessmentInput) {
    const [created] = await this.repo.db
      .insert(assessmentResults)
      .values({
        goalId: input.goalId ?? null,
        exam: input.exam,
        paper: input.paper,
        actualDate: input.actualDate,
        timed: input.timed,
        score: String(input.score),
        maximum: String(input.maximum),
        notes: input.notes ?? null,
      })
      .returning();

    return {
      ...created,
      score: Number(created.score),
      maximum: Number(created.maximum),
    };
  }

  async getReadinessLevels(): Promise<{ levels: ReadinessLevelStatus[] }> {
    const [chapters, assessments] = await Promise.all([
      this.repo.findAllChapters(),
      this.repo.findAllAssessments(),
    ]);
    const revisions = await this.repo.findRevisionsByChapterIds(
      chapters.map((c) => c.id),
    );

    const totalChapters = chapters.length;
    const completedFirstPass = chapters.filter(
      (c) => c.firstPassCompletedOn !== null,
    ).length;

    const syllabusLevel: ReadinessLevelStatus =
      totalChapters === 0
        ? {
            level: 'syllabus_completion',
            label: 'Initial Syllabus',
            status: 'insufficient_evidence',
            basis: 'insufficient evidence: no CE chapters configured yet.',
            progressPercent: null,
          }
        : {
            level: 'syllabus_completion',
            label: 'Initial Syllabus',
            status:
              completedFirstPass === totalChapters ? 'complete' : 'in_progress',
            basis: `${completedFirstPass}/${totalChapters} chapter(s) completed first pass.`,
            progressPercent: Math.round(
              (completedFirstPass / totalChapters) * 100,
            ),
          };

    const chaptersWithApprovedRevision = new Set(
      revisions.filter((r) => r.status === 'approved').map((r) => r.chapterId),
    ).size;

    const firstRevisionLevel: ReadinessLevelStatus =
      totalChapters === 0
        ? {
            level: 'first_revision',
            label: 'First Revision',
            status: 'insufficient_evidence',
            basis: 'insufficient evidence: no CE chapters configured yet.',
            progressPercent: null,
          }
        : {
            level: 'first_revision',
            label: 'First Revision',
            status:
              chaptersWithApprovedRevision === totalChapters
                ? 'complete'
                : chaptersWithApprovedRevision > 0
                  ? 'in_progress'
                  : 'insufficient_evidence',
            basis:
              chaptersWithApprovedRevision > 0
                ? `${chaptersWithApprovedRevision}/${totalChapters} chapter(s) have an approved revision.`
                : 'insufficient evidence: no approved first revision yet.',
            progressPercent: Math.round(
              (chaptersWithApprovedRevision / totalChapters) * 100,
            ),
          };

    const buildExamLevel = (
      exam: 'ssc_je' | 'gate_psu' | 'ese',
      label: string,
    ): ReadinessLevelStatus => {
      const timedMocks = assessments.filter((a) => a.exam === exam && a.timed);
      if (timedMocks.length === 0) {
        return {
          level: exam,
          label,
          status: 'insufficient_evidence',
          basis: `insufficient evidence: no timed ${label} mock assessments recorded.`,
          progressPercent: null,
        };
      }
      const avgPct = Math.round(
        timedMocks.reduce(
          (sum, m) => sum + (Number(m.score) / Number(m.maximum)) * 100,
          0,
        ) / timedMocks.length,
      );
      return {
        level: exam,
        label,
        status: avgPct >= 65 ? 'on_track' : 'in_progress',
        basis: `Based on ${timedMocks.length} timed mock(s), average ${avgPct}%.`,
        progressPercent: avgPct,
      };
    };

    return {
      levels: [
        syllabusLevel,
        firstRevisionLevel,
        buildExamLevel('ssc_je', 'SSC JE Readiness'),
        buildExamLevel('gate_psu', 'GATE/PSU Readiness'),
        buildExamLevel('ese', 'UPSC ESE Readiness'),
      ],
    };
  }

  computeNextSequentialItem(a: CeAssignmentRecord): string | null {
    if (a.completedCount >= a.targetCount) {
      return null;
    }
    const nextNum = a.completedCount + 1;
    if (a.kind === 'workbook' || a.kind === 'pyq') {
      return `Q${nextNum}`;
    }
    if (a.kind === 'lectures') {
      return `L${nextNum}`;
    }
    return `${nextNum}/${a.targetCount}`;
  }

  private formatChapterSummary(
    ch: CeChapterRecord,
    assignments: CeAssignmentRecord[],
    revisions: Array<{
      status: string;
      suggestedDate: string;
      approvedDate: string | null;
    }>,
    scheduleMap: Map<string, MilestoneScheduleRecord>,
  ) {
    const chapterSched = ch.milestoneId
      ? scheduleMap.get(ch.milestoneId)
      : undefined;

    const passAssignments = assignments.filter(
      (a) => a.passNumber === ch.currentPass,
    );
    const incomplete = passAssignments.find(
      (a) => a.completedCount < a.targetCount,
    );

    let nextAction = 'Add chapter resources';
    if (ch.firstPassCompletedOn) {
      const pendingRev = revisions.find((r) => r.status === 'pending');
      const approvedRev = revisions.find((r) => r.status === 'approved');
      if (pendingRev) {
        nextAction = `Approve revision (${pendingRev.suggestedDate})`;
      } else if (approvedRev) {
        nextAction = `Revision scheduled (${approvedRev.approvedDate ?? approvedRev.suggestedDate})`;
      } else {
        nextAction = 'First pass complete';
      }
    } else if (incomplete) {
      const nextItem = this.computeNextSequentialItem(incomplete);
      nextAction = nextItem
        ? `${incomplete.resourceName}: ${nextItem}`
        : `Continue ${incomplete.resourceName}`;
    } else if (passAssignments.length > 0) {
      nextAction = 'Confirm first-pass completion';
    }

    return {
      id: ch.id,
      subject: ch.subject,
      subjectCategory: ch.subjectCategory,
      chapterOrder: ch.chapterOrder,
      code: ch.code,
      title: ch.title,
      syllabusScope: ch.syllabusScope,
      sourceReference: ch.sourceReference,
      isVerifiedCurriculum: ch.isVerifiedCurriculum,
      milestoneId: ch.milestoneId,
      approvedDeadline: chapterSched?.dueDate ?? null,
      currentPass: ch.currentPass,
      firstPassCompletedOn: ch.firstPassCompletedOn,
      manualConfidence: ch.manualConfidence,
      nextAction,
      pendingRevisionCount: revisions.filter((r) => r.status === 'pending')
        .length,
    };
  }
}
