import { Injectable } from '@nestjs/common';
import { and, desc, eq, gte, isNull, lte } from 'drizzle-orm';
import { CeService } from '../ce/ce.service';
import { DatabaseService } from '../database/database.service';
import {
  ceChapters,
  ceRevisions,
  ceSessions,
  dsaAttempts,
  hagenProposals,
  milestones,
  people,
  socialPlans,
} from '../database/schema';
import { PlacementService } from '../placement/placement.service';
import {
  addDays,
  compareDates,
  parseLocalDate,
  type LocalDate,
} from '../planning/date-utils';
import {
  PlanningRepository,
  type PlanSnapshotData,
} from '../planning/planning.repository';
import { PlanningService } from '../planning/planning.service';
import {
  computeSchedule,
  type DayPurpose,
  type MilestonePolicy,
  type MilestoneStatus,
  type SchedulerOutput,
} from '../planning/scheduler';
import { SocialService } from '../social/social.service';
import { WeeklyReviewService } from '../weekly-review/weekly-review.service';
import {
  classifyHagenIntentDeterministic,
  type HagenIntentKind,
} from './hagen-intent';
import { HagenMemoryService } from './hagen-memory.service';

export interface HagenOptionSummary {
  optionId: string;
  label: string;
  kind: 'apply_schedule' | 'keep_current';
  datesFreed: LocalDate[];
  bufferDaysConsumed: number;
  remainingBufferDays: number;
  protectedConflicts: string[];
  movedMilestones: Array<{
    code: string;
    fromStart: LocalDate;
    fromDue: LocalDate;
    toStart: LocalDate;
    toDue: LocalDate;
  }>;
  schedulerOutput?: SchedulerOutput;
}

export interface EvaluatedHagenContext {
  intent: HagenIntentKind;
  targetDates: LocalDate[];
  dateRange: { from: LocalDate; to: LocalDate } | null;
  basePlanVersionId: string | null;
  factRevision: string | null;
  needsClarification: boolean;
  clarificationQuestion: string | null;
  alreadyFree: boolean;
  missingPlan: boolean;
  readOnlySimulation: boolean;
  singleOptionReason: string | null;
  deterministicSummary: string | null;
  deterministicRecommendation: string | null;
  undoAction: Record<string, unknown> | null;
  selectedOptionPreview: {
    proposalId: string;
    optionId: string;
    label: string;
    recalculated: boolean;
    requiresApproval: boolean;
    movedMilestones: HagenOptionSummary['movedMilestones'];
    datesFreed: LocalDate[];
  } | null;
  chapterId: string | null;
  options: HagenOptionSummary[];
  compactContext: Record<string, unknown>;
  contextRefs: Record<string, unknown>;
}

const WEEKDAY_NAMES: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

@Injectable()
export class HagenContextService {
  constructor(
    private readonly database: DatabaseService,
    private readonly planningRepo: PlanningRepository,
    private readonly planningService: PlanningService,
    private readonly memoryService: HagenMemoryService,
    private readonly weeklyReviewService: WeeklyReviewService,
    private readonly ceService: CeService,
    private readonly placementService: PlacementService,
    private readonly socialService: SocialService,
  ) {}

  resolveTargetDatesFromText(
    text: string,
    asOfDate: LocalDate,
    inheritedDates: LocalDate[] = [],
  ): LocalDate[] {
    const dates = new Set<LocalDate>(inheritedDates);

    const isoMatches = text.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [];
    for (const d of isoMatches) {
      try {
        parseLocalDate(d);
        dates.add(d);
      } catch {
        // ignore invalid dates
      }
    }

    const lower = text.toLowerCase();
    for (const [name, targetDay] of Object.entries(WEEKDAY_NAMES)) {
      if (lower.includes(name)) {
        const { year, month, day } = parseLocalDate(asOfDate);
        const currentDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
        const delta = (targetDay - currentDay + 7) % 7;
        dates.add(addDays(asOfDate, delta));
      }
    }

    return [...dates].sort(compareDates);
  }

