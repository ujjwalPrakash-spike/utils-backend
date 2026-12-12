import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import * as crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, lte, or, sql } from 'drizzle-orm';
import { ClockService } from '../common/clock.service';
import { AppConfigService } from '../config/app-config.service';
import { DatabaseService } from '../database/database.service';
import {
  ceChapters,
  ceRevisions,
  hagenMemory,
  hagenProposals,
  hagenRuns,
  milestones,
  planVersions,
  type HagenRunRecord,
} from '../database/schema';
import { PlanningRepository } from '../planning/planning.repository';
import { PlanningService } from '../planning/planning.service';
import {
  GEMINI_ADAPTER,
  GeminiAdapterError,
  type GeminiAdapter,
} from './gemini.adapter';
import {
  HagenContextService,
  type EvaluatedHagenContext,
  type HagenOptionSummary,
} from './hagen-context.service';
import { buildHagenLangGraph } from './hagen.graph';
import type {
  ApproveHagenProposalInput,
  CreateHagenRunInput,
} from './hagen.schemas';

@Injectable()
export class HagenService implements OnModuleInit, OnModuleDestroy {
  private readonly workerId = `worker-${crypto.randomUUID().slice(0, 8)}`;
  private pollTimer: NodeJS.Timeout | null = null;
  private activeCount = 0;
  private readonly maxConcurrency = 1;
  private readonly maxRetryAttempts = 5;
  private providerCooldownUntilMs = 0;

