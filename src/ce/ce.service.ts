import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import * as crypto from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { ClockService } from '../common/clock.service';
import {
  assessmentResults,
  ceAssignments,
  ceChapters,
  ceRevisions,
  ceSessionItems,
  ceSessions,
  goals,
  hagenRuns,
  milestones,
  scheduleProposals,
  type CeAssignmentRecord,
  type CeChapterRecord,
} from '../database/schema';
import { addDays, compareDates } from '../planning/date-utils';
import { PlanningRepository } from '../planning/planning.repository';
import { PlanningService } from '../planning/planning.service';
import { CeRepository, type CeMilestoneSchedule } from './ce.repository';
import type {
  CompleteRevisionInput,
  ConfirmChapterCompletionInput,
  CorrectCeSessionInput,
  CreateAssignmentInput,
  CreateChapterInput,
  LogCeSessionInput,
  RecordAssessmentInput,
  UpdateAssignmentInput,
} from './ce.schemas';
import { toHalfUnits } from '../planning/date-utils';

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
  constructor(
    private readonly repo: CeRepository,
    private readonly planningService: PlanningService,
    private readonly planningRepo: PlanningRepository,
    @Optional() private readonly clock?: ClockService,
  ) {}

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

    const targetCount =
      input.targetCount ??
      (input.kind === 'workbook' || input.kind === 'pyq' ? 50 : undefined);
    if (targetCount === undefined) {
      throw new BadRequestException('A target is required for this resource.');
    }
    if (input.completedCount > targetCount) {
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
        targetCount,
        completedCount: input.completedCount,
        bookmark: input.bookmark ?? null,
        flaggedItems: input.flaggedItems,
      })
      .returning();

    return created;
  }

  async updateAssignment(assignmentId: string, input: UpdateAssignmentInput) {
    return this.repo.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(ceAssignments)
        .where(eq(ceAssignments.id, assignmentId))
        .for('update');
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

      const [updated] = await tx
        .update(ceAssignments)
        .set({
          milestoneId: nextMilestoneId,
          resourceName: input.resourceName ?? existing.resourceName,
          itemRange:
            input.itemRange !== undefined
              ? input.itemRange
              : existing.itemRange,
          targetCount: nextTarget,
          bookmark:
            input.bookmark !== undefined ? input.bookmark : existing.bookmark,
          flaggedItems: input.flaggedItems ?? existing.flaggedItems,
          updatedAt: new Date(),
        })
        .where(eq(ceAssignments.id, assignmentId))
        .returning();

      return updated;
    });
  }

  async setChapterConfidence(chapterId: string, confidence: number) {
    return this.repo.db.transaction(async (tx) => {
      const [previous] = await tx
        .select()
        .from(ceChapters)
        .where(eq(ceChapters.id, chapterId))
        .for('update');
      if (!previous) throw new NotFoundException('Chapter not found.');
      if (previous.manualConfidence === confidence)
        return { previous, updated: previous };
      const [updated] = await tx
        .update(ceChapters)
        .set({
          manualConfidence: confidence,
          updatedAt: this.clock?.now() ?? new Date(),
        })
        .where(eq(ceChapters.id, chapterId))
        .returning();
      await this.planningRepo.appendChangeEvent(tx, {
        entityType: 'ce_chapter',
        entityId: chapterId,
        action: 'ce_confidence_updated',
        beforePayload: { manualConfidence: previous.manualConfidence },
        afterPayload: { manualConfidence: updated.manualConfidence },
      });
      return { previous, updated };
    });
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
        ...revisions.flatMap((row) => row.milestoneId ?? []),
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

    return chapters
      .map((ch) =>
        this.formatChapterSummary(
          ch,
          assignmentsByChapter.get(ch.id) ?? [],
          revisionsByChapter.get(ch.id) ?? [],
          scheduleMap,
        ),
      )
      .sort((a, b) => {
        const startA = a.approvedStartDate ?? '9999-12-31';
        const startB = b.approvedStartDate ?? '9999-12-31';
        if (startA !== startB) return startA.localeCompare(startB);
        return a.chapterOrder - b.chapterOrder;
      });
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
        revisionCount: s.revisionCount,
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

    const chaptersWithCompletedRevision = new Set(
      revisions.filter((r) => r.status === 'completed').map((r) => r.chapterId),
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
              chaptersWithCompletedRevision === totalChapters
                ? 'complete'
                : chaptersWithCompletedRevision > 0
                  ? 'in_progress'
                  : 'insufficient_evidence',
            basis:
              chaptersWithCompletedRevision > 0
                ? `${chaptersWithCompletedRevision}/${totalChapters} chapter(s) completed first revision.`
                : 'insufficient evidence: no completed first revision yet.',
            progressPercent: Math.round(
              (chaptersWithCompletedRevision / totalChapters) * 100,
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
    // Whole-chapter sets (targetCount <= 1) must not synthesize Q1/L1 without an explicit bookmark
    if (a.targetCount <= 1) {
      return a.bookmark ?? null;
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
      milestoneId: string | null;
    }>,
    scheduleMap: Map<string, CeMilestoneSchedule>,
  ) {
    const chapterSched = ch.milestoneId
      ? scheduleMap.get(ch.milestoneId)
      : undefined;
    const activeSchedule = (row: CeMilestoneSchedule | undefined) =>
      row && !['completed', 'dropped'].includes(row.milestoneStatus);
    const outstanding = [
      ...assignments.map((row) => row.milestoneId),
      ...revisions
        .filter((row) => row.status === 'approved')
        .map((row) => row.milestoneId),
    ].flatMap((id) => {
      const row = id ? scheduleMap.get(id) : undefined;
      return row && activeSchedule(row) && Number(row.remainingEstimateDays) > 0
        ? [row]
        : [];
    });
    const deadline = activeSchedule(chapterSched)
      ? chapterSched?.dueDate
      : (outstanding
          .map((row) => row.dueDate)
          .sort()
          .at(-1) ?? chapterSched?.dueDate);

    const passAssignments = assignments.filter(
      (a) => a.passNumber === ch.currentPass,
    );
    const incomplete = passAssignments.find(
      (a) => a.completedCount < a.targetCount,
    );
    const hasStarted =
      Boolean(ch.firstPassCompletedOn) ||
      passAssignments.some((a) => a.completedCount > 0) ||
      ch.manualConfidence != null;

    const startDates = [
      ...(chapterSched?.startDate ? [chapterSched.startDate] : []),
      ...passAssignments
        .map((a) =>
          a.milestoneId ? scheduleMap.get(a.milestoneId)?.startDate : undefined,
        )
        .filter((d): d is string => Boolean(d)),
    ].sort();
    const approvedStartDate = startDates[0] ?? null;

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
      if (!hasStarted) {
        nextAction = 'Start chapter';
      } else {
        const nextItem = this.computeNextSequentialItem(incomplete);
        nextAction = nextItem
          ? `${incomplete.resourceName}: ${nextItem}`
          : `Continue ${incomplete.resourceName}`;
      }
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
      approvedStartDate,
      approvedDeadline: deadline ?? null,
      currentPass: ch.currentPass,
      firstPassCompletedOn: ch.firstPassCompletedOn,
      manualConfidence: ch.manualConfidence,
      hasStarted,
      nextAction,
      pendingRevisionCount: revisions.filter((r) => r.status === 'pending')
        .length,
    };
  }

  async logStudyBurst(input: LogCeSessionInput) {
    if (input.items.length === 0 && !input.revisionCount) {
      throw new BadRequestException(
        'Record at least one resource or revision.',
      );
    }
    const inputHash = this.hashObject({
      chapterId: input.chapterId,
      actualDate: input.actualDate,
      manualConfidence: input.manualConfidence ?? null,
      note: input.note ?? null,
      items: input.items,
      ...(input.revisionCount ? { revisionCount: input.revisionCount } : {}),
    });

    return this.repo.db.transaction(async (tx) => {
      const findExisting = async () => {
        const [existingSession] = await tx
          .select()
          .from(ceSessions)
          .where(eq(ceSessions.clientRequestId, input.clientRequestId))
          .limit(1);
        if (!existingSession) return null;
        if (existingSession.inputHash !== inputHash) {
          throw new ConflictException(
            'clientRequestId was already used with different session input.',
          );
        }
        return {
          idempotent: true,
          session: existingSession,
          chapter: await this.getChapterDetailInTx(
            existingSession.chapterId,
            tx,
          ),
        };
      };
      const replay = await findExisting();
      if (replay) return replay;

      const [chapter] = await tx
        .select()
        .from(ceChapters)
        .where(eq(ceChapters.id, input.chapterId))
        .for('update');
      if (!chapter) {
        throw new NotFoundException(
          `CE chapter "${input.chapterId}" not found.`,
        );
      }

      const assignmentIds = [
        ...new Set(input.items.map((i) => i.assignmentId)),
      ];
      const assignmentRows = await tx
        .select()
        .from(ceAssignments)
        .where(inArray(ceAssignments.id, assignmentIds))
        .for('update');
      const assignmentMap = new Map(assignmentRows.map((a) => [a.id, a]));

      const [session] = await tx
        .insert(ceSessions)
        .values({
          chapterId: chapter.id,
          actualDate: input.actualDate,
          manualConfidence: input.manualConfidence ?? null,
          note: input.note ?? null,
          revisionCount: input.revisionCount ?? 0,
          clientRequestId: input.clientRequestId,
          inputHash,
        })
        .onConflictDoNothing({ target: ceSessions.clientRequestId })
        .returning();
      if (!session) {
        const concurrentReplay = await findExisting();
        if (concurrentReplay) return concurrentReplay;
        throw new ConflictException(
          'Could not resolve a concurrent study session.',
        );
      }

      const now = new Date();
      for (let idx = 0; idx < input.items.length; idx++) {
        const item = input.items[idx];
        const assignment = assignmentMap.get(item.assignmentId);
        if (!assignment || assignment.chapterId !== chapter.id) {
          throw new BadRequestException(
            `Assignment "${item.assignmentId}" does not belong to chapter "${chapter.id}".`,
          );
        }
        if (assignment.passNumber !== chapter.currentPass) {
          throw new BadRequestException(
            `Assignment "${item.assignmentId}" belongs to pass ${assignment.passNumber}, not active pass ${chapter.currentPass}.`,
          );
        }

        const quantityDelta =
          item.inputMode === 'delta'
            ? item.value
            : item.value - assignment.completedCount;

        if (quantityDelta < 0) {
          throw new BadRequestException(
            `Cumulative count (${item.value}) cannot be less than current completedCount (${assignment.completedCount}); use session correction instead.`,
          );
        }

        const nextCompleted = assignment.completedCount + quantityDelta;
        if (nextCompleted > assignment.targetCount) {
          throw new BadRequestException(
            `Assignment "${assignment.resourceName}" would exceed targetCount (${nextCompleted} > ${assignment.targetCount}).`,
          );
        }

        const mergedFlags = item.flaggedItems
          ? [...new Set([...assignment.flaggedItems, ...item.flaggedItems])]
          : assignment.flaggedItems;

        const updatedAssignmentSnapshot = {
          ...assignment,
          completedCount: nextCompleted,
        };
        const nextBookmark =
          item.bookmark !== undefined
            ? item.bookmark
            : (this.computeNextSequentialItem(updatedAssignmentSnapshot) ??
              'Completed');

        await tx
          .update(ceAssignments)
          .set({
            completedCount: nextCompleted,
            bookmark: nextBookmark,
            flaggedItems: mergedFlags,
            updatedAt: now,
          })
          .where(eq(ceAssignments.id, assignment.id));

        // Update local map in case the same assignment is referenced twice in one burst
        assignment.completedCount = nextCompleted;
        assignment.bookmark = nextBookmark;
        assignment.flaggedItems = mergedFlags;

        let linkedProgressId: string | null = null;
        const targetMilestoneId = assignment.milestoneId ?? chapter.milestoneId;
        if (
          item.milestoneUnitsDelta &&
          item.milestoneUnitsDelta > 0 &&
          targetMilestoneId
        ) {
          const [milestoneRow] = await tx
            .select()
            .from(milestones)
            .where(eq(milestones.id, targetMilestoneId))
            .limit(1);
          if (milestoneRow) {
            const progRes =
              await this.planningService.applyMilestoneProgressInTx(tx, {
                milestoneCode: milestoneRow.code,
                kind: 'work',
                actualDate: input.actualDate,
                unitsDelta: item.milestoneUnitsDelta,
                completed: false,
                note: input.note,
                clientRequestId: `${input.clientRequestId}:item:${idx}`,
              });
            linkedProgressId = progRes.entry.id;
          }
        }

        await tx.insert(ceSessionItems).values({
          sessionId: session.id,
          assignmentId: assignment.id,
          progressEntryId: linkedProgressId,
          inputMode: item.inputMode,
          quantityDelta,
          bookmark: nextBookmark,
          flaggedItems: item.flaggedItems ?? [],
        });
      }

      if (input.manualConfidence !== undefined) {
        await tx
          .update(ceChapters)
          .set({
            manualConfidence: input.manualConfidence,
            updatedAt: now,
          })
          .where(eq(ceChapters.id, chapter.id));
      }

      await this.planningRepo.appendChangeEvent(tx, {
        entityType: 'ce_session',
        entityId: session.id,
        action: 'ce_session_logged',
        afterPayload: {
          chapterId: chapter.id,
          actualDate: input.actualDate,
          itemCount: input.items.length,
          revisionCount: session.revisionCount,
        },
        reason: input.note ?? null,
      });

      const detail = await this.getChapterDetailInTx(chapter.id, tx);
      return {
        idempotent: false,
        session,
        chapter: detail,
      };
    });
  }

  async correctStudySession(sessionId: string, input: CorrectCeSessionInput) {
    if (
      input.items.length === 0 &&
      input.revisionCount === undefined &&
      input.note === undefined
    ) {
      throw new BadRequestException('Provide a session correction.');
    }
    return this.repo.db.transaction(async (tx) => {
      const [session] = await tx
        .select()
        .from(ceSessions)
        .where(eq(ceSessions.id, sessionId))
        .for('update');
      if (!session) {
        throw new NotFoundException(`CE session "${sessionId}" not found.`);
      }

      const [chapter] = await tx
        .select()
        .from(ceChapters)
        .where(eq(ceChapters.id, session.chapterId))
        .for('update');
      if (!chapter) {
        throw new NotFoundException(
          `CE chapter "${session.chapterId}" not found.`,
        );
      }

      const sessionItems = await tx
        .select()
        .from(ceSessionItems)
        .where(eq(ceSessionItems.sessionId, session.id))
        .for('update');
      const itemByAssignmentId = new Map(
        sessionItems.map((i) => [i.assignmentId, i]),
      );

      const assignmentIds = [
        ...new Set(input.items.map((i) => i.assignmentId)),
      ];
      const assignmentRows = await tx
        .select()
        .from(ceAssignments)
        .where(inArray(ceAssignments.id, assignmentIds))
        .for('update');
      const assignmentMap = new Map(assignmentRows.map((a) => [a.id, a]));

      const now = new Date();
      const beforeItems: Array<{
        assignmentId: string;
        quantityDelta: number;
      }> = [];
      const afterItems: Array<{ assignmentId: string; quantityDelta: number }> =
        [];

      for (const corr of input.items) {
        const existingItem = itemByAssignmentId.get(corr.assignmentId);
        const assignment = assignmentMap.get(corr.assignmentId);
        if (!existingItem || !assignment) {
          throw new BadRequestException(
            `Assignment "${corr.assignmentId}" was not part of session "${sessionId}".`,
          );
        }

        let newDelta: number;
        if (corr.inputMode === 'delta') {
          newDelta = corr.value;
        } else {
          // Sum only sessions strictly earlier than the corrected session
          const priorItems = await tx
            .select({
              quantityDelta: ceSessionItems.quantityDelta,
              actualDate: ceSessions.actualDate,
              recordedAt: ceSessions.recordedAt,
              sessionId: ceSessions.id,
            })
            .from(ceSessionItems)
            .innerJoin(ceSessions, eq(ceSessionItems.sessionId, ceSessions.id))
            .where(eq(ceSessionItems.assignmentId, assignment.id));

          const totalLoggedAcrossAllSessions = priorItems.reduce(
            (sum, p) => sum + p.quantityDelta,
            0,
          );
          const initialBaseline =
            assignment.completedCount - totalLoggedAcrossAllSessions;

          const priorSessionSum = priorItems
            .filter(
              (p) =>
                p.sessionId !== session.id &&
                (compareDates(p.actualDate, session.actualDate) < 0 ||
                  (p.actualDate === session.actualDate &&
                    p.recordedAt.getTime() < session.recordedAt.getTime())),
            )
            .reduce((sum, p) => sum + p.quantityDelta, 0);

          newDelta = corr.value - (initialBaseline + priorSessionSum);
        }

        if (newDelta < 0) {
          throw new BadRequestException(
            `Corrected quantity cannot be negative (${newDelta}).`,
          );
        }

        const diff = newDelta - existingItem.quantityDelta;
        const nextCompleted = assignment.completedCount + diff;
        if (nextCompleted < 0 || nextCompleted > assignment.targetCount) {
          throw new BadRequestException(
            `Corrected completedCount (${nextCompleted}) out of bounds [0, ${assignment.targetCount}].`,
          );
        }

        beforeItems.push({
          assignmentId: assignment.id,
          quantityDelta: existingItem.quantityDelta,
        });
        afterItems.push({
          assignmentId: assignment.id,
          quantityDelta: newDelta,
        });

        const nextBookmark =
          corr.bookmark !== undefined
            ? corr.bookmark
            : (this.computeNextSequentialItem({
                ...assignment,
                completedCount: nextCompleted,
              }) ?? 'Completed');

        await tx
          .update(ceSessionItems)
          .set({
            quantityDelta: newDelta,
            inputMode: corr.inputMode,
            bookmark: nextBookmark,
            flaggedItems: corr.flaggedItems ?? existingItem.flaggedItems,
          })
          .where(eq(ceSessionItems.id, existingItem.id));

        await tx
          .update(ceAssignments)
          .set({
            completedCount: nextCompleted,
            bookmark: nextBookmark,
            updatedAt: now,
          })
          .where(eq(ceAssignments.id, assignment.id));

        assignment.completedCount = nextCompleted;
      }

      // Check if correction undermines an already confirmed completion or pending revision
      const consequences: string[] = [];
      const allAssignments = await tx
        .select()
        .from(ceAssignments)
        .where(
          and(
            eq(ceAssignments.chapterId, chapter.id),
            eq(ceAssignments.passNumber, chapter.currentPass),
          ),
        );
      const allSatisfied = allAssignments.every(
        (a) => a.completedCount >= a.targetCount,
      );

      if (chapter.firstPassCompletedOn && !allSatisfied) {
        await tx
          .update(ceChapters)
          .set({ firstPassCompletedOn: null, updatedAt: now })
          .where(eq(ceChapters.id, chapter.id));
        consequences.push(
          'First-pass completion cleared because assignment progress dropped below target.',
        );

        const undermined = await tx
          .update(ceRevisions)
          .set({ status: 'undermined', updatedAt: now })
          .where(
            and(
              eq(ceRevisions.chapterId, chapter.id),
              eq(ceRevisions.status, 'pending'),
            ),
          )
          .returning();
        if (undermined.length > 0) {
          consequences.push(
            `Marked ${undermined.length} pending revision suggestion(s) as undermined.`,
          );
        }
      }

      const [updatedSession] = await tx
        .update(ceSessions)
        .set({
          note: input.note !== undefined ? input.note : session.note,
          revisionCount: input.revisionCount ?? session.revisionCount,
        })
        .where(eq(ceSessions.id, session.id))
        .returning();

      await this.planningRepo.appendChangeEvent(tx, {
        entityType: 'ce_session',
        entityId: session.id,
        action: 'ce_session_corrected',
        beforePayload: {
          items: beforeItems,
          note: session.note,
          revisionCount: session.revisionCount,
        },
        afterPayload: {
          items: afterItems,
          consequences,
          note: updatedSession.note,
          revisionCount: updatedSession.revisionCount,
        },
        reason: input.note ?? null,
      });

      const detail = await this.getChapterDetailInTx(chapter.id, tx);
      return {
        session: updatedSession,
        consequences,
        chapter: detail,
      };
    });
  }

  async confirmFirstPassCompletion(
    chapterId: string,
    input: ConfirmChapterCompletionInput,
    options: { enqueueHagenRun?: boolean } = {},
  ) {
    return this.repo.db.transaction(async (tx) => {
      const [chapter] = await tx
        .select()
        .from(ceChapters)
        .where(eq(ceChapters.id, chapterId))
        .for('update');
      if (!chapter) {
        throw new NotFoundException(`CE chapter "${chapterId}" not found.`);
      }

      const passAssignments = await tx
        .select()
        .from(ceAssignments)
        .where(
          and(
            eq(ceAssignments.chapterId, chapter.id),
            eq(ceAssignments.passNumber, chapter.currentPass),
          ),
        )
        .for('update');

      if (passAssignments.length === 0) {
        throw new BadRequestException(
          'Chapter has no assignments for the active pass.',
        );
      }

      const incomplete = passAssignments.filter(
        (a) => a.completedCount < a.targetCount,
      );
      if (incomplete.length > 0) {
        throw new BadRequestException(
          `Cannot confirm completion; incomplete assignment(s): ${incomplete.map((a) => `${a.resourceName} (${a.completedCount}/${a.targetCount})`).join(', ')}.`,
        );
      }

      // Idempotent retry: return existing pending/approved revision without creating a duplicate
      const existingRevisions = await tx
        .select()
        .from(ceRevisions)
        .where(eq(ceRevisions.chapterId, chapter.id));
      const activeRevision = existingRevisions.find(
        (r) => r.status === 'pending' || r.status === 'approved',
      );
      if (chapter.firstPassCompletedOn && activeRevision) {
        return {
          idempotent: true,
          chapter: await this.getChapterDetailInTx(chapter.id, tx),
          revision: activeRevision,
          proposalId: activeRevision.proposalId,
        };
      }

      const now = new Date();
      await tx
        .update(ceChapters)
        .set({
          firstPassCompletedOn: input.actualDate,
          updatedAt: now,
        })
        .where(eq(ceChapters.id, chapter.id));

      if (chapter.milestoneId) {
        const [chapterMilestone] = await tx
          .select()
          .from(milestones)
          .where(eq(milestones.id, chapter.milestoneId))
          .limit(1);
        if (chapterMilestone && chapterMilestone.status !== 'completed') {
          await this.planningService.applyMilestoneProgressInTx(tx, {
            milestoneCode: chapterMilestone.code,
            kind: 'completion',
            actualDate: input.actualDate,
            unitsDelta: 0,
            completed: true,
            note: input.note ?? `Confirmed first pass of ${chapter.title}`,
            clientRequestId: `ce-complete:${chapter.id}:pass:${chapter.currentPass}`,
          });
        }
      }

      const currentVersion = await this.planningRepo.findCurrentPlanVersion(tx);
      if (!currentVersion) {
        throw new NotFoundException('No active Current Plan found.');
      }
      const snapshot = await this.planningRepo.loadPlanSnapshot(
        currentVersion,
        tx,
      );

      // Interval policy: actualDate + intervalDays, snapped to earliest usable date with remaining capacity >= revisionEstimateDays
      const targetDate = addDays(input.actualDate, input.intervalDays);
      const remainingMap =
        this.planningService.getRemainingCapacityHalfUnitsMap(snapshot);
      const neededHalf = toHalfUnits(input.revisionEstimateDays);
      const usableSlot = snapshot.capacities
        .filter(
          (c) =>
            compareDates(c.date, targetDate) >= 0 &&
            (c.purpose === 'study' || c.purpose === 'protected_revision') &&
            (remainingMap.get(c.date) ?? 0) >= neededHalf,
        )
        .sort((a, b) => compareDates(a.date, b.date))[0];
      const suggestedDate = usableSlot?.date ?? targetDate;

      // Resolve goalId for revision milestone (must belong to a CE goal for CE calendar filtering)
      let revisionGoalId: string | null = null;
      if (chapter.milestoneId) {
        const chM = snapshot.milestones.find(
          (m) => m.id === chapter.milestoneId,
        );
        revisionGoalId = chM?.goalId ?? null;
      }
      if (!revisionGoalId) {
        const ceGoals = await tx
          .select()
          .from(goals)
          .where(eq(goals.workspace, 'ce'))
          .limit(1);
        revisionGoalId = ceGoals[0]?.id ?? snapshot.goals[0]?.id ?? null;
      }
      if (!revisionGoalId) {
        throw new BadRequestException(
          'A CE goal is required before scheduling a revision milestone.',
        );
      }

      const revCode = `${chapter.code}-REV1`;
      let [revMilestone] = await tx
        .select()
        .from(milestones)
        .where(eq(milestones.code, revCode))
        .limit(1);

      if (!revMilestone) {
        [revMilestone] = await tx
          .insert(milestones)
          .values({
            goalId: revisionGoalId,
            code: revCode,
            title: `Revise ${chapter.title}`,
            kind: 'revision',
            completionRule: 'full_estimate',
            status: 'pending',
          })
          .returning();
      }

      const policyBasis = `Configurable +${input.intervalDays}d interval from actual finish ${input.actualDate}; earliest usable date ${suggestedDate}.`;

      const [revision] = await tx
        .insert(ceRevisions)
        .values({
          chapterId: chapter.id,
          revisionNumber: 1,
          suggestedDate,
          milestoneId: revMilestone.id,
          status: 'pending',
          policyBasis,
        })
        .returning();

      const factRevision = this.planningService.computeFactRevision(snapshot);
      const [proposal] = await tx
        .insert(scheduleProposals)
        .values({
          basePlanVersionId: currentVersion.id,
          factRevision,
          status: 'pending',
          previewPayload: {
            kind: 'ce_revision_suggestion',
            chapterId: chapter.id,
            chapterCode: chapter.code,
            suggestedDate,
            estimateDays: input.revisionEstimateDays,
            policyBasis,
          },
          pendingAdditions: [
            {
              ceRevisionId: revision.id,
              milestoneId: revMilestone.id,
              startDate: suggestedDate,
              dueDate: suggestedDate,
              estimateDays: input.revisionEstimateDays,
              allocatedDays: { [suggestedDate]: input.revisionEstimateDays },
            },
          ],
        })
        .returning();

      const [updatedRevision] = await tx
        .update(ceRevisions)
        .set({ proposalId: proposal.id, updatedAt: now })
        .where(eq(ceRevisions.id, revision.id))
        .returning();

      const hagenClientReqId = `ce-complete-hagen:${chapter.id}:pass:${chapter.currentPass}`;
      const insertedHagenRuns =
        options.enqueueHagenRun === false
          ? []
          : await tx
              .insert(hagenRuns)
              .values({
                trigger: 'chapter_completed',
                originalRequest: `Chapter first-pass completed: ${chapter.code}`,
                preparedRequest: { chapterId: chapter.id },
                contextCutoff: input.actualDate,
                inputVersion: currentVersion.versionNumber,
                status: 'queued',
                lastStep: 'accepted',
                clientRequestId: hagenClientReqId,
              })
              .onConflictDoNothing({ target: hagenRuns.clientRequestId })
              .returning({ id: hagenRuns.id });

      await this.planningRepo.appendChangeEvent(tx, {
        entityType: 'ce_chapter',
        entityId: chapter.id,
        action: 'ce_first_pass_completed',
        afterPayload: {
          firstPassCompletedOn: input.actualDate,
          suggestedRevisionDate: suggestedDate,
          proposalId: proposal.id,
          hagenRunId: insertedHagenRuns[0]?.id ?? null,
        },
        reason: input.note ?? null,
      });

      return {
        idempotent: false,
        chapter: await this.getChapterDetailInTx(chapter.id, tx),
        revision: updatedRevision,
        proposalId: proposal.id,
        hagenRunId: insertedHagenRuns[0]?.id ?? null,
      };
    });
  }

  async completeRevision(revisionId: string, input: CompleteRevisionInput) {
    return this.repo.db.transaction(async (tx) => {
      const [revision] = await tx
        .select()
        .from(ceRevisions)
        .where(eq(ceRevisions.id, revisionId))
        .for('update');
      if (!revision) {
        throw new NotFoundException(`CE revision "${revisionId}" not found.`);
      }

      if (revision.status === 'completed') {
        return {
          idempotent: true,
          revision,
        };
      }

      if (revision.status !== 'approved') {
        throw new BadRequestException(
          `Only an approved revision can be completed (current status: "${revision.status}").`,
        );
      }

      const [updated] = await tx
        .update(ceRevisions)
        .set({
          status: 'completed',
          completedOn: input.actualDate,
          updatedAt: new Date(),
        })
        .where(eq(ceRevisions.id, revision.id))
        .returning();

      if (revision.milestoneId) {
        const [revMilestone] = await tx
          .select()
          .from(milestones)
          .where(eq(milestones.id, revision.milestoneId))
          .limit(1);
        if (revMilestone && revMilestone.status !== 'completed') {
          await this.planningService.applyMilestoneProgressInTx(tx, {
            milestoneCode: revMilestone.code,
            kind: 'completion',
            actualDate: input.actualDate,
            unitsDelta: 0,
            completed: true,
            note: input.note ?? 'Completed scheduled CE revision',
            clientRequestId: `ce-rev-complete:${revision.id}`,
          });
        }
      }

      await this.planningRepo.appendChangeEvent(tx, {
        entityType: 'ce_revision',
        entityId: revision.id,
        action: 'ce_revision_completed',
        afterPayload: {
          chapterId: revision.chapterId,
          completedOn: input.actualDate,
        },
        reason: input.note ?? null,
      });

      return {
        idempotent: false,
        revision: updated,
      };
    });
  }

  async getHomeReadModel() {
    const [chapters, readiness, sessionRows] = await Promise.all([
      this.listChapters(),
      this.getReadinessLevels(),
      this.repo.db.select({ chapterId: ceSessions.chapterId }).from(ceSessions),
    ]);

    const chaptersWithSessions = new Set(sessionRows.map((s) => s.chapterId));
    const todayKolkata = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(this.clock?.now() ?? new Date());

    const incompleteChapters = chapters.filter((c) => !c.firstPassCompletedOn);
    const inProgressChapter = incompleteChapters.find(
      (c) => c.hasStarted || chaptersWithSessions.has(c.id),
    );
    const activeScheduledChapter = incompleteChapters.find(
      (c) => !c.approvedStartDate || c.approvedStartDate <= todayKolkata,
    );
    const futureChapter = incompleteChapters.find(
      (c) => c.approvedStartDate && c.approvedStartDate > todayKolkata,
    );

    const currentChapter =
      inProgressChapter ??
      activeScheduledChapter ??
      futureChapter ??
      chapters[0] ??
      null;

    const isUpNext = Boolean(
      currentChapter &&
      !inProgressChapter &&
      !activeScheduledChapter &&
      currentChapter.approvedStartDate &&
      currentChapter.approvedStartDate > todayKolkata,
    );

    return {
      currentChapter: currentChapter
        ? {
            id: currentChapter.id,
            code: currentChapter.code,
            title: currentChapter.title,
            subject: currentChapter.subject,
            approvedStartDate: currentChapter.approvedStartDate,
            approvedDeadline: currentChapter.approvedDeadline,
            isUpNext,
            hasStarted:
              currentChapter.hasStarted ||
              chaptersWithSessions.has(currentChapter.id),
            nextAction: currentChapter.nextAction,
            manualConfidence: currentChapter.manualConfidence,
          }
        : null,
      levels: readiness.levels,
    };
  }

  private async getChapterDetailInTx(
    chapterId: string,
    tx: typeof this.repo.db,
  ) {
    const chapter = await this.repo.findChapterById(chapterId, tx);
    if (!chapter) {
      throw new NotFoundException(`CE chapter "${chapterId}" not found.`);
    }
    const [assignments, revisions, sessionData] = await Promise.all([
      this.repo.findAssignmentsByChapterIds([chapter.id], tx),
      this.repo.findRevisionsByChapterIds([chapter.id], tx),
      this.repo.findSessionsByChapterId(chapter.id, tx),
    ]);
    const milestoneIds = [
      ...new Set([
        ...(chapter.milestoneId ? [chapter.milestoneId] : []),
        ...assignments
          .map((a) => a.milestoneId)
          .filter((id): id is string => Boolean(id)),
      ]),
    ];
    const scheduleMap = await this.repo.findCurrentSchedulesByMilestoneIds(
      [
        ...new Set([
          ...milestoneIds,
          ...revisions.flatMap((row) => row.milestoneId ?? []),
        ]),
      ],
      tx,
    );
    const summary = this.formatChapterSummary(
      chapter,
      assignments,
      revisions,
      scheduleMap,
    );
    return {
      ...summary,
      assignments: assignments.map((a) => ({
        id: a.id,
        passNumber: a.passNumber,
        kind: a.kind,
        resourceName: a.resourceName,
        targetCount: a.targetCount,
        completedCount: a.completedCount,
        bookmark: a.bookmark,
        nextSequentialItem: this.computeNextSequentialItem(a),
        flaggedItems: a.flaggedItems,
        approvedDeadline: a.milestoneId
          ? (scheduleMap.get(a.milestoneId)?.dueDate ?? null)
          : null,
      })),
      revisions,
      sessionCount: sessionData.sessions.length,
    };
  }

  private hashObject(value: unknown): string {
    return crypto
      .createHash('sha256')
      .update(JSON.stringify(value))
      .digest('hex');
  }
}
