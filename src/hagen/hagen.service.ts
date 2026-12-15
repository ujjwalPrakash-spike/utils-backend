import {
  BadRequestException,
  ConflictException,
  Inject,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import * as crypto from 'node:crypto';
import { z } from 'zod';
import { and, asc, desc, eq, gt, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { ClockService } from '../common/clock.service';
import { AppConfigService } from '../config/app-config.service';
import { DatabaseService } from '../database/database.service';
import {
  ceRevisions,
  dsaAttempts,
  dsaProblems,
  dsaSheets,
  hagenMemory,
  hagenProposals,
  hagenRuns,
  planVersions,
  scheduleProposals,
  type HagenRunRecord,
} from '../database/schema';
import {
  PlanningRepository,
  type PlanSnapshotData,
} from '../planning/planning.repository';
import { PlanningService } from '../planning/planning.service';
import { toHalfUnits } from '../planning/date-utils';
import {
  canonicalSolveDates,
  curriculum,
  curriculumRank,
  problemKey,
} from '../placement/placement-curriculum';
import { PlacementService } from '../placement/placement.service';
import { describePlacementCadence } from '../planning/placement-cadence';
import { studyCapacity } from '../planning/study-capacity';
import { usableBufferDays } from '../planning/usable-buffer';
import {
  GEMINI_ADAPTER,
  GeminiAdapterError,
  type GeminiAdapter,
} from './gemini.adapter';
import type { HagenOptionSummary } from './hagen-proposal';
import {
  boundedJson,
  latestProposal,
  runHagenAgent,
  type AgentCheckpoint,
  type AgentExchange,
} from './hagen.graph';
import { HagenTools } from './hagen-tools';
import type {
  ApproveHagenProposalInput,
  CreateHagenRunInput,
} from './hagen.schemas';

const queueLock = sql`SELECT pg_advisory_xact_lock(hashtext('dockstation.hagen.queue'))`;

const schedulePreviewSchema = z.object({
  label: z.string().optional(),
  target: z.string().nullable().optional(),
  oldFinish: z.string().nullable().optional(),
  approvedDeadline: z.string().nullable().optional(),
  newFinish: z.string().nullable().optional(),
  daysGained: z.number().optional(),
  remainingBufferDays: z.number().nullable().optional(),
  bufferDaysConsumed: z.number().optional(),
  feasible: z.boolean().optional(),
  chapterBlockers: z.array(z.string()).optional(),
  conflicts: z.array(z.string()).default([]),
  movedMilestones: z
    .array(
      z.object({
        code: z.string(),
        title: z.string().optional(),
        fromDue: z.string(),
        toDue: z.string(),
      }),
    )
    .default([]),
});
const schedulePreviewTools = new Set([
  'simulate_schedule',
  'accelerate_ce',
  'free_dates',
  'reorder_chapters',
  'reschedule_chapter',
  'reschedule_milestones',
  'swap_chapters',
  'schedule_placement_cadence',
]);

function visibleProposalOption(value: Record<string, unknown>) {
  const {
    schedulerOutput,
    chapterScope,
    bulkScope,
    placementCadence,
    ...visible
  } = value;
  const cadence = placementCadence as HagenOptionSummary['placementCadence'];
  return cadence
    ? {
        ...visible,
        placementDays: cadence.days,
        capacityIncreases: cadence.capacityIncreases,
      }
    : visible;
}

type StoredProposal = typeof hagenProposals.$inferSelect;

@Injectable()
export class HagenService implements OnModuleInit, OnModuleDestroy {
  private readonly workerId = `worker-${crypto.randomUUID().slice(0, 8)}`;
  private pollTimer: NodeJS.Timeout | null = null;
  private activeCount = 0;
  private readonly maxConcurrency = 1;
  private readonly maxRetryAttempts = 5;

  constructor(
    private readonly database: DatabaseService,
    private readonly planningRepo: PlanningRepository,
    private readonly planningService: PlanningService,
    private readonly tools: HagenTools,
    private readonly placement: PlacementService,
    private readonly config: AppConfigService,
    private readonly clock: ClockService,
    @Inject(GEMINI_ADAPTER) private readonly geminiAdapter: GeminiAdapter,
  ) {}

  onModuleInit(): void {
    if (this.config.nodeEnv !== 'test') {
      this.pollTimer = setInterval(() => {
        void this.tickWorker();
      }, 1000);
    }
  }

  onModuleDestroy(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async createRun(input: CreateHagenRunInput) {
    const cooldown = await this.getProviderCooldown(this.clock.now());
    if (cooldown) {
      const [existing] = input.clientRequestId
        ? await this.database.db
            .select()
            .from(hagenRuns)
            .where(eq(hagenRuns.clientRequestId, input.clientRequestId))
            .limit(1)
        : [];
      if (existing) return this.replayRun(existing, input);
      throw this.providerCooldownError(cooldown);
    }

    if (input.parentRunId) {
      const [parent] = await this.database.db
        .select({ id: hagenRuns.id })
        .from(hagenRuns)
        .where(eq(hagenRuns.id, input.parentRunId));
      if (!parent)
        throw new NotFoundException(
          'The parent conversation turn was not found.',
        );
    }
    const currentVersion = await this.planningRepo.findCurrentPlanVersion();
    const asOfDate = this.clock.todayKolkata();

    const run = await this.database.db.transaction(async (tx) => {
      await tx.execute(queueLock);
      const [created] = await tx
        .insert(hagenRuns)
        .values({
          trigger: input.trigger,
          originalRequest: input.originalRequest,
          preparedRequest: {
            engine: 'tool_agent',
            targetDates: input.targetDates ?? null,
            chapterId: input.chapterId ?? null,
          },
          contextCutoff: asOfDate,
          inputVersion: currentVersion?.versionNumber ?? null,
          parentRunId: input.parentRunId ?? null,
          status: 'queued',
          lastStep: 'accepted',
          clientRequestId: input.clientRequestId ?? null,
        })
        .onConflictDoNothing({ target: hagenRuns.clientRequestId })
        .returning();

      if (created) {
        await tx
          .update(hagenRuns)
          .set({
            status: 'cancelled',
            lastStep: 'superseded',
            sanitizedError: 'Replaced by a newer Hagen request.',
            updatedAt: this.clock.now(),
          })
          .where(
            and(
              ne(hagenRuns.id, created.id),
              inArray(hagenRuns.status, ['queued', 'retry_wait']),
            ),
          );
      }
      return created;
    });

    if (!run) {
      const [existing] = await this.database.db
        .select()
        .from(hagenRuns)
        .where(eq(hagenRuns.clientRequestId, input.clientRequestId!))
        .limit(1);
      return this.replayRun(existing, input);
    }

    if (input.runInline) {
      await this.tickWorker();
      const refreshed = await this.getRunStatus(run.id);
      return { idempotent: false, ...refreshed };
    }

    return { idempotent: false, ...(await this.getRunStatus(run.id)) };
  }

  private async replayRun(
    existing: HagenRunRecord,
    input: CreateHagenRunInput,
  ) {
    if (
      existing.originalRequest !== input.originalRequest ||
      existing.trigger !== input.trigger ||
      existing.parentRunId !== (input.parentRunId ?? null) ||
      JSON.stringify(existing.preparedRequest?.targetDates ?? null) !==
        JSON.stringify(input.targetDates ?? null) ||
      (existing.preparedRequest?.chapterId ?? null) !==
        (input.chapterId ?? null)
    ) {
      throw new ConflictException(
        'This request ID belongs to a different Hagen request.',
      );
    }
    return { idempotent: true, ...(await this.getRunStatus(existing.id)) };
  }

  async getRunStatus(runId: string) {
    const [run] = await this.database.db
      .select()
      .from(hagenRuns)
      .where(eq(hagenRuns.id, runId))
      .limit(1);
    if (!run) {
      throw new NotFoundException(`Hagen run "${runId}" not found.`);
    }

    const proposals = await this.database.db
      .select()
      .from(hagenProposals)
      .where(eq(hagenProposals.sourceRunId, run.id))
      .orderBy(desc(hagenProposals.createdAt));

    return this.toConversationTurn(
      run,
      await this.withLegacyProposalBuffers(proposals),
    );
  }

  async listConversations(offset: number) {
    const pageSize = 30;
    const { rows } = await this.database.db.execute<{
      rootId: string;
      runId: string;
      title: string;
      updatedAt: Date;
      status: string;
    }>(sql`
      WITH RECURSIVE threads AS (
        SELECT r.id, r.id AS root_id, r.updated_at, r.status,
               r.trigger IN ('free_text', 'follow_up', 'weekly_briefing') AS visible
        FROM hagen_runs r
        WHERE NOT EXISTS (SELECT FROM hagen_runs p WHERE p.id = r.parent_run_id)
        UNION ALL
        SELECT child.id, parent.root_id, greatest(child.updated_at, parent.updated_at),
               child.status, parent.visible OR child.trigger IN ('free_text', 'follow_up', 'weekly_briefing')
        FROM hagen_runs child JOIN threads parent ON child.parent_run_id = parent.id
      )
      SELECT t.root_id AS "rootId", t.id AS "runId",
             left(regexp_replace(trim(root.original_request), '[[:space:]]+', ' ', 'g'), 92) AS title,
             t.updated_at AS "updatedAt", t.status
      FROM threads t JOIN hagen_runs root ON root.id = t.root_id
      WHERE t.visible AND NOT EXISTS (SELECT FROM hagen_runs child WHERE child.parent_run_id = t.id)
      ORDER BY t.updated_at DESC, t.id DESC
      LIMIT ${pageSize + 1} OFFSET ${offset}
    `);
    return {
      conversations: rows.slice(0, pageSize),
      nextOffset: rows.length > pageSize ? offset + pageSize : null,
    };
  }

  async getConversation(runId: string) {
    const { rows } = await this.database.db.execute<{ id: string }>(sql`
      WITH RECURSIVE ancestry AS (
        SELECT id, parent_run_id FROM hagen_runs WHERE id = ${runId}::uuid
        UNION
        SELECT p.id, p.parent_run_id FROM hagen_runs p
        JOIN ancestry a ON a.parent_run_id = p.id
      ) SELECT id FROM ancestry
    `);
    if (!rows.length) throw new NotFoundException('Conversation not found.');
    const ids = rows.map(({ id }) => id);
    const [runs, proposals] = await Promise.all([
      this.database.db
        .select()
        .from(hagenRuns)
        .where(inArray(hagenRuns.id, ids))
        .orderBy(asc(hagenRuns.createdAt), asc(hagenRuns.id)),
      this.database.db
        .select()
        .from(hagenProposals)
        .where(inArray(hagenProposals.sourceRunId, ids))
        .orderBy(desc(hagenProposals.createdAt)),
    ]);
    const proposalsByRun = new Map<string, typeof proposals>();
    for (const proposal of await this.withLegacyProposalBuffers(proposals)) {
      const own = proposalsByRun.get(proposal.sourceRunId) ?? [];
      own.push(proposal);
      proposalsByRun.set(proposal.sourceRunId, own);
    }
    const byId = new Map(runs.map((run) => [run.id, run]));
    const turns: Array<ReturnType<HagenService['toConversationTurn']>> = [];
    const seen = new Set<string>();
    let id: string | null = runId;
    while (id && !seen.has(id)) {
      const run = byId.get(id);
      if (!run) break;
      seen.add(id);
      turns.push(this.toConversationTurn(run, proposalsByRun.get(id) ?? []));
      id = run.parentRunId;
    }
    return { turns: turns.reverse() };
  }

  private toConversationTurn(
    run: HagenRunRecord,
    proposals: Array<typeof hagenProposals.$inferSelect>,
  ) {
    const checkpoint = run.contextRefs?.agent as AgentCheckpoint | undefined;
    const verified = checkpoint && this.executionSummary(checkpoint);
    const forecasts =
      checkpoint?.exchanges.flatMap(({ call, result }) => {
        if (
          !schedulePreviewTools.has(call.name) ||
          'error' in result ||
          result.proposal
        )
          return [];
        const parsed = schedulePreviewSchema.safeParse(result.data);
        return parsed.success ? [parsed.data] : [];
      }) ?? [];
    return {
      run: {
        id: run.id,
        trigger: run.trigger,
        originalRequest: run.originalRequest,
        contextCutoff: run.contextCutoff,
        inputVersion: run.inputVersion,
        parentRunId: run.parentRunId,
        status: run.status,
        lastStep: run.lastStep,
        attemptCount: run.attemptCount,
        repairAttempts: run.repairAttempts,
        nextRetryAt: run.nextRetryAt,
        errorCategory: run.errorCategory,
        sanitizedError: run.sanitizedError,
        model: run.model,
        tokenUsage: run.tokenUsage,
        forecasts,
        activity:
          checkpoint?.exchanges.map(({ call, result }) => ({
            tool: call.name,
            status:
              'error' in result
                ? 'failed'
                : result.proposal
                  ? 'proposed'
                  : result.changes?.length
                    ? 'saved'
                    : 'completed',
          })) ?? [],
        validatedOutput:
          run.validatedOutput ??
          (checkpoint
            ? {
                receipts: this.receipts(checkpoint),
                summary: verified?.length ? verified.join(' ') : undefined,
              }
            : null),
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
      },
      proposals: proposals.map((proposal) => ({
        ...proposal,
        options: proposal.options.map(visibleProposalOption),
      })),
    };
  }

  async cancelRun(runId: string) {
    const [updated] = await this.database.db
      .update(hagenRuns)
      .set({
        status: 'cancelled',
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: this.clock.now(),
      })
      .where(
        and(
          eq(hagenRuns.id, runId),
          inArray(hagenRuns.status, [
            'queued',
            'running',
            'retry_wait',
            'paused_credential',
          ]),
        ),
      )
      .returning();

    if (!updated) {
      const [exists] = await this.database.db
        .select()
        .from(hagenRuns)
        .where(eq(hagenRuns.id, runId))
        .limit(1);
      if (!exists) {
        throw new NotFoundException(`Hagen run "${runId}" not found.`);
      }
      return this.getRunStatus(runId);
    }
    return this.getRunStatus(runId);
  }

  async resumeCredentialPausedRun(runId: string) {
    const cooldown = await this.getProviderCooldown(this.clock.now());
    if (cooldown) throw this.providerCooldownError(cooldown);

    const [updated] = await this.database.db
      .update(hagenRuns)
      .set({
        status: 'queued',
        errorCategory: null,
        sanitizedError: null,
        nextRetryAt: null,
        updatedAt: this.clock.now(),
      })
      .where(
        and(eq(hagenRuns.id, runId), eq(hagenRuns.status, 'paused_credential')),
      )
      .returning();

    if (!updated) {
      throw new NotFoundException(
        `Paused credential run "${runId}" not found.`,
      );
    }
    return this.getRunStatus(runId);
  }

  async getProposal(proposalId: string) {
    const [proposal] = await this.database.db
      .select()
      .from(hagenProposals)
      .where(eq(hagenProposals.id, proposalId))
      .limit(1);
    if (!proposal) {
      throw new NotFoundException(`Hagen proposal "${proposalId}" not found.`);
    }
    const [display] = await this.withLegacyProposalBuffers([proposal]);
    return { ...display, options: display.options.map(visibleProposalOption) };
  }

  private async proposalBuffer(
    options: Array<Record<string, unknown>>,
    capacities: PlanSnapshotData['capacities'],
    scheduleProposalId: string | null,
    tx?: typeof this.database.db,
  ) {
    const today = this.clock.todayKolkata();
    const before = usableBufferDays(capacities, today);
    const revision = scheduleProposalId
      ? await this.planningRepo.findProposalById(scheduleProposalId, tx)
      : null;
    return options.map((option) => {
      const scheduler =
        option.schedulerOutput as HagenOptionSummary['schedulerOutput'];
      const dates =
        scheduler?.consumedContingencyDates ??
        (revision?.previewPayload.consumedContingencyDates as
          string[] | undefined);
      const after = usableBufferDays(capacities, today, new Set(dates));
      return {
        ...option,
        bufferDaysBefore: before,
        bufferDaysConsumed: before - after,
        remainingBufferDays: after,
      };
    });
  }

  private async withLegacyProposalBuffers(proposals: StoredProposal[]) {
    const needsBuffer = (proposal: StoredProposal) =>
      proposal.status === 'pending' &&
      proposal.options.some((option) => option.bufferDaysBefore == null);
    if (!proposals.some(needsBuffer)) return proposals;
    const head = await this.planningRepo.findCurrentPlanVersion();
    if (!head) return proposals;
    const { capacities } = await this.planningRepo.loadPlanSnapshot(head);
    return Promise.all(
      proposals.map(async (proposal) =>
        needsBuffer(proposal) && proposal.basePlanVersionId === head.id
          ? {
              ...proposal,
              options: await this.proposalBuffer(
                proposal.options,
                capacities,
                proposal.scheduleProposalId,
              ),
            }
          : proposal,
      ),
    );
  }

  async approveProposal(proposalId: string, input: ApproveHagenProposalInput) {
    const approvalInputHash = this.hashObject({
      proposalId,
      optionId: input.optionId,
      approvalReason: input.approvalReason,
    });
    const result = await this.database.inTransaction(async (tx) => {
      const [proposal] = await tx
        .select()
        .from(hagenProposals)
        .where(eq(hagenProposals.id, proposalId))
        .for('update');
      if (!proposal) throw new NotFoundException('Hagen proposal not found.');
      const selected = (
        proposal.options as unknown as HagenOptionSummary[]
      ).find((option) => option.optionId === input.optionId);
      if (!selected && input.optionId !== 'dismiss')
        throw new BadRequestException('Option was not found on the proposal.');

      const [run] = await tx
        .select()
        .from(hagenRuns)
        .where(eq(hagenRuns.id, proposal.sourceRunId));
      const prior = run?.validatedOutput;
      if (proposal.status === 'dismissed' || proposal.status === 'applied') {
        if (
          prior?.approvalIdempotencyKey !== input.idempotencyKey ||
          prior?.approvalInputHash !== approvalInputHash
        ) {
          throw new ConflictException(
            `Hagen proposal has already been ${proposal.status}.`,
          );
        }
        const [version] = proposal.appliedPlanVersionId
          ? await tx
              .select()
              .from(planVersions)
              .where(eq(planVersions.id, proposal.appliedPlanVersionId))
          : [];
        return {
          idempotent: true,
          proposalId,
          proposal,
          plan: version
            ? await this.planningRepo.loadPlanSnapshot(version, tx)
            : null,
          receipt: prior.approvalReceipt,
        };
      }
      if (proposal.status !== 'pending')
        throw new ConflictException(`Proposal is ${proposal.status}.`);

      const save = async (
        after: typeof proposal,
        plan: Awaited<
          ReturnType<PlanningRepository['loadPlanSnapshot']>
        > | null,
        beforePlan: unknown,
      ) => {
        const [stored] = await tx
          .select()
          .from(hagenProposals)
          .where(eq(hagenProposals.id, proposalId));
        if (
          stored.status !== after.status ||
          stored.selectedOptionId !== after.selectedOptionId ||
          stored.appliedPlanVersionId !== after.appliedPlanVersionId ||
          (plan && !plan.version.isCurrent)
        ) {
          throw new Error('Proposal approval verification failed.');
        }
        const receipt = {
          operation: plan ? 'approve_schedule' : 'dismiss_schedule',
          affectedRecords: [
            {
              table: 'hagen_proposals',
              id: proposalId,
              previous: proposal,
              updated: stored,
            },
            ...(plan
              ? [
                  {
                    table: 'plan_versions',
                    id: plan.version.id,
                    previous: beforePlan,
                    updated: {
                      version: plan.version,
                      schedules: plan.schedules,
                      capacities: plan.capacities,
                    },
                  },
                ]
              : []),
          ],
          validation: 'verified',
          transaction: 'committed',
        };
        await tx
          .update(hagenRuns)
          .set({
            validatedOutput: {
              ...prior,
              approvalIdempotencyKey: input.idempotencyKey,
              approvalInputHash,
              approvalReceipt: receipt,
            },
            updatedAt: this.clock.now(),
          })
          .where(eq(hagenRuns.id, proposal.sourceRunId));
        return {
          idempotent: false,
          proposalId,
          proposal: stored,
          plan,
          receipt,
        };
      };

      if (!selected || selected.kind === 'keep_current') {
        const [dismissed] = await tx
          .update(hagenProposals)
          .set({
            status: 'dismissed',
            selectedOptionId: input.optionId,
            updatedAt: this.clock.now(),
          })
          .where(eq(hagenProposals.id, proposalId))
          .returning();
        return save(dismissed, null, null);
      }

      // Match PlanningService's lock order on shared revision proposals.
      if (proposal.scheduleProposalId) {
        await tx
          .select({ id: scheduleProposals.id })
          .from(scheduleProposals)
          .where(eq(scheduleProposals.id, proposal.scheduleProposalId))
          .for('update');
      }
      const [head] = await tx
        .select()
        .from(planVersions)
        .where(eq(planVersions.isCurrent, true))
        .for('update');
      const snapshot =
        head && (await this.planningRepo.loadPlanSnapshot(head, tx));

      const datesElapsed =
        selected.datesFreed.some((date) => date < this.clock.todayKolkata()) ||
        selected.placementCadence?.days.some(
          (day) => day.date < this.clock.todayKolkata(),
        ) ||
        selected.openedDates?.some(
          ({ date }) => date < this.clock.todayKolkata(),
        ) ||
        selected.schedulerOutput?.milestones.some((milestone) => {
          const old = snapshot?.schedules.find(
            (schedule) => schedule.milestoneId === milestone.milestoneId,
          );
          return Object.entries(milestone.allocatedDays).some(
            ([date, units]) =>
              date < this.clock.todayKolkata() &&
              units !== (old?.allocatedDays?.[date] ?? 0),
          );
        });
      if (
        !head ||
        !snapshot ||
        datesElapsed ||
        head.id !== proposal.basePlanVersionId ||
        this.planningService.computeFactRevision(snapshot) !==
          proposal.factRevision
      ) {
        await tx
          .update(hagenProposals)
          .set({ status: 'stale', updatedAt: this.clock.now() })
          .where(eq(hagenProposals.id, proposalId));
        return { stale: true as const };
      }

      let newVersion = head;
      if (proposal.scheduleProposalId) {
        const approved = await this.planningService
          .approveProposal(proposal.scheduleProposalId, {
            idempotencyKey: input.idempotencyKey,
            approvalReason: input.approvalReason,
          })
          .catch(async (error) => {
            if (!(error instanceof ConflictException)) throw error;
            await tx
              .update(hagenProposals)
              .set({ status: 'stale', updatedAt: this.clock.now() })
              .where(eq(hagenProposals.id, proposalId));
            return null;
          });
        if (!approved) return { stale: true as const };
        const [created] = await tx
          .select()
          .from(planVersions)
          .where(eq(planVersions.id, approved.plan.version.id));
        if (!created)
          throw new Error('Approved revision version was not found.');
        newVersion = created;
      } else {
        const output = selected.schedulerOutput;
        if (!output?.ok)
          throw new BadRequestException(
            'This option has no validated schedule.',
          );
        if (selected.placementCadence) {
          const cadence = selected.placementCadence;
          const increases = cadence.capacityIncreases ?? [];
          const capacities = new Map(
            snapshot.capacities.map((day) => [day.date, studyCapacity(day)]),
          );
          if (
            new Set(increases.map((day) => day.date)).size !==
              increases.length ||
            increases.some(({ date, previousCapacityUnits, capacityUnits }) => {
              const day = capacities.get(date);
              return (
                day?.purpose !== 'study' ||
                day.capacityUnits !== previousCapacityUnits ||
                capacityUnits <= previousCapacityUnits ||
                capacityUnits > 99.5 ||
                !Number.isInteger(capacityUnits * 2) ||
                !cadence.days.some((entry) => entry.date === date) ||
                selected.datesFreed.includes(date) ||
                selected.openedDates?.some((entry) => entry.date === date)
              );
            })
          )
            throw new ConflictException(
              'The available study time changed. Preview the placement plan again.',
            );
          const [sheet] = await tx
            .select({ id: dsaSheets.id, code: dsaSheets.code })
            .from(dsaSheets)
            .where(eq(dsaSheets.id, cadence.sheetId))
            .for('update');
          const ids = cadence.problems.map((row) => row.id);
          if (!sheet || !ids.length)
            throw new ConflictException(
              'The placement sheet changed. Preview the cadence again.',
            );
          const problems = await tx
            .select({
              id: dsaProblems.id,
              milestoneId: dsaProblems.milestoneId,
              sourceUrl: dsaProblems.sourceUrl,
            })
            .from(dsaProblems)
            .where(
              inArray(dsaProblems.milestoneId, [
                ...new Set(cadence.problems.map((row) => row.milestoneId)),
              ]),
            )
            .for('update');
          const ordered = curriculumRank(sheet.code) < curriculum.length;
          const canonical = ordered
            ? await canonicalSolveDates(tx, this.clock.todayKolkata())
            : null;
          const solved = canonical
            ? problems.filter((problem) =>
                canonical.has(problemKey(problem.sourceUrl)),
              )
            : await tx
                .selectDistinct({ id: dsaAttempts.problemId })
                .from(dsaAttempts)
                .where(
                  and(
                    inArray(dsaAttempts.problemId, ids),
                    inArray(dsaAttempts.outcome, [
                      'solved_independently',
                      'solved_with_help',
                    ]),
                    lte(dsaAttempts.actualDate, this.clock.todayKolkata()),
                  ),
                );
          const expected = new Map(
            cadence.problems.map((row) => [row.id, row.milestoneId]),
          );
          if (
            problems.length !== ids.length ||
            problems.some((row) => row.milestoneId !== expected.get(row.id)) ||
            this.hashObject(solved.map((row) => row.id).sort()) !==
              this.hashObject([...cadence.solved].sort())
          )
            throw new ConflictException(
              'Placement progress changed. Preview the cadence again.',
            );
        }
        if (
          selected.openedDates?.some(
            ({ date, capacityUnits }) =>
              (capacityUnits !== 0.5 && capacityUnits !== 1) ||
              selected.datesFreed.includes(date) ||
              !snapshot.capacities.some(
                (day) =>
                  day.date === date &&
                  day.purpose === 'unavailable' &&
                  Number(day.capacityUnits) === 0,
              ),
          )
        )
          throw new ConflictException(
            'The requested study dates can no longer be reopened.',
          );
        if (selected.chapterScope) {
          const { chapterScope: scope, chapterSchedule: objective } = selected;
          const oldSchedules = new Map(
            snapshot.schedules.map((row) => [row.milestoneId, row]),
          );
          const plannedDeadline = output.milestones.find(
            (row) => row.milestoneId === scope.deadlineMilestoneId,
          );
          const preservesScope = output.milestones.every((row) => {
            const old = oldSchedules.get(row.milestoneId);
            return (
              scope.milestoneIds.includes(row.milestoneId) ||
              (old?.startDate === row.startDate &&
                old.dueDate === row.dueDate &&
                this.hashObject(old.allocatedDays) ===
                  this.hashObject(row.allocatedDays))
            );
          });
          if (
            !objective ||
            !preservesScope ||
            objective.forecastFinish > objective.requestedDeadline ||
            (objective.approvedDeadline &&
              (!scope.deadlineMilestoneId ||
                oldSchedules.get(scope.deadlineMilestoneId)?.dueDate !==
                  objective.previousDeadline ||
                plannedDeadline?.dueDate !== objective.approvedDeadline))
          )
            throw new ConflictException(
              'This proposal does not match the requested chapter change.',
            );
        }
        if (selected.bulkScope) {
          const objective = selected.bulkScope;
          const today = this.clock.todayKolkata();
          const scope = new Set(objective.milestoneIds);
          const oldSchedules = new Map(
            snapshot.schedules.map((row) => [row.milestoneId, row]),
          );
          const statuses = new Map(
            snapshot.milestones.map((row) => [row.id, row.status]),
          );
          const matches = output.milestones.every((row) => {
            const old = oldSchedules.get(row.milestoneId);
            if (!old) return false;
            if (
              'exactDeadlines' in objective &&
              Object.hasOwn(objective.exactDeadlines, row.milestoneId)
            )
              return (
                scope.has(row.milestoneId) &&
                row.dueDate === objective.exactDeadlines[row.milestoneId]
              );
            if (
              'finishBy' in objective &&
              scope.has(row.milestoneId) &&
              !['completed', 'dropped'].includes(
                statuses.get(row.milestoneId) ?? '',
              ) &&
              row.remainingEstimateDays > 0
            )
              return (
                (Object.keys(row.allocatedDays).sort().at(-1) ?? row.dueDate) <=
                  objective.finishBy &&
                Object.entries(row.allocatedDays).reduce(
                  (amount, [date, units]) =>
                    date >= today && date <= objective.finishBy
                      ? amount + toHalfUnits(units)
                      : amount,
                  0,
                ) >= toHalfUnits(row.remainingEstimateDays)
              );
            return (
              old.startDate === row.startDate &&
              old.dueDate === row.dueDate &&
              this.hashObject(old.allocatedDays) ===
                this.hashObject(row.allocatedDays)
            );
          });
          if (!matches)
            throw new ConflictException(
              'This proposal does not match the requested milestone scope and date.',
            );
        }
        newVersion = await this.planningService.commitApprovedPlanVersionInTx(
          tx,
          {
            currentHead: head,
            snapshot,
            output,
            approvalReason: input.approvalReason,
            openedDates: selected.openedDates,
            placementCadence: selected.placementCadence,
          },
        );
        await this.planningRepo.appendChangeEvent(tx, {
          entityType: 'plan_version',
          entityId: newVersion.id,
          action: 'schedule_approved',
          proposalId,
          beforePayload: { versionNumber: head.versionNumber },
          afterPayload: {
            versionNumber: newVersion.versionNumber,
            datesFreed: selected.datesFreed,
            openedDates: selected.openedDates,
            placementDays: selected.placementCadence?.days,
            capacityIncreases: selected.placementCadence?.capacityIncreases,
          },
          reason: input.approvalReason,
        });
      }
      const plan = await this.planningRepo.loadPlanSnapshot(newVersion, tx);
      if (selected.schedulerOutput) {
        const byMilestone = new Map(
          plan.schedules.map((row) => [row.milestoneId, row]),
        );
        const verified = selected.schedulerOutput.milestones.every(
          (expected) => {
            const stored = byMilestone.get(expected.milestoneId);
            return (
              stored?.dueDate === expected.dueDate &&
              stored.startDate === expected.startDate &&
              Number(stored.remainingEstimateDays) ===
                expected.remainingEstimateDays &&
              this.hashObject(stored.allocatedDays) ===
                this.hashObject(expected.allocatedDays)
            );
          },
        );
        if (
          !verified ||
          selected.placementCadence?.additions.some((addition) => {
            const row = byMilestone.get(addition.id);
            return (
              row?.dueDate !== addition.date ||
              row?.allocatedDays?.[addition.date] !== 0.5
            );
          }) ||
          selected.placementCadence?.capacityIncreases?.some(
            ({ date, capacityUnits }) =>
              !plan.capacities.some(
                (day) =>
                  day.date === date &&
                  day.purpose === 'study' &&
                  Number(day.capacityUnits) === capacityUnits,
              ),
          ) ||
          selected.openedDates?.some(
            ({ date, capacityUnits }) =>
              !plan.capacities.some(
                (day) =>
                  day.date === date &&
                  day.purpose === 'study' &&
                  Number(day.capacityUnits) === capacityUnits,
              ),
          ) ||
          selected.datesFreed.some((date) =>
            plan.schedules.some(
              (row) =>
                (row.allocatedDays?.[date] ?? 0) > 0 &&
                plan.milestones.some(
                  (milestone) =>
                    milestone.id === row.milestoneId &&
                    milestone.status !== 'completed' &&
                    milestone.status !== 'dropped',
                ),
            ),
          )
        ) {
          throw new Error(
            'Applied schedule differs from the approved schedule.',
          );
        }
      }
      const [applied] = await tx
        .update(hagenProposals)
        .set({
          status: 'applied',
          selectedOptionId: selected.optionId,
          appliedPlanVersionId: newVersion.id,
          updatedAt: this.clock.now(),
        })
        .where(eq(hagenProposals.id, proposalId))
        .returning();
      return save(applied, plan, {
        version: snapshot.version,
        schedules: snapshot.schedules,
        capacities: snapshot.capacities,
      });
    });
    if ('stale' in result)
      throw new ConflictException(
        'Plan facts changed. Ask Hagen to prepare a fresh schedule.',
      );
    return {
      ...result,
      proposal: {
        ...result.proposal,
        options: result.proposal.options.map(visibleProposalOption),
      },
    };
  }

  /**
   * Claims and executes one eligible run with durable lease fencing.
   * Safe to invoke from background polling or directly in deterministic tests.
   */
  async tickWorker(): Promise<boolean> {
    if (this.activeCount >= this.maxConcurrency) {
      return false;
    }
    this.activeCount++;
    try {
      const claimed = await this.claimNextEligibleRun();
      if (!claimed) {
        return false;
      }
      await this.executeClaimedRun(claimed);
      return true;
    } finally {
      this.activeCount--;
    }
  }

  private async claimNextEligibleRun(): Promise<HagenRunRecord | null> {
    const now = this.clock.now();
    const cooldown = await this.getProviderCooldown(now);
    if (cooldown) {
      const message = this.providerCooldownMessage(cooldown);
      await this.database.db
        .update(hagenRuns)
        .set({
          status: 'failed',
          errorCategory: 'rate_limit',
          sanitizedError: message,
          nextRetryAt: cooldown,
          updatedAt: now,
        })
        .where(
          or(
            eq(hagenRuns.status, 'queued'),
            and(
              eq(hagenRuns.status, 'retry_wait'),
              eq(hagenRuns.errorCategory, 'rate_limit'),
            ),
          ),
        );
      return null;
    }
    const leaseExpiresAt = new Date(now.getTime() + this.config.hagenLeaseMs);

    return this.database.db.transaction(async (tx) => {
      await tx.execute(queueLock);
      const candidates = await tx
        .select()
        .from(hagenRuns)
        .where(
          or(
            eq(hagenRuns.status, 'queued'),
            and(
              eq(hagenRuns.status, 'retry_wait'),
              lte(hagenRuns.nextRetryAt, now),
            ),
            and(
              eq(hagenRuns.status, 'running'),
              lte(hagenRuns.leaseExpiresAt, now),
            ),
          ),
        )
        .orderBy(desc(hagenRuns.createdAt))
        .limit(1)
        .for('update', { skipLocked: true });

      const target = candidates[0];
      if (!target) {
        return null;
      }

      const [claimed] = await tx
        .update(hagenRuns)
        .set({
          status: 'running',
          leaseOwner: this.workerId,
          leaseExpiresAt,
          leaseToken: target.leaseToken + 1,
          attemptCount: target.attemptCount + 1,
          updatedAt: now,
        })
        .where(eq(hagenRuns.id, target.id))
        .returning();

      return claimed;
    });
  }

  private async getProviderCooldown(now: Date): Promise<Date | null> {
    const [persisted] = await this.database.db
      .select({ nextRetryAt: hagenRuns.nextRetryAt })
      .from(hagenRuns)
      .where(
        and(
          eq(hagenRuns.errorCategory, 'rate_limit'),
          gt(hagenRuns.nextRetryAt, now),
          sql`${hagenRuns.preparedRequest}->>'providerCooldownScope' = 'model_chain'`,
        ),
      )
      .orderBy(desc(hagenRuns.nextRetryAt))
      .limit(1);
    return persisted?.nextRetryAt ?? null;
  }

  private providerCooldownMessage(until: Date): string {
    const time = new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Kolkata',
    }).format(until);
    return `Gemini rate limit reached. You can submit again after ${time} IST.`;
  }

  private providerCooldownError(until: Date): HttpException {
    return new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        message: this.providerCooldownMessage(until),
        retryAt: until.toISOString(),
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private async executeClaimedRun(run: HagenRunRecord): Promise<void> {
    const leaseToken = run.leaseToken;

    try {
      // The old intent worker could write before saving its prepared request.
      // Its unfinished turns cannot be safely replayed by the tool agent.
      if (
        run.trigger !== 'chapter_completed' &&
        run.preparedRequest?.engine !== 'tool_agent' &&
        !run.contextRefs?.agent
      ) {
        await this.database.db
          .update(hagenRuns)
          .set({
            status: 'failed',
            lastStep: 'legacy_run_preserved',
            errorCategory: 'legacy_run',
            sanitizedError:
              'This request started under an older Hagen version. Check existing progress before sending it again.',
            leaseOwner: null,
            leaseExpiresAt: null,
            nextRetryAt: null,
            updatedAt: this.clock.now(),
          })
          .where(
            and(
              eq(hagenRuns.id, run.id),
              eq(hagenRuns.leaseToken, leaseToken),
              eq(hagenRuns.status, 'running'),
            ),
          );
        return;
      }

      // Structured-event path: reuse Phase 3's revision proposal without prompt rewrite
      if (run.trigger === 'chapter_completed') {
        const chapterId = (run.preparedRequest as { chapterId?: string } | null)
          ?.chapterId;
        if (chapterId) {
          const [rev] = await this.database.db
            .select()
            .from(ceRevisions)
            .where(eq(ceRevisions.chapterId, chapterId))
            .orderBy(desc(ceRevisions.createdAt))
            .limit(1);

          if (rev?.status === 'pending' && rev.proposalId) {
            const currentVer = await this.planningRepo.findCurrentPlanVersion();
            const snap = currentVer
              ? await this.planningRepo.loadPlanSnapshot(currentVer)
              : null;
            const factRev = snap
              ? this.planningService.computeFactRevision(snap)
              : '';

            await this.publishWithFence(run.id, leaseToken, {
              basePlanVersionId: currentVer?.id ?? null,
              factRevision: factRev,
              scheduleProposalId: rev.proposalId,
              options: [
                {
                  optionId: 'opt_approve_revision',
                  label: `Schedule revision on ${rev.suggestedDate}`,
                  kind: 'apply_schedule',
                  datesFreed: [],
                  bufferDaysConsumed: 0,
                  remainingBufferDays: 0,
                  protectedConflicts: [],
                  movedMilestones: [],
                },
              ],
              explanation: {
                summary: `Reused deterministic revision suggestion for ${rev.suggestedDate}.`,
                recommendation: 'Approve the pending revision proposal.',
              },
              model: 'deterministic-policy',
              tokenUsage: null,
              repairAttempts: 0,
              alreadyFree: false,
            });
            return;
          }
        }
        await this.publishWithFence(run.id, leaseToken, {
          basePlanVersionId: null,
          factRevision: null,
          scheduleProposalId: null,
          options: [],
          explanation: {
            summary: 'There is no pending revision for this chapter.',
          },
          model: 'deterministic-policy',
          tokenUsage: null,
          repairAttempts: 0,
          alreadyFree: false,
        });
        return;
      }

      await this.executeAgentRun(run);
    } catch (err: unknown) {
      await this.handleFailureWithFence(run.id, leaseToken, err);
    }
  }

  private async conversation(run: HagenRunRecord) {
    const turns: Array<Record<string, unknown>> = [];
    const seen = new Set([run.id]);
    let parentId = run.parentRunId;
    while (
      parentId &&
      turns.length < 6 &&
      seen.size <= 12 &&
      !seen.has(parentId)
    ) {
      seen.add(parentId);
      const [parent] = await this.database.db
        .select()
        .from(hagenRuns)
        .where(eq(hagenRuns.id, parentId));
      if (!parent) break;
      parentId = parent.parentRunId;
      if (
        parent.lastStep === 'superseded' ||
        (parent.status === 'cancelled' && parent.attemptCount === 0)
      ) {
        continue;
      }
      const proposals = await this.database.db
        .select({
          id: hagenProposals.id,
          state: hagenProposals.status,
          selectedOptionId: hagenProposals.selectedOptionId,
          appliedPlanVersionId: hagenProposals.appliedPlanVersionId,
        })
        .from(hagenProposals)
        .where(eq(hagenProposals.sourceRunId, parent.id))
        .limit(3);
      const checkpoint = parent.contextRefs?.agent as
        AgentCheckpoint | undefined;
      const summary = parent.validatedOutput?.summary;
      turns.push({
        user: parent.originalRequest.slice(0, 900),
        assistant:
          typeof summary === 'string' ? summary.slice(0, 400) : undefined,
        outcome: parent.validatedOutput?.outcome,
        clarification: parent.validatedOutput?.clarificationQuestion,
        status: parent.status,
        proposals,
        tools: checkpoint?.exchanges.slice(-2).map((exchange) => ({
          name: exchange.call.name,
          args: boundedJson(exchange.call.args, 350),
          result:
            'error' in exchange.result
              ? exchange.result.error
              : boundedJson(exchange.result.data, 350),
        })),
      });
    }
    let size = 0;
    return turns
      .filter((turn) => {
        size += JSON.stringify(turn).length;
        return size <= 8_000;
      })
      .reverse();
  }

  private async executeAgentRun(run: HagenRunRecord) {
    const registry = this.tools.registry();
    const catalog = Object.entries(registry).map(([name, tool]) => ({
      name,
      description: tool.description,
      parameters: z.toJSONSchema(tool.schema, { io: 'input' }),
    }));
    const [turns, preferences, placement] = await Promise.all([
      this.conversation(run),
      this.database.db
        .select({
          scope: hagenMemory.scope,
          key: hagenMemory.key,
          content: hagenMemory.content,
        })
        .from(hagenMemory)
        .where(
          and(
            eq(hagenMemory.kind, 'preference'),
            eq(hagenMemory.confirmationStatus, 'confirmed'),
          ),
        )
        .orderBy(desc(hagenMemory.updatedAt))
        .limit(12),
      this.placement.listSheets(run.contextCutoff),
    ]);
    const activePlacement = placement.sheets.find(
      (sheet) => sheet.id === placement.activeSheetId,
    );
    const controller = new AbortController();
    const deadline = AbortSignal.timeout(80_000);
    const signal = AbortSignal.any([deadline, controller.signal]);
    const fence = () =>
      and(
        eq(hagenRuns.id, run.id),
        eq(hagenRuns.leaseToken, run.leaseToken),
        eq(hagenRuns.status, 'running'),
        gt(hagenRuns.leaseExpiresAt, this.clock.now()),
      );
    let renewing = false;
    let finished = false;
    const heartbeat = setInterval(
      () => {
        if (renewing || finished) return;
        renewing = true;
        const now = this.clock.now();
        void this.database.db
          .update(hagenRuns)
          .set({
            leaseExpiresAt: new Date(now.getTime() + this.config.hagenLeaseMs),
          })
          .where(fence())
          .returning({ id: hagenRuns.id })
          .then((rows) => {
            if (!rows.length && !finished)
              controller.abort(new Error('Run lease changed.'));
          })
          .catch(() =>
            controller.abort(new Error('Unable to renew the run lease.')),
          )
          .finally(() => {
            renewing = false;
          });
      },
      Math.min(3000, Math.floor(this.config.hagenLeaseMs / 3)),
    );
    const persist = async (checkpoint: AgentCheckpoint) => {
      signal.throwIfAborted();
      const rows = await this.database.db
        .update(hagenRuns)
        .set({
          lastStep: checkpoint.finish ? 'verified' : 'using_tools',
          contextRefs: { agent: checkpoint },
        })
        .where(fence())
        .returning({ id: hagenRuns.id });
      if (!rows.length) throw new Error('Run lease changed.');
    };

    try {
      const { checkpoint, repairs } = await runHagenAgent({
        adapter: this.geminiAdapter,
        request: run.originalRequest,
        context: {
          today: run.contextCutoff,
          trigger: run.trigger,
          requestFields: run.preparedRequest,
          activePlacement: activePlacement
            ? {
                id: activePlacement.id,
                title: activePlacement.title,
                targetDate: activePlacement.targetDate,
                curriculumComplete: placement.curriculumComplete,
              }
            : null,
          conversation: boundedJson(turns, 8_000),
          preferences: boundedJson(preferences, 2500),
        },
        catalog,
        signal,
        checkpoint: (run.contextRefs?.agent as AgentCheckpoint | undefined) ?? {
          exchanges: [],
        },
        save: persist,
        execute: async (call, current) =>
          this.database.inTransaction(async (tx) => {
            signal.throwIfAborted();
            await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
            await tx.execute(sql`SET LOCAL statement_timeout = '4s'`);
            const [locked] = await tx
              .select({ id: hagenRuns.id })
              .from(hagenRuns)
              .where(fence())
              .for('update');
            if (!locked) throw new Error('Run lease changed.');
            const key = this.hashObject(call);
            const prior = current.exchanges.find(
              (entry) => this.hashObject(entry.call) === key,
            );
            let result: AgentExchange['result'];
            if (prior) {
              result = {
                error:
                  'Identical tool call already processed. Use the previous result; no operation was repeated.',
              };
            } else if (!Object.hasOwn(registry, call.name)) {
              result = {
                error: 'Unknown tool. Choose a tool from the catalog.',
              };
            } else {
              try {
                // Failed domain writes roll back their savepoint. The receipt
                // and the successful operation share the enclosing run transaction.
                result = await this.database.inTransaction(async () => {
                  const output = await registry[call.name].run(call.args, {
                    asOf: run.contextCutoff,
                    signal,
                    key: `hagen:${run.id}:${key}`,
                    results: current.exchanges.map((entry) =>
                      'data' in entry.result ? entry.result.data : null,
                    ),
                  });
                  signal.throwIfAborted();
                  return { ...output, data: boundedJson(output.data, 75_000) };
                });
              } catch (error) {
                signal.throwIfAborted();
                result = {
                  error:
                    error instanceof z.ZodError
                      ? error.issues
                          .map(
                            (issue) =>
                              `${issue.path.join('.')}: ${issue.message}`,
                          )
                          .join(' ')
                          .slice(0, 500)
                      : error instanceof HttpException ||
                          (error instanceof Error &&
                            error.constructor === Error)
                        ? error.message.slice(0, 400)
                        : 'Operation failed and its transaction was rolled back.',
                };
              }
            }
            const next = {
              ...current,
              exchanges: [...current.exchanges, { call, result }],
            };
            await persist(next);
            return next;
          }),
      });
      const proposal = latestProposal(checkpoint);
      const selection = checkpoint.exchanges
        .toReversed()
        .flatMap(({ result }) =>
          'selection' in result && result.selection ? [result.selection] : [],
        )[0];
      const receipts = this.receipts(checkpoint);
      const answer = checkpoint.finish!;
      const confirmed = receipts.length > 0 || Boolean(proposal || selection);
      const failures = checkpoint.exchanges.flatMap((entry) =>
        'error' in entry.result ? [entry.result.error] : [],
      );
      const report = this.executionSummary(checkpoint);
      const chapterForecast = checkpoint.exchanges
        .toReversed()
        .find(({ call }) => call.name === 'reschedule_chapter')?.result;
      const blockedChapter =
        chapterForecast && 'data' in chapterForecast
          ? schedulePreviewSchema.safeParse(chapterForecast.data).data
              ?.chapterBlockers
          : undefined;
      const cadence = proposal?.options.find(
        (option) => option.placementCadence,
      )?.placementCadence;
      const cadenceForecast = checkpoint.exchanges
        .toReversed()
        .find(({ call }) => call.name === 'schedule_placement_cadence')?.result;
      const cadenceBlocker =
        cadenceForecast &&
        'data' in cadenceForecast &&
        answer.outcome === 'blocked'
          ? schedulePreviewSchema.safeParse(cadenceForecast.data).data
              ?.conflicts[0]
          : undefined;
      const scheduleBlocker = blockedChapter?.join(' ') || cadenceBlocker;
      const approvalMessage = cadence
        ? describePlacementCadence(cadence)
        : `Ready for approval: ${selection?.label ?? proposal?.options[0]?.label}.`;
      const summary =
        !confirmed && scheduleBlocker
          ? scheduleBlocker
          : confirmed
            ? [
                ...report,
                ...(proposal || selection ? [approvalMessage] : []),
                ...(answer.outcome === 'blocked' ||
                answer.outcome === 'needs_clarification'
                  ? [answer.summary]
                  : failures.length && !report.length && !proposal && !selection
                    ? [failures.at(-1)!]
                    : []),
              ].join(' ')
            : answer.outcome === 'completed' ||
                answer.outcome === 'approval_required'
              ? `No requested change was verified. ${failures.at(-1) ?? 'Hagen did not produce an execution receipt or schedule proposal.'}`
              : answer.summary;
      const options = proposal?.options ?? [];
      await this.publishWithFence(run.id, run.leaseToken, {
        basePlanVersionId: proposal?.basePlanVersionId ?? null,
        factRevision: proposal?.factRevision ?? null,
        scheduleProposalId: proposal?.scheduleProposalId ?? null,
        options,
        explanation: {
          summary,
          verifiedSummary: report.length ? report.join(' ') : undefined,
          outcome:
            !confirmed && scheduleBlocker
              ? 'blocked'
              : confirmed ||
                  answer.outcome === 'answered' ||
                  answer.outcome === 'needs_clarification'
                ? answer.outcome
                : 'blocked',
          recommendation:
            !confirmed && scheduleBlocker ? undefined : answer.recommendation,
          needsClarification: answer.outcome === 'needs_clarification',
          clarificationQuestion:
            answer.outcome === 'needs_clarification'
              ? answer.summary
              : undefined,
          receipts,
          selectedOptionPreview: selection,
          undoAction: receipts.some(
            (receipt) => receipt.operation === 'log_study_session',
          )
            ? { type: 'undo_ce_study_sessions', undone: false }
            : undefined,
        },
        model: checkpoint.model ?? 'agent',
        tokenUsage: checkpoint.tokenUsage ?? null,
        alreadyFree: false,
        repairAttempts: repairs,
      });
    } finally {
      finished = true;
      clearInterval(heartbeat);
    }
  }

  private executionSummary(checkpoint: AgentCheckpoint): string[] {
    const results: string[] = [];
    for (const { call, result } of checkpoint.exchanges) {
      if (!('changes' in result) || !result.changes) continue;
      const assignments = result.changes.filter(
        (change) => change.table === 'ce_assignments',
      );
      if (
        call.name === 'log_study_session' ||
        call.name === 'correct_study_session'
      ) {
        for (const change of assignments) {
          results.push(
            `${String(change.updated.resourceName)}: ${String(change.previous?.completedCount)} → ${String(change.updated.completedCount)} of ${String(change.updated.targetCount)}.`,
          );
        }
        const session = result.changes.find(
          (change) => change.table === 'ce_sessions',
        );
        const revisionCount = Number(session?.updated.revisionCount ?? 0);
        const previousCount = Number(session?.previous?.revisionCount ?? 0);
        if (revisionCount !== previousCount) {
          results.push(
            `Revision practice in this session: ${previousCount} → ${revisionCount}.`,
          );
        }
      } else if (call.name === 'complete_first_pass') {
        const chapter = result.changes.find(
          (change) => change.table === 'ce_chapters',
        );
        results.push(
          chapter
            ? `First pass recorded for ${String(chapter.updated.title)}.`
            : 'First-pass completion was already recorded.',
        );
      } else if (result.changes.length) {
        const labels: Record<string, string> = {
          update_assignment: 'Updated the study resource.',
          complete_revision: 'Recorded revision completion.',
          log_placement_session: 'Recorded placement practice.',
          correct_placement_attempt: 'Corrected the placement attempt.',
          create_social_plan: 'Created the social plan.',
          update_social_plan: 'Updated the social plan.',
          log_interaction: 'Recorded the interaction.',
          save_preference: 'Saved the preference.',
        };
        results.push(labels[call.name] ?? 'Verified the requested update.');
      }
    }
    return results;
  }

  private receipts(checkpoint: AgentCheckpoint) {
    return checkpoint.exchanges.flatMap(({ call, result }) =>
      'changes' in result && result.changes
        ? [
            {
              operation: call.name,
              affectedRecords: result.changes,
              validation: 'verified',
              transaction: 'committed',
            },
          ]
        : [],
    );
  }

  async undoRunAction(runId: string) {
    const registry = this.tools.registry();
    const idempotent = await this.database.inTransaction(async (tx) => {
      const [run] = await tx
        .select()
        .from(hagenRuns)
        .where(eq(hagenRuns.id, runId))
        .for('update');
      if (!run) throw new NotFoundException('Hagen run not found.');
      if (run.status !== 'completed')
        throw new ConflictException(
          'Wait for the run to finish before undoing.',
        );
      const validated = run.validatedOutput;
      const undo = validated?.undoAction as
        { type?: string; undone?: boolean } | undefined;
      if (undo?.undone) return true;
      if (undo?.type !== 'undo_ce_study_sessions')
        throw new BadRequestException('This run has no supported undo.');
      const checkpoint = run.contextRefs?.agent as AgentCheckpoint;
      const receipts: Array<Record<string, unknown>> = [];
      for (const { call, result } of checkpoint.exchanges.toReversed()) {
        if (
          call.name !== 'log_study_session' ||
          !('changes' in result) ||
          !result.changes
        )
          continue;
        const session = result.changes.find(
          (entry) => entry.table === 'ce_sessions',
        );
        const items = result.changes.filter(
          (entry) => entry.table === 'ce_session_items',
        );
        if (!session || (!items.length && !session.updated.revisionCount))
          continue;
        const args = {
          sessionId: session.id,
          ...(session.updated.revisionCount ? { revisionCount: 0 } : {}),
          items: items.map((item) => ({
            assignmentId: item.updated.assignmentId,
            inputMode: 'delta',
            value: 0,
          })),
        };
        const correction = await registry.correct_study_session.run(args, {
          key: `hagen:undo:${run.id}:${session.id}`,
          asOf: run.contextCutoff,
          results: [],
        });
        if (
          correction.changes?.some(
            (entry) =>
              (entry.table === 'ce_session_items' &&
                items.find((item) => item.id === entry.id)?.updated
                  .quantityDelta !== entry.previous?.quantityDelta) ||
              (entry.table === 'ce_sessions' &&
                session.updated.revisionCount !==
                  entry.previous?.revisionCount),
          )
        ) {
          throw new ConflictException(
            'A study session has since been corrected. Review its history before undoing.',
          );
        }
        if (
          correction.changes?.some(
            (entry) =>
              entry.table === 'ce_chapters' || entry.table === 'ce_revisions',
          )
        ) {
          throw new ConflictException(
            'Undo would invalidate a later chapter completion. Review the session and confirm the correction separately.',
          );
        }
        receipts.push({
          operation: 'undo_study_session',
          affectedRecords: correction.changes,
          validation: 'verified',
          transaction: 'committed',
        });
      }
      await tx
        .update(hagenRuns)
        .set({
          validatedOutput: {
            ...validated,
            undoAction: { ...undo, undone: true },
            undoReceipts: receipts,
          },
          updatedAt: this.clock.now(),
        })
        .where(eq(hagenRuns.id, runId));
      return false;
    });
    return { idempotent, ...(await this.getRunStatus(runId)) };
  }

  private async publishWithFence(
    runId: string,
    leaseToken: number,
    result: {
      basePlanVersionId: string | null;
      factRevision: string | null;
      scheduleProposalId: string | null;
      options: Array<Record<string, unknown>> | HagenOptionSummary[];
      explanation: Record<string, unknown>;
      model: string;
      tokenUsage: {
        promptTokens?: number;
        completionTokens?: number;
        totalTokens?: number;
      } | null;
      repairAttempts: number;
      alreadyFree: boolean;
    },
  ): Promise<void> {
    await this.database.db.transaction(async (tx) => {
      const [lockedRun] = await tx
        .select()
        .from(hagenRuns)
        .where(
          and(
            eq(hagenRuns.id, runId),
            eq(hagenRuns.leaseToken, leaseToken),
            eq(hagenRuns.status, 'running'),
            gt(hagenRuns.leaseExpiresAt, this.clock.now()),
          ),
        )
        .for('update');

      if (!lockedRun) {
        // Fenced out by newer lease or cancellation
        return;
      }

      let options = result.options as Array<Record<string, unknown>>;
      // Fact-check before publishing a delayed proposal
      if (
        result.basePlanVersionId &&
        result.factRevision &&
        !result.alreadyFree
      ) {
        const currentHead = await this.planningRepo.findCurrentPlanVersion(tx);
        if (!currentHead || currentHead.id !== result.basePlanVersionId) {
          await tx
            .update(hagenRuns)
            .set({
              status: 'failed',
              errorCategory: 'stale_facts',
              sanitizedError:
                'Plan changed while Hagen run was in progress; submit a fresh request.',
              leaseOwner: null,
              leaseExpiresAt: null,
              updatedAt: this.clock.now(),
            })
            .where(eq(hagenRuns.id, runId));
          return;
        }
        const snap = await this.planningRepo.loadPlanSnapshot(currentHead, tx);
        const nowRevision = this.planningService.computeFactRevision(snap);
        if (nowRevision !== result.factRevision) {
          await tx
            .update(hagenRuns)
            .set({
              status: 'failed',
              errorCategory: 'stale_facts',
              sanitizedError:
                'Facts changed while Hagen run was in progress; submit a fresh request.',
              leaseOwner: null,
              leaseExpiresAt: null,
              updatedAt: this.clock.now(),
            })
            .where(eq(hagenRuns.id, runId));
          return;
        }
        if (options.length) {
          options = await this.proposalBuffer(
            options,
            snap.capacities,
            result.scheduleProposalId,
            tx,
          );
        }
      }

      if (
        !result.alreadyFree &&
        result.basePlanVersionId &&
        result.options.length > 0
      ) {
        await tx.insert(hagenProposals).values({
          sourceRunId: runId,
          basePlanVersionId: result.basePlanVersionId,
          factRevision: result.factRevision ?? '',
          scheduleProposalId: result.scheduleProposalId,
          options,
          status: 'pending',
        });
      }

      await tx
        .update(hagenRuns)
        .set({
          status: 'completed',
          lastStep: 'published',
          model: result.model,
          tokenUsage: result.tokenUsage,
          repairAttempts: result.repairAttempts,
          validatedOutput: {
            alreadyFree: result.alreadyFree,
            ...result.explanation,
          },
          errorCategory: null,
          sanitizedError: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: this.clock.now(),
        })
        .where(eq(hagenRuns.id, runId));
    });
  }

  private async handleFailureWithFence(
    runId: string,
    leaseToken: number,
    err: unknown,
  ): Promise<void> {
    const now = this.clock.now();
    if (err instanceof GeminiAdapterError) {
      if (err.category === 'credential') {
        await this.database.db
          .update(hagenRuns)
          .set({
            status: 'paused_credential',
            errorCategory: 'credential',
            sanitizedError: 'Gemini credentials missing or invalid.',
            leaseOwner: null,
            leaseExpiresAt: null,
            updatedAt: now,
          })
          .where(
            and(
              eq(hagenRuns.id, runId),
              eq(hagenRuns.leaseToken, leaseToken),
              eq(hagenRuns.status, 'running'),
            ),
          );
        return;
      }

      if (err.category === 'rate_limit') {
        const until = new Date(
          now.getTime() + Math.max(15_000, err.retryAfterMs ?? 0),
        );
        await this.database.db
          .update(hagenRuns)
          .set({
            status: sql`CASE WHEN ${hagenRuns.status} = 'cancelled' THEN 'cancelled' ELSE 'failed' END`,
            preparedRequest: sql`coalesce(${hagenRuns.preparedRequest}, '{}'::jsonb) || '{"providerCooldownScope":"model_chain"}'::jsonb`,
            errorCategory: 'rate_limit',
            sanitizedError: this.providerCooldownMessage(until),
            nextRetryAt: until,
            leaseOwner: null,
            leaseExpiresAt: null,
            updatedAt: now,
          })
          .where(
            and(
              eq(hagenRuns.id, runId),
              eq(hagenRuns.leaseToken, leaseToken),
              inArray(hagenRuns.status, ['running', 'cancelled']),
            ),
          );
        return;
      }

      if (err.category === 'transient') {
        const [curRow] = await this.database.db
          .select({ attemptCount: hagenRuns.attemptCount })
          .from(hagenRuns)
          .where(eq(hagenRuns.id, runId))
          .limit(1);
        const attempts = curRow?.attemptCount ?? 1;

        if (attempts >= this.maxRetryAttempts) {
          await this.database.db
            .update(hagenRuns)
            .set({
              status: 'failed',
              errorCategory: err.category,
              sanitizedError: `Stopped after ${attempts} attempts (${err.category}). Please try again shortly.`,
              nextRetryAt: null,
              leaseOwner: null,
              leaseExpiresAt: null,
              updatedAt: now,
            })
            .where(
              and(
                eq(hagenRuns.id, runId),
                eq(hagenRuns.leaseToken, leaseToken),
                eq(hagenRuns.status, 'running'),
              ),
            );
          return;
        }

        const expDelayMs = Math.min(
          60_000,
          this.config.hagenRetryBaseMs * Math.pow(2, Math.max(0, attempts - 2)),
        );
        const delayMs = Math.max(expDelayMs, err.retryAfterMs ?? 0);
        await this.database.db
          .update(hagenRuns)
          .set({
            status: 'retry_wait',
            errorCategory: err.category,
            sanitizedError: err.message.slice(0, 200),
            nextRetryAt: new Date(now.getTime() + delayMs),
            leaseOwner: null,
            leaseExpiresAt: null,
            updatedAt: now,
          })
          .where(
            and(
              eq(hagenRuns.id, runId),
              eq(hagenRuns.leaseToken, leaseToken),
              eq(hagenRuns.status, 'running'),
            ),
          );
        return;
      }
    }

    const msg =
      err instanceof GeminiAdapterError
        ? err.message.slice(0, 200)
        : 'Hagen could not finish this request. Any verified actions are listed in the run receipts.';
    await this.database.db
      .update(hagenRuns)
      .set({
        status: 'failed',
        errorCategory:
          err instanceof GeminiAdapterError ? err.category : 'internal',
        sanitizedError: msg,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(hagenRuns.id, runId),
          eq(hagenRuns.leaseToken, leaseToken),
          eq(hagenRuns.status, 'running'),
        ),
      );
  }

  private hashObject(value: unknown): string {
    return crypto
      .createHash('sha256')
      .update(
        JSON.stringify(value, (_key, entry: unknown) =>
          entry && typeof entry === 'object' && !Array.isArray(entry)
            ? Object.fromEntries(
                Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)),
              )
            : entry,
        ),
      )
      .digest('hex');
  }
}
