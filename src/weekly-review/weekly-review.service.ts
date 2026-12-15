import { Injectable } from '@nestjs/common';
import * as crypto from 'node:crypto';
import { and, asc, desc, eq } from 'drizzle-orm';
import { CeService } from '../ce/ce.service';
import { ClockService } from '../common/clock.service';
import { DatabaseService } from '../database/database.service';
import {
  changeEvents,
  people,
  socialPlans,
  weeklyReviews,
} from '../database/schema';
import { PlacementService } from '../placement/placement.service';
import {
  addDays,
  compareDates,
  diffDays,
  parseLocalDate,
} from '../planning/date-utils';
import { PlanningRepository } from '../planning/planning.repository';
import { usableBufferDays } from '../planning/usable-buffer';

@Injectable()
export class WeeklyReviewService {
  constructor(
    private readonly database: DatabaseService,
    private readonly planningRepo: PlanningRepository,
    private readonly ceService: CeService,
    private readonly placementService: PlacementService,
    private readonly clock: ClockService,
  ) {}

  async getWeeklyBriefing(options?: { asOfDate?: string; privacy?: boolean }) {
    const asOfDate = options?.asOfDate ?? this.clock.todayKolkata();
    const privacy = Boolean(options?.privacy);
    const weekStart = this.computeWeekStartMonday(asOfDate);

    // 1. Gather real facts from Planning, CE, Placement, and Social (no private journal text!)
    const [
      currentVersion,
      ceChaptersList,
      ceReadiness,
      placementSheets,
      openSocialPlans,
      peopleRows,
      postponementEvents,
    ] = await Promise.all([
      this.planningRepo.findCurrentPlanVersion(),
      this.ceService.listChapters(),
      this.ceService.getReadinessLevels(),
      this.placementService.listSheets(asOfDate),
      this.database.db
        .select()
        .from(socialPlans)
        .where(eq(socialPlans.state, 'open'))
        .orderBy(asc(socialPlans.scheduledDate)),
      this.database.db.select().from(people),
      this.database.db
        .select({ entityId: changeEvents.entityId })
        .from(changeEvents)
        .where(eq(changeEvents.action, 'postponement')),
    ]);

    const snapshot = currentVersion
      ? await this.planningRepo.loadPlanSnapshot(currentVersion)
      : null;

    // 2. CE workspace summary
    const ceGoals = snapshot?.goals.filter((g) => g.workspace === 'ce') ?? [];
    const protectedCeGoal =
      ceGoals.find(
        (g) => g.title.trim().toLowerCase() === 'initial syllabus',
      ) ??
      ceGoals
        .filter((g) => g.isProtected)
        .sort((a, b) => a.targetDate.localeCompare(b.targetDate))[0] ??
      ceGoals[0] ??
      null;

    const ceMilestones =
      snapshot?.milestones.filter((m) =>
        ceGoals.some((g) => g.id === m.goalId),
      ) ?? [];
    const schedByMilestoneId = new Map(
      (snapshot?.schedules ?? []).map((s) => [s.milestoneId, s]),
    );

    const syllabusMilestones = ceMilestones.filter(
      (m) => m.goalId === protectedCeGoal?.id,
    );
    const maxCeDueDate = syllabusMilestones.reduce<string | null>((maxD, m) => {
      if (m.status === 'dropped') return maxD;
      const due = schedByMilestoneId.get(m.id)?.dueDate ?? null;
      if (!due) return maxD;
      return !maxD || compareDates(due, maxD) > 0 ? due : maxD;
    }, null);

    const revisionRunwayDays =
      protectedCeGoal && maxCeDueDate
        ? diffDays(maxCeDueDate, protectedCeGoal.targetDate)
        : null;

    const nextCeMilestone =
      ceMilestones.find(
        (m) => m.status !== 'completed' && m.status !== 'dropped',
      ) ?? null;

    const ceOverdueCount = ceMilestones.filter((m) => {
      if (m.status === 'completed' || m.status === 'dropped') return false;
      const due = schedByMilestoneId.get(m.id)?.dueDate;
      return Boolean(due && compareDates(due, asOfDate) < 0);
    }).length;

    const ceSection = {
      verdict:
        ceChaptersList.length === 0 && ceMilestones.length === 0
          ? 'unconfigured'
          : ceOverdueCount > 0 ||
              (revisionRunwayDays !== null && revisionRunwayDays < 0)
            ? 'at_risk'
            : 'on_track',
      chapterProgress: {
        totalChapters: ceChaptersList.length,
        firstPassCompleted: ceChaptersList.filter(
          (c) => c.firstPassCompletedOn !== null,
        ).length,
      },
      forecastSyllabusFinish: maxCeDueDate,
      protectedTargetDate: protectedCeGoal?.targetDate ?? null,
      revisionRunwayDays,
      readinessLevels: ceReadiness.levels,
      nextMilestone: nextCeMilestone
        ? {
            id: nextCeMilestone.id,
            code: nextCeMilestone.code,
            title: nextCeMilestone.title,
            dueDate:
              schedByMilestoneId.get(nextCeMilestone.id)?.dueDate ?? null,
          }
        : null,
    };

    // 3. Placement workspace summary
    const primarySheet =
      placementSheets.sheets.find(
        (sheet) => sheet.id === placementSheets.activeSheetId,
      ) ??
      placementSheets.sheets.at(-1) ??
      null;
    const placementSummary = primarySheet
      ? await this.placementService.getSummary(primarySheet.id, asOfDate)
      : null;

    const placementSection = placementSummary
      ? {
          verdict:
            placementSummary.forecastStatus === 'no_recent_solves' ||
            (placementSummary.recentPacePerWeek !== null &&
              placementSummary.recentPacePerWeek <
                placementSummary.requiredPacePerWeek)
              ? 'behind_pace'
              : placementSummary.forecastStatus === 'insufficient_history'
                ? 'insufficient_history'
                : 'on_track',
          targetDate: placementSummary.targetDate,
          sheetTitle: placementSummary.title,
          scheduledFinishDate: placementSummary.scheduledFinishDate,
          uniqueSolvedCount: placementSummary.uniqueSolvedCount,
          totalProblems: placementSummary.totalProblems,
          recentPacePerWeek: placementSummary.recentPacePerWeek,
          requiredPacePerWeek: placementSummary.requiredPacePerWeek,
          estimatedFinishDate: placementSummary.estimatedFinishDate,
          forecastStatus: placementSummary.forecastStatus,
          nextMilestone: placementSummary.nextCompanionMilestone,
        }
      : {
          verdict: 'unconfigured',
          targetDate: null,
          sheetTitle: null,
          scheduledFinishDate: null,
          uniqueSolvedCount: 0,
          totalProblems: 0,
          recentPacePerWeek: null,
          requiredPacePerWeek: null,
          estimatedFinishDate: null,
          forecastStatus: 'unconfigured',
          nextMilestone: null,
        };

    // 4. Social workspace summary (no journal text or reflections!)
    const personById = new Map(peopleRows.map((p) => [p.id, p]));
    const openPromises = openSocialPlans.filter((p) => p.kind === 'promise');
    const waitingReplies = openSocialPlans.filter(
      (p) => p.kind === 'waiting_reply',
    );
    const confirmedPlans = openSocialPlans.filter(
      (p) => p.kind === 'confirmed',
    );
    const overduePromises = openPromises.filter(
      (p) => p.scheduledDate && compareDates(p.scheduledDate, asOfDate) < 0,
    );

    const socialSection = {
      verdict:
        overduePromises.length > 0
          ? 'attention_needed'
          : openSocialPlans.length === 0
            ? 'quiet_week'
            : 'active',
      openPromisesCount: openPromises.length,
      waitingForReplyCount: waitingReplies.length,
      confirmedPlansCount: confirmedPlans.length,
      confirmedPlans: confirmedPlans.map((p, idx) => ({
        id: p.id,
        scheduledDate: p.scheduledDate,
        personName: privacy
          ? `Contact #${idx + 1}`
          : (personById.get(p.personId)?.name ?? 'Contact'),
        description: privacy ? '[Redacted]' : p.description,
      })),
    };

    // 5. Overall summary: usable slack, carry-over, completedLate vs stillOpen vs deliberatelyPostponed
    const usableSlackDays = usableBufferDays(
      snapshot?.capacities ?? [],
      asOfDate,
    );

    const workspaceByGoal = new Map(
      snapshot?.goals.map((goal) => [goal.id, goal.workspace]),
    );
    const stillOpenOverdue = (snapshot?.milestones ?? [])
      .filter((m) => {
        if (m.status === 'completed' || m.status === 'dropped') return false;
        const schedule = schedByMilestoneId.get(m.id);
        if (
          ['dsa_batch', 'dsa_question'].includes(m.kind) &&
          Number(schedule?.remainingEstimateDays) === 0
        )
          return false;
        const due = schedule?.dueDate;
        return Boolean(due && compareDates(due, asOfDate) < 0);
      })
      .map((m) => ({
        code: m.code,
        title: m.title,
        dueDate: schedByMilestoneId.get(m.id)?.dueDate ?? null,
        workspace: workspaceByGoal.get(m.goalId) ?? null,
      }));

    const completedLate = (snapshot?.milestones ?? [])
      .filter((m) => {
        const due = schedByMilestoneId.get(m.id)?.dueDate;
        return Boolean(
          m.status === 'completed' &&
          m.completedOn &&
          due &&
          compareDates(m.completedOn, due) > 0,
        );
      })
      .map((m) => ({
        code: m.code,
        completedOn: m.completedOn,
        dueDate: schedByMilestoneId.get(m.id)?.dueDate ?? null,
      }));

    const deliberatelyPostponedCount = postponementEvents.length;

    const pendingRevision = ceChaptersList.find(
      (c) => c.pendingRevisionCount > 0,
    );
    let nextDecision = 'On track — no urgent schedule decision.';
    if (stillOpenOverdue.length > 0) {
      const first = stillOpenOverdue[0];
      const workspace =
        first.workspace === 'ce'
          ? 'CE'
          : first.workspace === 'placement'
            ? 'DSA'
            : first.workspace === 'social'
              ? 'Social'
              : 'Schedule';
      nextDecision = `${workspace} overdue: ${first.title || first.code}. ${stillOpenOverdue.length} overdue in total.`;
    } else if (pendingRevision) {
      nextDecision = `Review and approve pending revision for ${pendingRevision.title || pendingRevision.code}.`;
    } else if (placementSection.verdict === 'behind_pace') {
      nextDecision = `Placement pace (${placementSection.recentPacePerWeek}/wk) is below required (${placementSection.requiredPacePerWeek}/wk).`;
    }

    const metricsPayload = {
      weekStart,
      asOfDate,
      privacy,
      planVersionNumber: currentVersion?.versionNumber ?? null,
      ce: ceSection,
      placement: placementSection,
      social: socialSection,
      overall: {
        usableSlackDays,
        stillOpenOverdue,
        completedLate,
        deliberatelyPostponedCount,
        nextDecision,
      },
    };

    const factsHash = this.hashObject(metricsPayload);

    const cacheKey = and(
      eq(weeklyReviews.asOfDate, asOfDate),
      eq(weeklyReviews.privacy, privacy),
      eq(weeklyReviews.factsHash, factsHash),
    );
    const getCached = async () => {
      const [row] = await this.database.db
        .select()
        .from(weeklyReviews)
        .where(cacheKey)
        .limit(1);
      return (
        row && {
          cached: true,
          id: row.id,
          calculatedAt: row.calculatedAt,
          proseStatus: row.proseStatus,
          proseBriefing: row.proseBriefing,
          ...metricsPayload,
        }
      );
    };
    const existing = await getCached();
    if (existing) return existing;

    // Check if there was a previous briefing to reference if prose is stale/refreshing
    const [lastBriefing] = await this.database.db
      .select()
      .from(weeklyReviews)
      .orderBy(desc(weeklyReviews.calculatedAt))
      .limit(1);

    const [inserted] = await this.database.db
      .insert(weeklyReviews)
      .values({
        weekStart,
        asOfDate,
        privacy,
        factsHash,
        metricsPayload: metricsPayload,
        proseBriefing: null,
        proseStatus: 'deterministic_only',
        calculatedAt: this.clock.now(),
      })
      .onConflictDoNothing({
        target: [
          weeklyReviews.asOfDate,
          weeklyReviews.privacy,
          weeklyReviews.factsHash,
        ],
      })
      .returning();

    if (!inserted) {
      const concurrent = await getCached();
      if (concurrent) return concurrent;
      throw new Error('Weekly review was removed during cache creation.');
    }

    return {
      cached: false,
      id: inserted.id,
      calculatedAt: inserted.calculatedAt,
      proseStatus: inserted.proseStatus,
      proseBriefing: inserted.proseBriefing,
      previousBriefing: lastBriefing
        ? {
            calculatedAt: lastBriefing.calculatedAt,
            proseBriefing: lastBriefing.proseBriefing,
          }
        : null,
      ...metricsPayload,
    };
  }

  private computeWeekStartMonday(asOfDate: string): string {
    const { year, month, day } = parseLocalDate(asOfDate);
    const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0=Sun..6=Sat
    const offsetFromMonday = (utcDay + 6) % 7;
    return addDays(asOfDate, -offsetFromMonday);
  }

  private hashObject(value: unknown): string {
    return crypto
      .createHash('sha256')
      .update(JSON.stringify(value))
      .digest('hex');
  }
}