  async prepareAndEvaluateFreeText(params: {
    originalRequest: string;
    asOfDate: LocalDate;
    inheritedDates?: LocalDate[];
    inheritedChapterId?: string | null;
    inheritedProposalId?: string | null;
    explicitDates?: LocalDate[];
  }): Promise<EvaluatedHagenContext> {
    const activePeople = await this.database.db
      .select({ id: people.id, name: people.name })
      .from(people)
      .where(isNull(people.archivedAt));

    const pendingProps = await this.database.db
      .select()
      .from(hagenProposals)
      .where(eq(hagenProposals.status, 'pending'))
      .orderBy(desc(hagenProposals.createdAt))
      .limit(1);

    const interpreted = classifyHagenIntentDeterministic({
      text: params.originalRequest,
      asOfDate: params.asOfDate,
      inheritedDates: params.inheritedDates,
      hasPendingProposal:
        Boolean(params.inheritedProposalId) || pendingProps.length > 0,
      knownPersonNames: activePeople.map((p) => p.name),
    });

    // If caller passed explicit targetDates (API override), honor them for schedule intents
    if (
      params.explicitDates &&
      params.explicitDates.length > 0 &&
      (interpreted.intent === 'free_day' ||
        interpreted.intent === 'simulate_skip' ||
        interpreted.intent === 'clarify_ambiguous')
    ) {
      interpreted.intent =
        interpreted.intent === 'simulate_skip' ? 'simulate_skip' : 'free_day';
      interpreted.targetDates = [
        ...new Set([...(params.inheritedDates ?? []), ...params.explicitDates]),
      ].sort(compareDates);
    }

    const [memories, postponementCount] = await Promise.all([
      this.memoryService.listActiveMemories(),
      this.memoryService.getPostponementCountFromEvents(),
    ]);

    const memorySummary = memories.map((m) => ({
      kind: m.kind,
      scope: m.scope,
      content: m.content,
    }));

    switch (interpreted.intent) {
      case 'weekly_review_past':
      case 'weekly_review_current':
        return this.evaluateWeeklyReviewIntent(
          interpreted.intent,
          interpreted.dateRange!,
          params.asOfDate,
          memorySummary,
          memories.map((m) => m.id),
        );

      case 'date_completions':
        return this.evaluateDateCompletionsIntent(
          interpreted.targetDates,
          params.asOfDate,
          memorySummary,
        );

      case 'readiness_check':
        return this.evaluateReadinessIntent(
          interpreted.examQuery ?? 'ssc_je',
          params.asOfDate,
          memorySummary,
        );

      case 'log_completion':
        return this.evaluateLogCompletionIntent({
          originalRequest: params.originalRequest,
          asOfDate: params.asOfDate,
          targetDate: interpreted.targetDates[0] ?? params.asOfDate,
          chapterQuery: interpreted.chapterQuery,
          observationNote: interpreted.observationNote,
          inheritedChapterId: params.inheritedChapterId,
          memories: memorySummary,
        });

      case 'select_proposal_option':
        return this.evaluateSelectProposalOption({
          asOfDate: params.asOfDate,
          optionIndex: interpreted.optionIndex ?? 0,
          proposalId:
            params.inheritedProposalId ?? pendingProps[0]?.id ?? null,
          memories: memorySummary,
        });

      case 'social_person_query':
        return this.evaluateSocialPersonQuery({
          personName: interpreted.personQuery,
          activePeople,
          asOfDate: params.asOfDate,
        });

      case 'clarify_ambiguous':
        return {
          intent: 'clarify_ambiguous',
          targetDates: [],
          dateRange: null,
          basePlanVersionId: null,
          factRevision: null,
          needsClarification: true,
          clarificationQuestion:
            'Which specific date or weekday are you asking about, or would you like a weekly summary or schedule change?',
          alreadyFree: false,
          missingPlan: false,
          readOnlySimulation: false,
          singleOptionReason: null,
          deterministicSummary: null,
          deterministicRecommendation: null,
          undoAction: null,
          selectedOptionPreview: null,
          chapterId: null,
          options: [],
          compactContext: { asOfDate: params.asOfDate, intent: 'clarify_ambiguous' },
          contextRefs: { asOfDate: params.asOfDate },
        };

      case 'simulate_skip':
      case 'free_day':
      default:
        return this.evaluateScheduleChangeIntent({
          intent:
            interpreted.intent === 'simulate_skip'
              ? 'simulate_skip'
              : 'free_day',
          targetDates: interpreted.targetDates,
          asOfDate: params.asOfDate,
          postponementCount,
          memories,
          memorySummary,
          readOnlySimulation: interpreted.intent === 'simulate_skip',
        });
    }
  }