  constructor(
    private readonly database: DatabaseService,
    private readonly planningRepo: PlanningRepository,
    private readonly planningService: PlanningService,
    private readonly contextService: HagenContextService,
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
    if (input.clientRequestId) {
      const [existing] = await this.database.db
        .select()
        .from(hagenRuns)
        .where(eq(hagenRuns.clientRequestId, input.clientRequestId))
        .limit(1);
      if (existing) {
        return { idempotent: true, run: existing };
      }
    }

    const currentVersion = await this.planningRepo.findCurrentPlanVersion();
    const asOfDate = this.clock.todayKolkata();

    const [run] = await this.database.db
      .insert(hagenRuns)
      .values({
        trigger: input.trigger,
        originalRequest: input.originalRequest,
        preparedRequest: {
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
      .returning();

    if (input.runInline) {
      await this.tickWorker();
      const refreshed = await this.getRunStatus(run.id);
      return { idempotent: false, ...refreshed };
    }

    return { idempotent: false, run };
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
        validatedOutput: run.validatedOutput,
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
      },
      proposals,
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
      return exists;
    }
    return updated;
  }

  async resumeCredentialPausedRun(runId: string) {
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
    return updated;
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
    return proposal;
  }

  async approveProposal(proposalId: string, input: ApproveHagenProposalInput) {
    const [proposal] = await this.database.db
      .select()
      .from(hagenProposals)
      .where(eq(hagenProposals.id, proposalId))
      .limit(1);
    if (!proposal) {
      throw new NotFoundException(`Hagen proposal "${proposalId}" not found.`);
    }

    const options = proposal.options as unknown as HagenOptionSummary[];
    const selected = options.find((o) => o.optionId === input.optionId);
    if (!selected) {
      throw new BadRequestException(
        `Option "${input.optionId}" not found on proposal "${proposalId}".`,
      );
    }

    if (selected.kind === 'keep_current') {
      const [updated] = await this.database.db
        .update(hagenProposals)
        .set({
          status: 'dismissed',
          selectedOptionId: selected.optionId,
          updatedAt: this.clock.now(),
        })
        .where(eq(hagenProposals.id, proposal.id))
        .returning();
      return { idempotent: false, proposal: updated, plan: null };
    }

    // Structured-event path: reuse PlanningService.approveProposal
    if (proposal.scheduleProposalId) {
      const res = await this.planningService.approveProposal(
        proposal.scheduleProposalId,
        {
          idempotencyKey: input.idempotencyKey,
          approvalReason: input.approvalReason,
        },
      );
      await this.database.db
        .update(hagenProposals)
        .set({
          status: 'applied',
          selectedOptionId: selected.optionId,
          appliedPlanVersionId: res.plan.version.id,
          updatedAt: this.clock.now(),
        })
        .where(eq(hagenProposals.id, proposal.id));
      return { ...res, proposalId: proposal.id };
    }

    // Free-text schedule option: apply transactionally with idempotency & factRevision check
    const approvalInputHash = this.hashObject({
      proposalId,
      optionId: input.optionId,
      approvalReason: input.approvalReason,
    });

    return this.database.db.transaction(async (tx) => {
      const [lockedProposal] = await tx
        .select()
        .from(hagenProposals)
        .where(eq(hagenProposals.id, proposal.id))
        .for('update');

      if (lockedProposal.status === 'applied') {
        const [existingRun] = await tx
          .select()
          .from(hagenRuns)
          .where(eq(hagenRuns.id, lockedProposal.sourceRunId))
          .limit(1);
        const existingKey =
          existingRun?.validatedOutput?.approvalIdempotencyKey;
        const existingHash = existingRun?.validatedOutput?.approvalInputHash;
        if (existingKey === input.idempotencyKey) {
          if (existingHash !== approvalInputHash) {
            throw new ConflictException(
              'Approval idempotencyKey was already used with different input.',
            );
          }
          const [appliedVer] = await tx
            .select()
            .from(planVersions)
            .where(eq(planVersions.id, lockedProposal.appliedPlanVersionId!))
            .limit(1);
          const snap = await this.planningRepo.loadPlanSnapshot(appliedVer, tx);
          return {
            idempotent: true,
            proposalId: lockedProposal.id,
            plan: snap,
          };
        }
        throw new ConflictException('Hagen proposal has already been applied.');
      }

      if (lockedProposal.status !== 'pending') {
        throw new ConflictException(
          `Hagen proposal cannot be approved in status "${lockedProposal.status}".`,
        );
      }

      const [baseVer] = await tx
        .select()
        .from(planVersions)
        .where(eq(planVersions.id, lockedProposal.basePlanVersionId))
        .for('update');
      const [currentHead] = await tx
        .select()
        .from(planVersions)
        .where(eq(planVersions.isCurrent, true))
        .for('update');

      if (!currentHead || !baseVer || !baseVer.isCurrent) {
        await tx
          .update(hagenProposals)
          .set({ status: 'stale', updatedAt: this.clock.now() })
          .where(eq(hagenProposals.id, lockedProposal.id));
        throw new ConflictException(
          'Hagen proposal is stale because a newer plan version is active.',
        );
      }

      const snapshot = await this.planningRepo.loadPlanSnapshot(
        currentHead,
        tx,
      );
      const currentFactRevision =
        this.planningService.computeFactRevision(snapshot);
      if (currentFactRevision !== lockedProposal.factRevision) {
        await tx
          .update(hagenProposals)
          .set({ status: 'stale', updatedAt: this.clock.now() })
          .where(eq(hagenProposals.id, lockedProposal.id));
        throw new ConflictException(
          'Hagen proposal is stale because plan facts changed.',
        );
      }

      const output = selected.schedulerOutput!;
      const newVersion =
        await this.planningService.commitApprovedPlanVersionInTx(tx, {
          currentHead,
          snapshot,
          output,
          approvalReason: input.approvalReason,
          freedDates: selected.datesFreed,
        });

      await tx
        .update(hagenProposals)
        .set({
          status: 'applied',
          selectedOptionId: selected.optionId,
          appliedPlanVersionId: newVersion.id,
          updatedAt: this.clock.now(),
        })
        .where(eq(hagenProposals.id, lockedProposal.id));

      await tx
        .update(hagenRuns)
        .set({
          validatedOutput: sql`COALESCE(${hagenRuns.validatedOutput}, '{}'::jsonb) || ${JSON.stringify({ approvalIdempotencyKey: input.idempotencyKey, approvalInputHash })}::jsonb`,
        })
        .where(eq(hagenRuns.id, lockedProposal.sourceRunId));

      await this.planningRepo.appendChangeEvent(tx, {
        entityType: 'plan_version',
        entityId: newVersion.id,
        action: 'schedule_approved',
        proposalId: lockedProposal.id,
        beforePayload: { versionNumber: currentHead.versionNumber },
        afterPayload: {
          versionNumber: newVersion.versionNumber,
          datesFreed: selected.datesFreed,
        },
        reason: input.approvalReason,
      });

      const nextSnap = await this.planningRepo.loadPlanSnapshot(newVersion, tx);
      return {
        idempotent: false,
        proposalId: lockedProposal.id,
        plan: nextSnap,
      };
    });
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
    if (
      this.config.nodeEnv !== 'test' &&
      now.getTime() < this.providerCooldownUntilMs
    ) {
      return null;
    }
    const leaseExpiresAt = new Date(now.getTime() + this.config.hagenLeaseMs);

    return this.database.db.transaction(async (tx) => {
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
        .orderBy(asc(hagenRuns.createdAt))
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

  private async executeClaimedRun(run: HagenRunRecord): Promise<void> {
    const leaseToken = run.leaseToken;

    try {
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

          if (rev && rev.proposalId) {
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
      }

      // Reuse saved preparation if already prepared on an earlier attempt
      const savedPrep = run.preparedRequest as {
        prepared?: boolean;
        evaluated?: EvaluatedHagenContext;
        targetDates?: string[];
      } | null;

      let evaluated: EvaluatedHagenContext;

      if (savedPrep?.prepared && savedPrep.evaluated) {
        evaluated = savedPrep.evaluated;
      } else {
        let inheritedDates: string[] = [];
        let inheritedChapterId: string | null = null;
        let inheritedProposalId: string | null = null;
        let inheritedClarificationRequest: string | null = null;
        if (run.parentRunId) {
          const [parentRun] = await this.database.db
            .select()
            .from(hagenRuns)
            .where(eq(hagenRuns.id, run.parentRunId))
            .limit(1);
          const parentPrep = parentRun?.preparedRequest as {
            targetDates?: string[];
            evaluated?: EvaluatedHagenContext;
          } | null;
          inheritedDates =
            parentPrep?.evaluated?.targetDates ?? parentPrep?.targetDates ?? [];
          inheritedChapterId = parentPrep?.evaluated?.chapterId ?? null;
          if (!inheritedChapterId && parentRun?.parentRunId) {
            const [grandParent] = await this.database.db
              .select({ preparedRequest: hagenRuns.preparedRequest })
              .from(hagenRuns)
              .where(eq(hagenRuns.id, parentRun.parentRunId))
              .limit(1);
            const gpPrep = grandParent?.preparedRequest as {
              evaluated?: EvaluatedHagenContext;
            } | null;
            inheritedChapterId = gpPrep?.evaluated?.chapterId ?? null;
          }
          if (parentPrep?.evaluated?.needsClarification && parentRun?.originalRequest) {
            inheritedClarificationRequest = parentRun.originalRequest;
          }
          const [parentProp] = await this.database.db
            .select({ id: hagenProposals.id })
            .from(hagenProposals)
            .where(eq(hagenProposals.sourceRunId, run.parentRunId))
            .orderBy(desc(hagenProposals.createdAt))
            .limit(1);
          inheritedProposalId = parentProp?.id ?? null;
        }

        evaluated = await this.contextService.prepareAndEvaluateFreeText({
          originalRequest: run.originalRequest,
          asOfDate: run.contextCutoff,
          inheritedDates,
          inheritedChapterId,
          inheritedProposalId,
          inheritedClarificationRequest,
          explicitDates: savedPrep?.targetDates ?? undefined,
        });

        // Persist prepared step with lease fencing before calling Gemini
        const persisted = await this.savePreparedWithFence(
          run.id,
          leaseToken,
          evaluated,
        );
        if (!persisted) return;
      }

      if (evaluated.needsClarification) {
        await this.publishWithFence(run.id, leaseToken, {
          basePlanVersionId: evaluated.basePlanVersionId,
          factRevision: evaluated.factRevision,
          scheduleProposalId: null,
          options: [],
          explanation: {
            intent: evaluated.intent,
            needsClarification: true,
            clarificationQuestion: evaluated.clarificationQuestion,
            summary: evaluated.clarificationQuestion,
          },
          model: 'deterministic-policy',
          tokenUsage: null,
          repairAttempts: 0,
          alreadyFree: false,
        });
        return;
      }

      const graph = buildHagenLangGraph({
        geminiAdapter: this.geminiAdapter,
        onStep: async (step) => {
          await this.database.db
            .update(hagenRuns)
            .set({ lastStep: step, updatedAt: this.clock.now() })
            .where(
              and(
                eq(hagenRuns.id, run.id),
                eq(hagenRuns.leaseToken, leaseToken),
                eq(hagenRuns.status, 'running'),
              ),
            );
        },
      });

      const finalState = await graph.invoke({
        runId: run.id,
        trigger: run.trigger,
        originalRequest: run.originalRequest,
        asOfDate: run.contextCutoff,
        intent: evaluated.intent,
        alreadyFree: evaluated.alreadyFree,
        missingPlan: evaluated.missingPlan,
        targetDates: evaluated.targetDates,
        compactContext: evaluated.compactContext,
        deterministicSummary: evaluated.deterministicSummary,
        deterministicRecommendation: evaluated.deterministicRecommendation,
        options: evaluated.options,
        explanation: null,
        model: null,
        tokenUsage: null,
        repairAttempts: run.repairAttempts,
      });

      const shouldCreateProposal =
        !evaluated.alreadyFree &&
        !evaluated.missingPlan &&
        !evaluated.readOnlySimulation &&
        !evaluated.selectedOptionPreview &&
        evaluated.options.length > 0;

      await this.publishWithFence(run.id, leaseToken, {
        basePlanVersionId: evaluated.basePlanVersionId,
        factRevision: evaluated.factRevision,
        scheduleProposalId: null,
        options: shouldCreateProposal ? evaluated.options : [],
        explanation: {
          ...finalState.explanation!,
          intent: evaluated.intent,
          missingPlan: evaluated.missingPlan,
          readOnlySimulation: evaluated.readOnlySimulation,
          singleOptionReason: evaluated.singleOptionReason,
          undoAction: evaluated.undoAction,
          selectedOptionPreview: evaluated.selectedOptionPreview,
          dateRange: evaluated.dateRange,
          simulatedOptions: evaluated.readOnlySimulation
            ? evaluated.options.map((o) => ({
                optionId: o.optionId,
                label: o.label,
                kind: o.kind,
                datesFreed: o.datesFreed,
                bufferDaysConsumed: o.bufferDaysConsumed,
                remainingBufferDays: o.remainingBufferDays,
                protectedConflicts: o.protectedConflicts,
                movedMilestones: o.movedMilestones,
              }))
            : undefined,
        },
        model: finalState.model ?? 'unknown',
        tokenUsage: finalState.tokenUsage,
        repairAttempts: finalState.repairAttempts ?? 0,
        alreadyFree: evaluated.alreadyFree,
        parentRunId: run.parentRunId,
      });
    } catch (err: unknown) {
      await this.handleFailureWithFence(run.id, leaseToken, err);
    }
  }

  async undoRunAction(runId: string) {
    const [run] = await this.database.db
      .select()
      .from(hagenRuns)
      .where(eq(hagenRuns.id, runId))
      .limit(1);
    if (!run) {
      throw new NotFoundException(`Hagen run "${runId}" not found.`);
    }

    const validated = run.validatedOutput as {
      undoAction?: {
        type?: string;
        chapterId?: string;
        previousFirstPassCompletedOn?: string | null;
        milestoneId?: string | null;
        previousMilestoneStatus?: string;
        previousMilestoneCompletedOn?: string | null;
        savedMemoryId?: string | null;
        undone?: boolean;
      } | null;
    } | null;

    const undo = validated?.undoAction;
    if (!undo || undo.type !== 'undo_ce_chapter_completion' || !undo.chapterId) {
      throw new BadRequestException('No undoable action on this Hagen run.');
    }
    if (undo.undone) {
      return { idempotent: true, run };
    }

    const now = this.clock.now();
    await this.database.db.transaction(async (tx) => {
      await tx
        .update(ceChapters)
        .set({
          firstPassCompletedOn: undo.previousFirstPassCompletedOn ?? null,
          updatedAt: now,
        })
        .where(eq(ceChapters.id, undo.chapterId!));

      if (undo.milestoneId) {
        await tx
          .update(milestones)
          .set({
            status: undo.previousMilestoneStatus ?? 'pending',
            completedOn: undo.previousMilestoneCompletedOn ?? null,
            updatedAt: now,
          })
          .where(eq(milestones.id, undo.milestoneId));
      }

      if (undo.savedMemoryId) {
        await tx
          .update(hagenMemory)
          .set({ confirmationStatus: 'retired', updatedAt: now })
          .where(eq(hagenMemory.id, undo.savedMemoryId));
      }

      await tx
        .update(hagenRuns)
        .set({
          validatedOutput: {
            ...validated,
            undoAction: { ...undo, undone: true },
          },
          updatedAt: now,
        })
        .where(eq(hagenRuns.id, run.id));
    });

    const refreshed = await this.getRunStatus(run.id);
    return { idempotent: false, ...refreshed };
  }

  private async savePreparedWithFence(
    runId: string,
    leaseToken: number,
    evaluated: EvaluatedHagenContext,
  ): Promise<boolean> {
    const updated = await this.database.db
      .update(hagenRuns)
      .set({
        lastStep: 'prepared',
        preparedRequest: {
          prepared: true,
          targetDates: evaluated.targetDates,
          alreadyFree: evaluated.alreadyFree,
          basePlanVersionId: evaluated.basePlanVersionId,
          factRevision: evaluated.factRevision,
          options: evaluated.options,
          compactContext: evaluated.compactContext,
          evaluated,
        },
        contextRefs: evaluated.contextRefs,
        updatedAt: this.clock.now(),
      })
      .where(
        and(
          eq(hagenRuns.id, runId),
          eq(hagenRuns.leaseToken, leaseToken),
          eq(hagenRuns.status, 'running'),
        ),
      )
      .returning({ id: hagenRuns.id });
    return updated.length > 0;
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
      parentRunId?: string | null;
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
          ),
        )
        .for('update');

      if (!lockedRun) {
        // Fenced out by newer lease or cancellation
        return;
      }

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
      }

      if (
        result.parentRunId &&
        !result.alreadyFree &&
        result.options.length > 0
      ) {
        await tx
          .update(hagenProposals)
          .set({ status: 'superseded', updatedAt: this.clock.now() })
          .where(
            and(
              eq(hagenProposals.sourceRunId, result.parentRunId),
              eq(hagenProposals.status, 'pending'),
            ),
          );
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
          options: result.options as Array<Record<string, unknown>>,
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

      if (err.category === 'transient' || err.category === 'rate_limit') {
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
        if (err.category === 'rate_limit') {
          this.providerCooldownUntilMs =
            now.getTime() + Math.max(15_000, delayMs);
        }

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
      err instanceof Error ? err.message.slice(0, 200) : 'Hagen run failed';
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
      .update(JSON.stringify(value))
      .digest('hex');
  }
}