  private async evaluateWeeklyReviewIntent(
    intent: 'weekly_review_past' | 'weekly_review_current',
    range: { from: LocalDate; to: LocalDate },
    asOfDate: LocalDate,
    memories: Array<{ kind: string; scope: string; content: string }>,
    memoryIds: string[],
  ): Promise<EvaluatedHagenContext> {
    const [review, chaptersCompleted, sessionsInRange, attemptsInRange, plansInRange] =
      await Promise.all([
        this.weeklyReviewService.getWeeklyBriefing({ privacy: false }),
        this.database.db
          .select({
            id: ceChapters.id,
            code: ceChapters.code,
            title: ceChapters.title,
            firstPassCompletedOn: ceChapters.firstPassCompletedOn,
          })
          .from(ceChapters)
          .where(
            and(
              gte(ceChapters.firstPassCompletedOn, range.from),
              lte(ceChapters.firstPassCompletedOn, range.to),
            ),
          ),
        this.database.db
          .select({ id: ceSessions.id, actualDate: ceSessions.actualDate })
          .from(ceSessions)
          .where(
            and(
              gte(ceSessions.actualDate, range.from),
              lte(ceSessions.actualDate, range.to),
            ),
          ),
        this.database.db
          .select({
            id: dsaAttempts.id,
            actualDate: dsaAttempts.actualDate,
            outcome: dsaAttempts.outcome,
          })
          .from(dsaAttempts)
          .where(
            and(
              gte(dsaAttempts.actualDate, range.from),
              lte(dsaAttempts.actualDate, range.to),
            ),
          ),
        this.database.db
          .select({
            id: socialPlans.id,
            kind: socialPlans.kind,
            state: socialPlans.state,
            scheduledDate: socialPlans.scheduledDate,
          })
          .from(socialPlans)
          .where(
            and(
              gte(socialPlans.scheduledDate, range.from),
              lte(socialPlans.scheduledDate, range.to),
            ),
          ),
      ]);

    const solvedAttempts = attemptsInRange.filter(
      (a) =>
        a.outcome === 'solved_independently' ||
        a.outcome === 'solved_with_help',
    ).length;

    // Strictly aggregated facts + calendar commitments only (NO social_entries)
    const compactContext = {
      intent,
      asOfDate,
      weekRange: range,
      isCompletedPastWeek: intent === 'weekly_review_past',
      ce: {
        verdict: review.ce.verdict,
        chaptersCompletedInRange: chaptersCompleted.map((c) => c.code),
        studySessionsInRange: sessionsInRange.length,
        overallChapterProgress: review.ce.chapterProgress,
        forecastSyllabusFinish: review.ce.forecastSyllabusFinish,
        protectedTargetDate: review.ce.protectedTargetDate,
        revisionRunwayDays: review.ce.revisionRunwayDays,
      },
      placement: {
        verdict: review.placement.verdict,
        solvesInRange: solvedAttempts,
        attemptsInRange: attemptsInRange.length,
        uniqueSolvedTotal: review.placement.uniqueSolvedCount,
        totalProblems: review.placement.totalProblems,
        forecastStatus: review.placement.forecastStatus,
        estimatedFinishDate: review.placement.estimatedFinishDate,
      },
      social: {
        verdict: review.social.verdict,
        confirmedPlansInRange: plansInRange.filter(
          (p) => p.kind === 'confirmed' && p.state !== 'cancelled',
        ).length,
        openPromisesCount: review.social.openPromisesCount,
      },
      usableSlackDays: review.overall.usableSlackDays,
      nextDecision: review.overall.nextDecision,
      memories,
    };

    return {
      intent,
      targetDates: [],
      dateRange: range,
      basePlanVersionId: null,
      factRevision: null,
      needsClarification: false,
      clarificationQuestion: null,
      alreadyFree: false,
      missingPlan: false,
      readOnlySimulation: false,
      singleOptionReason: null,
      deterministicSummary: null,
      deterministicRecommendation: null,
      undoAction: null,
      selectedOptionPreview: null,
      chapterId: null,
      options: [],
      compactContext,
      contextRefs: { range, memoryIds },
    };
  }

  private async evaluateDateCompletionsIntent(
    targetDates: LocalDate[],
    asOfDate: LocalDate,
    memories: Array<{ kind: string; scope: string; content: string }>,
  ): Promise<EvaluatedHagenContext> {
    if (targetDates.length === 0) {
      return {
        intent: 'date_completions',
        targetDates: [],
        dateRange: null,
        basePlanVersionId: null,
        factRevision: null,
        needsClarification: true,
        clarificationQuestion:
          'Which date would you like me to check completions for?',
        alreadyFree: false,
        missingPlan: false,
        readOnlySimulation: false,
        singleOptionReason: null,
        deterministicSummary: null,
        deterministicRecommendation: null,
        undoAction: null,
        selectedOptionPreview: null,
        chapterId: null,
        options: [],
        compactContext: { asOfDate, intent: 'date_completions' },
        contextRefs: {},
      };
    }

    const targetDate = targetDates[0];
    const [completedMilestones, completedChapters, completedRevisions, daySessions, dayAttempts] =
      await Promise.all([
        this.database.db
          .select({ code: milestones.code, title: milestones.title })
          .from(milestones)
          .where(eq(milestones.completedOn, targetDate)),
        this.database.db
          .select({ code: ceChapters.code, title: ceChapters.title })
          .from(ceChapters)
          .where(eq(ceChapters.firstPassCompletedOn, targetDate)),
        this.database.db
          .select({
            id: ceRevisions.id,
            chapterId: ceRevisions.chapterId,
            revisionNumber: ceRevisions.revisionNumber,
          })
          .from(ceRevisions)
          .where(eq(ceRevisions.completedOn, targetDate)),
        this.database.db
          .select({ id: ceSessions.id, note: ceSessions.note })
          .from(ceSessions)
          .where(eq(ceSessions.actualDate, targetDate)),
        this.database.db
          .select({ id: dsaAttempts.id, outcome: dsaAttempts.outcome })
          .from(dsaAttempts)
          .where(eq(dsaAttempts.actualDate, targetDate)),
      ]);

    return {
      intent: 'date_completions',
      targetDates: [targetDate],
      dateRange: null,
      basePlanVersionId: null,
      factRevision: null,
      needsClarification: false,
      clarificationQuestion: null,
      alreadyFree: false,
      missingPlan: false,
      readOnlySimulation: false,
      singleOptionReason: null,
      deterministicSummary: null,
      deterministicRecommendation: null,
      undoAction: null,
      selectedOptionPreview: null,
      chapterId: null,
      options: [],
      compactContext: {
        intent: 'date_completions',
        asOfDate,
        targetDate,
        completedMilestones,
        completedChapters,
        completedRevisionsCount: completedRevisions.length,
        ceStudySessionsLogged: daySessions.length,
        dsaAttemptsLogged: dayAttempts.length,
        memories,
      },
      contextRefs: { targetDate },
    };
  }

  private async evaluateReadinessIntent(
    examQuery: 'ssc_je' | 'gate_psu' | 'ese',
    asOfDate: LocalDate,
    memories: Array<{ kind: string; scope: string; content: string }>,
  ): Promise<EvaluatedHagenContext> {
    const [readiness, chapters] = await Promise.all([
      this.ceService.getReadinessLevels(),
      this.ceService.listChapters(),
    ]);

    return {
      intent: 'readiness_check',
      targetDates: [],
      dateRange: null,
      basePlanVersionId: null,
      factRevision: null,
      needsClarification: false,
      clarificationQuestion: null,
      alreadyFree: false,
      missingPlan: false,
      readOnlySimulation: false,
      singleOptionReason: null,
      deterministicSummary: null,
      deterministicRecommendation: null,
      undoAction: null,
      selectedOptionPreview: null,
      chapterId: null,
      options: [],
      compactContext: {
        intent: 'readiness_check',
        asOfDate,
        examQuery,
        readinessLevels: readiness.levels,
        totalChapters: chapters.length,
        completedFirstPassChapters: chapters.filter(
          (c) => c.firstPassCompletedOn != null,
        ).length,
        memories,
      },
      contextRefs: { examQuery },
    };
  }

  private async evaluateLogCompletionIntent(params: {
    originalRequest: string;
    asOfDate: LocalDate;
    targetDate: LocalDate;
    chapterQuery: string | null;
    observationNote: string | null;
    inheritedChapterId?: string | null;
    memories: Array<{ kind: string; scope: string; content: string }>;
  }): Promise<EvaluatedHagenContext> {
    const allChapters = await this.ceService.listChapters();
    const query = params.chapterQuery?.toLowerCase().trim() ?? '';

    let matches = params.inheritedChapterId
      ? allChapters.filter((c) => c.id === params.inheritedChapterId)
      : [];

    if (matches.length === 0 && query) {
      const titleOrCodeMatches = allChapters.filter(
        (c) =>
          c.code.toLowerCase() === query ||
          c.title.toLowerCase() === query ||
          c.title.toLowerCase().includes(query) ||
          query.includes(c.title.toLowerCase()),
      );
      matches =
        titleOrCodeMatches.length > 0
          ? titleOrCodeMatches
          : allChapters.filter(
              (c) =>
                c.subject.toLowerCase().includes(query) ||
                query.includes(c.subject.toLowerCase()),
            );
    }

    if (matches.length === 0) {
      return {
        intent: 'log_completion',
        targetDates: [params.targetDate],
        dateRange: null,
        basePlanVersionId: null,
        factRevision: null,
        needsClarification: true,
        clarificationQuestion:
          allChapters.length > 0
            ? `Which chapter did you finish on ${params.targetDate}? (${allChapters.map((c) => `${c.code}: ${c.title}`).join('; ')})`
            : 'No CE chapters are configured yet. Add a CE chapter first before logging completion.',
        alreadyFree: false,
        missingPlan: false,
        readOnlySimulation: false,
        singleOptionReason: null,
        deterministicSummary: null,
        deterministicRecommendation: null,
        undoAction: null,
        selectedOptionPreview: null,
        chapterId: null,
        options: [],
        compactContext: { intent: 'log_completion', asOfDate: params.asOfDate },
        contextRefs: {},
      };
    }

    if (matches.length > 1) {
      return {
        intent: 'log_completion',
        targetDates: [params.targetDate],
        dateRange: null,
        basePlanVersionId: null,
        factRevision: null,
        needsClarification: true,
        clarificationQuestion: `Multiple chapters match "${params.chapterQuery}": ${matches.map((c) => `${c.code} (${c.title})`).join(' or ')}. Which one did you finish?`,
        alreadyFree: false,
        missingPlan: false,
        readOnlySimulation: false,
        singleOptionReason: null,
        deterministicSummary: null,
        deterministicRecommendation: null,
        undoAction: null,
        selectedOptionPreview: null,
        chapterId: null,
        options: [],
        compactContext: {
          intent: 'log_completion',
          asOfDate: params.asOfDate,
          matchingChapters: matches.map((c) => ({
            id: c.id,
            code: c.code,
            title: c.title,
          })),
        },
        contextRefs: {},
      };
    }

    const chapter = matches[0];
    const previousFirstPassCompletedOn = chapter.firstPassCompletedOn;
    const previousMilestoneStatus = chapter.milestoneId
      ? (
          await this.database.db
            .select({ status: milestones.status, completedOn: milestones.completedOn })
            .from(milestones)
            .where(eq(milestones.id, chapter.milestoneId))
            .limit(1)
        )[0]
      : null;

    // Record completion factually once (only if not already completed)
    let recordedCompletion = false;
    if (!chapter.firstPassCompletedOn) {
      await this.database.db
        .update(ceChapters)
        .set({
          firstPassCompletedOn: params.targetDate,
          updatedAt: new Date(),
        })
        .where(eq(ceChapters.id, chapter.id));

      if (chapter.milestoneId) {
        await this.database.db.transaction((tx) =>
          this.planningService.applyMilestoneProgressInTx(tx, {
            milestoneCode: chapter.code,
            kind: 'completion',
            actualDate: params.targetDate,
            unitsDelta: 0,
            completed: true,
            note:
              params.observationNote ?? `Logged via Hagen on ${params.targetDate}`,
            clientRequestId: `hagen-log-complete:${chapter.id}:${params.targetDate}`,
          }),
        );
      }
      recordedCompletion = true;
    }

    let savedMemoryId: string | null = null;
    if (params.observationNote) {
      const mem = await this.memoryService.recordMemory({
        kind: 'observation',
        scope: 'ce',
        key: `chapter-note:${chapter.code}:${params.targetDate}`,
        content: params.observationNote,
        evidenceRefs: [
          { type: 'ce_chapter', id: chapter.id, detail: chapter.code },
        ],
        confirmationStatus: 'confirmed',
      });
      savedMemoryId = mem.id;
    }

    const undoAction = recordedCompletion
      ? {
          type: 'undo_ce_chapter_completion',
          chapterId: chapter.id,
          chapterCode: chapter.code,
          previousFirstPassCompletedOn,
          milestoneId: chapter.milestoneId,
          previousMilestoneStatus: previousMilestoneStatus?.status ?? 'pending',
          previousMilestoneCompletedOn:
            previousMilestoneStatus?.completedOn ?? null,
          savedMemoryId,
        }
      : null;

    return {
      intent: 'log_completion',
      targetDates: [params.targetDate],
      dateRange: null,
      basePlanVersionId: null,
      factRevision: null,
      needsClarification: false,
      clarificationQuestion: null,
      alreadyFree: false,
      missingPlan: false,
      readOnlySimulation: false,
      singleOptionReason: null,
      deterministicSummary: null,
      deterministicRecommendation: null,
      undoAction,
      selectedOptionPreview: null,
      chapterId: chapter.id,
      options: [],
      compactContext: {
        intent: 'log_completion',
        asOfDate: params.asOfDate,
        chapter: {
          id: chapter.id,
          code: chapter.code,
          title: chapter.title,
          subject: chapter.subject,
          completedOn: params.targetDate,
          alreadyCompletedPreviously: !recordedCompletion,
        },
        observationSaved: params.observationNote,
        undoAvailable: Boolean(undoAction),
        memories: params.memories,
      },
      contextRefs: { chapterId: chapter.id, targetDate: params.targetDate },
    };
  }

  private async evaluateSelectProposalOption(params: {
    asOfDate: LocalDate;
    optionIndex: number;
    proposalId: string | null;
    memories: Array<{ kind: string; scope: string; content: string }>;
  }): Promise<EvaluatedHagenContext> {
    if (!params.proposalId) {
      return {
        intent: 'select_proposal_option',
        targetDates: [],
        dateRange: null,
        basePlanVersionId: null,
        factRevision: null,
        needsClarification: true,
        clarificationQuestion:
          'There is no pending schedule proposal in this conversation yet. Ask a scheduling question first (for example, "Can I keep Friday free?").',
        alreadyFree: false,
        missingPlan: false,
        readOnlySimulation: false,
        singleOptionReason: null,
        deterministicSummary: null,
        deterministicRecommendation: null,
        undoAction: null,
        selectedOptionPreview: null,
        chapterId: null,
        options: [],
        compactContext: { intent: 'select_proposal_option', asOfDate: params.asOfDate },
        contextRefs: {},
      };
    }

    const [proposal] = await this.database.db
      .select()
      .from(hagenProposals)
      .where(eq(hagenProposals.id, params.proposalId))
      .limit(1);

    if (!proposal) {
      return {
        intent: 'select_proposal_option',
        targetDates: [],
        dateRange: null,
        basePlanVersionId: null,
        factRevision: null,
        needsClarification: true,
        clarificationQuestion:
          'The referenced proposal could not be found. Please submit a new scheduling request.',
        alreadyFree: false,
        missingPlan: false,
        readOnlySimulation: false,
        singleOptionReason: null,
        deterministicSummary: null,
        deterministicRecommendation: null,
        undoAction: null,
        selectedOptionPreview: null,
        chapterId: null,
        options: [],
        compactContext: { intent: 'select_proposal_option', asOfDate: params.asOfDate },
        contextRefs: {},
      };
    }

    let options = proposal.options as unknown as HagenOptionSummary[];
    let recalculated = false;

    const currentVer = await this.planningRepo.findCurrentPlanVersion();
    const snap = currentVer
      ? await this.planningRepo.loadPlanSnapshot(currentVer)
      : null;
    const currentFactRev = snap
      ? this.planningService.computeFactRevision(snap)
      : null;

    if (
      currentFactRev &&
      proposal.factRevision &&
      currentFactRev !== proposal.factRevision
    ) {
      const datesFreed = options[0]?.datesFreed ?? [];
      if (datesFreed.length > 0 && snap) {
        const fresh = await this.evaluateScheduleChangeIntent({
          intent: 'free_day',
          targetDates: datesFreed,
          asOfDate: params.asOfDate,
          postponementCount: 0,
          memories: [],
          memorySummary: params.memories,
          readOnlySimulation: false,
        });
        options = fresh.options;
        recalculated = true;
      }
    }

    const chosen = options[params.optionIndex] ?? options[0];
    if (!chosen) {
      return {
        intent: 'select_proposal_option',
        targetDates: [],
        dateRange: null,
        basePlanVersionId: currentVer?.id ?? null,
        factRevision: currentFactRev,
        needsClarification: true,
        clarificationQuestion:
          'That option index is not available on the current proposal.',
        alreadyFree: false,
        missingPlan: false,
        readOnlySimulation: false,
        singleOptionReason: null,
        deterministicSummary: null,
        deterministicRecommendation: null,
        undoAction: null,
        selectedOptionPreview: null,
        chapterId: null,
        options: [],
        compactContext: { intent: 'select_proposal_option', asOfDate: params.asOfDate },
        contextRefs: {},
      };
    }

    return {
      intent: 'select_proposal_option',
      targetDates: chosen.datesFreed,
      dateRange: null,
      basePlanVersionId: currentVer?.id ?? null,
      factRevision: currentFactRev,
      needsClarification: false,
      clarificationQuestion: null,
      alreadyFree: false,
      missingPlan: false,
      readOnlySimulation: false,
      singleOptionReason: null,
      deterministicSummary: null,
      deterministicRecommendation: null,
      undoAction: null,
      selectedOptionPreview: {
        proposalId: proposal.id,
        optionId: chosen.optionId,
        label: chosen.label,
        recalculated,
        requiresApproval: true,
        movedMilestones: chosen.movedMilestones,
        datesFreed: chosen.datesFreed,
      },
      chapterId: null,
      options,
      compactContext: {
        intent: 'select_proposal_option',
        asOfDate: params.asOfDate,
        selectedOption: {
          optionId: chosen.optionId,
          label: chosen.label,
          kind: chosen.kind,
          datesFreed: chosen.datesFreed,
          movedMilestones: chosen.movedMilestones,
          remainingBufferDays: chosen.remainingBufferDays,
        },
        recalculatedDueToStaleFacts: recalculated,
        requiresExplicitOwnerApproval: true,
        memories: params.memories,
      },
      contextRefs: { proposalId: proposal.id, optionId: chosen.optionId },
    };
  }

  private async evaluateSocialPersonQuery(params: {
    personName: string | null;
    activePeople: Array<{ id: string; name: string }>;
    asOfDate: LocalDate;
  }): Promise<EvaluatedHagenContext> {
    const match = params.activePeople.find(
      (p) => p.name.toLowerCase() === params.personName?.toLowerCase(),
    );
    if (!match) {
      return {
        intent: 'social_person_query',
        targetDates: [],
        dateRange: null,
        basePlanVersionId: null,
        factRevision: null,
        needsClarification: true,
        clarificationQuestion: 'Which person would you like to check on?',
        alreadyFree: false,
        missingPlan: false,
        readOnlySimulation: false,
        singleOptionReason: null,
        deterministicSummary: null,
        deterministicRecommendation: null,
        undoAction: null,
        selectedOptionPreview: null,
        chapterId: null,
        options: [],
        compactContext: { intent: 'social_person_query', asOfDate: params.asOfDate },
        contextRefs: {},
      };
    }

    const detail = await this.socialService.getPersonDetail(match.id);
    return {
      intent: 'social_person_query',
      targetDates: [],
      dateRange: null,
      basePlanVersionId: null,
      factRevision: null,
      needsClarification: false,
      clarificationQuestion: null,
      alreadyFree: false,
      missingPlan: false,
      readOnlySimulation: false,
      singleOptionReason: null,
      deterministicSummary: null,
      deterministicRecommendation: null,
      undoAction: null,
      selectedOptionPreview: null,
      chapterId: null,
      options: [],
      compactContext: {
        intent: 'social_person_query',
        asOfDate: params.asOfDate,
        person: {
          name: detail.person.name,
          stage: detail.person.stage,
          rating: detail.person.rating,
        },
        openPlans: detail.plans.filter((p) => p.state === 'open'),
        recentEntries: detail.entries.slice(0, 5),
      },
      contextRefs: { personId: match.id },
    };
  }

  private async evaluateScheduleChangeIntent(params: {
    intent: 'free_day' | 'simulate_skip';
    targetDates: LocalDate[];
    asOfDate: LocalDate;
    postponementCount: number;
    memories: Array<{ id: string; kind: string; scope: string; content: string }>;
    memorySummary: Array<{ kind: string; scope: string; content: string }>;
    readOnlySimulation: boolean;
  }): Promise<EvaluatedHagenContext> {
    const currentVersion = await this.planningRepo.findCurrentPlanVersion();
    const snapshot = currentVersion
      ? await this.planningRepo.loadPlanSnapshot(currentVersion)
      : null;

    const needsClarification = params.targetDates.length === 0;
    if (needsClarification) {
      return {
        intent: params.intent,
        targetDates: [],
        dateRange: null,
        basePlanVersionId: currentVersion?.id ?? null,
        factRevision: null,
        needsClarification: true,
        clarificationQuestion:
          'Which date or weekday would you like to keep free?',
        alreadyFree: false,
        missingPlan: false,
        readOnlySimulation: params.readOnlySimulation,
        singleOptionReason: null,
        deterministicSummary: null,
        deterministicRecommendation: null,
        undoAction: null,
        selectedOptionPreview: null,
        chapterId: null,
        options: [],
        compactContext: {
          asOfDate: params.asOfDate,
          intent: params.intent,
          memories: params.memorySummary,
        },
        contextRefs: { targetDates: [] },
      };
    }

    // Missing Base Plan guard: NEVER report "You're free" when no plan exists
    if (!snapshot) {
      return {
        intent: params.intent,
        targetDates: params.targetDates,
        dateRange: null,
        basePlanVersionId: null,
        factRevision: null,
        needsClarification: false,
        clarificationQuestion: null,
        alreadyFree: false,
        missingPlan: true,
        readOnlySimulation: params.readOnlySimulation,
        singleOptionReason: null,
        deterministicSummary: "I don't have a plan for that date yet.",
        deterministicRecommendation:
          'Create a Base Plan first so Hagen can compute schedule options.',
        undoAction: null,
        selectedOptionPreview: null,
        chapterId: null,
        options: [],
        compactContext: {
          asOfDate: params.asOfDate,
          intent: params.intent,
          targetDates: params.targetDates,
          planAvailable: false,
          memories: params.memorySummary,
        },
        contextRefs: { planVersionId: null, targetDates: params.targetDates },
      };
    }

    const factRevision = this.planningService.computeFactRevision(snapshot);
    const schedByMilestoneId = new Map(
      snapshot.schedules.map((s) => [s.milestoneId, s]),
    );
    const affectedMilestones = snapshot.milestones.filter((m) => {
      const s = schedByMilestoneId.get(m.id);
      if (!s) return false;
      return params.targetDates.some((d) => (s.allocatedDays?.[d] ?? 0) > 0);
    });

    const alreadyFree = affectedMilestones.length === 0;
    const options: HagenOptionSummary[] = [];
    let singleOptionReason: string | null = null;

    if (!alreadyFree) {
      const freeSet = new Set(params.targetDates);
      const baseInput = {
        mode: 'forecast' as const,
        goals: snapshot.goals.map((g) => ({
          id: g.id,
          title: g.title,
          targetDate: g.targetDate,
          isProtected: g.isProtected,
        })),
        milestones: snapshot.milestones
          .filter((m) => schedByMilestoneId.has(m.id))
          .map((m) => {
            const s = schedByMilestoneId.get(m.id)!;
            return {
              id: m.id,
              code: m.code,
              title: m.title,
              goalId: m.goalId,
              kind: m.kind,
              status: m.status as MilestoneStatus,
              completedOn: m.completedOn,
              startDate: s.startDate,
              dueDate: s.dueDate,
              originalEstimateDays: Number(s.originalEstimateDays),
              remainingEstimateDays: Number(s.remainingEstimateDays),
              policy: s.policy as MilestonePolicy,
              allocatedDays: s.allocatedDays ?? {},
            };
          }),
        dependencies: snapshot.dependencies.map((d) => ({
          predecessorId: d.predecessorId,
          successorId: d.successorId,
        })),
        capacities: snapshot.capacities.map((c) => ({
          date: c.date,
          capacityUnits: freeSet.has(c.date) ? 0 : Number(c.capacityUnits),
          purpose: freeSet.has(c.date)
            ? ('unavailable' as DayPurpose)
            : (c.purpose as DayPurpose),
        })),
      };

      const output = computeSchedule(baseInput);
      const movedMilestones = output.milestones
        .filter((m) => {
          const prev = schedByMilestoneId.get(m.milestoneId);
          return (
            prev &&
            (prev.startDate !== m.startDate || prev.dueDate !== m.dueDate)
          );
        })
        .map((m) => {
          const prev = schedByMilestoneId.get(m.milestoneId)!;
          return {
            code: m.code,
            fromStart: prev.startDate,
            fromDue: prev.dueDate,
            toStart: m.startDate,
            toDue: m.dueDate,
          };
        });

      if (output.ok) {
        options.push({
          optionId: 'opt_free_days',
          label: `Keep ${params.targetDates.join(', ')} free and shift affected work`,
          kind: 'apply_schedule',
          datesFreed: params.targetDates,
          bufferDaysConsumed: output.bufferDaysConsumed,
          remainingBufferDays: output.remainingBufferDays,
          protectedConflicts: output.conflicts.map((c) => c.message),
          movedMilestones,
          schedulerOutput: output,
        });
        singleOptionReason =
          output.remainingBufferDays === 0
            ? 'Only one feasible reschedule exists without breaking protected commitments because remaining buffer is 0 days.'
            : 'Only one distinct feasible reschedule exists within the current study-day capacity.';
      }

      options.push({
        optionId: 'opt_keep_current',
        label: 'Keep current plan unchanged',
        kind: 'keep_current',
        datesFreed: [],
        bufferDaysConsumed: 0,
        remainingBufferDays: output.remainingBufferDays,
        protectedConflicts: output.conflicts.map((c) => c.message),
        movedMilestones: [],
      });
    }

    const compactContext = this.buildCompactScheduleContext(
      snapshot,
      params.asOfDate,
      params.targetDates,
      alreadyFree,
      options,
      params.postponementCount,
      params.memorySummary,
    );

    return {
      intent: params.intent,
      targetDates: params.targetDates,
      dateRange: null,
      basePlanVersionId: currentVersion!.id,
      factRevision,
      needsClarification: false,
      clarificationQuestion: null,
      alreadyFree,
      missingPlan: false,
      readOnlySimulation: params.readOnlySimulation,
      singleOptionReason,
      deterministicSummary: null,
      deterministicRecommendation: null,
      undoAction: null,
      selectedOptionPreview: null,
      chapterId: null,
      options,
      compactContext,
      contextRefs: {
        planVersionId: currentVersion!.id,
        milestoneCodes: affectedMilestones.map((m) => m.code),
        memoryIds: params.memories.map((m) => m.id),
        targetDates: params.targetDates,
      },
    };
  }

  private buildCompactScheduleContext(
    snapshot: PlanSnapshotData,
    asOfDate: LocalDate,
    targetDates: LocalDate[],
    alreadyFree: boolean,
    options: HagenOptionSummary[],
    postponementCount: number,
    memories: Array<{ kind: string; scope: string; content: string }>,
  ): Record<string, unknown> {
    const schedByMilestoneId = new Map(
      snapshot.schedules.map((s) => [s.milestoneId, s]),
    );
    return {
      asOfDate,
      planVersionNumber: snapshot.version.versionNumber,
      targetDates,
      alreadyFree,
      protectedGoals: snapshot.goals
        .filter((g) => g.isProtected)
        .map((g) => ({
          workspace: g.workspace,
          title: g.title,
          targetDate: g.targetDate,
        })),
      affectedWindowMilestones: snapshot.milestones
        .filter((m) => schedByMilestoneId.has(m.id))
        .map((m) => {
          const s = schedByMilestoneId.get(m.id)!;
          return {
            code: m.code,
            startDate: s.startDate,
            dueDate: s.dueDate,
            policy: s.policy,
          };
        }),
      options: options.map((o) => ({
        optionId: o.optionId,
        label: o.label,
        bufferDaysConsumed: o.bufferDaysConsumed,
        remainingBufferDays: o.remainingBufferDays,
        movedMilestones: o.movedMilestones,
        protectedConflicts: o.protectedConflicts,
      })),
      postponementCount,
      memories,
    };
  }
}
