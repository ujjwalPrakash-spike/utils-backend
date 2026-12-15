import {
  canonicalSolveDates,
  curriculum,
  curriculumRank,
  problemKey,
} from '../placement/placement-curriculum';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import * as crypto from 'node:crypto';
import { and, eq, inArray, lte } from 'drizzle-orm';
import type { DrizzleDatabase } from '../database/database.service';
import {
  ceRevisions,
  changeEvents,
  dayCapacity,
  dsaAttempts,
  dsaProblems,
  dsaSheets,
  type DayCapacityRecord,
  goals,
  milestoneDependencies,
  milestones,
  milestoneSchedule,
  planVersions,
  type PlanVersionRecord,
  progressEntries,
  scheduleProposals,
} from '../database/schema';
import {
  compareDates,
  diffDays,
  fromHalfUnits,
  toHalfUnits,
  todayInKolkata,
} from './date-utils';
import {
  type ApproveProposalInput,
  type CalendarQueryInput,
  type CorrectProgressInput,
  type CreateBasePlanInput,
  type LogProgressInput,
  type UpdateCapacityInput,
} from './planning.schemas';
import {
  PlanningRepository,
  type PlanSnapshotData,
} from './planning.repository';
import {
  computeSchedule,
  type MilestonePolicy,
  type MilestoneStatus,
  type SchedulerInput,
  type SchedulerOutput,
} from './scheduler';
import { studyCapacity } from './study-capacity';
import type { PlacementCadence } from './placement-cadence';

@Injectable()
export class PlanningService {
  constructor(private readonly repo: PlanningRepository) {}

  async createBasePlan(input: CreateBasePlanInput) {
    return this.repo.db.transaction(async (tx) => {
      const existingBase = await this.repo.findBasePlanVersion(tx);
      if (existingBase) {
        throw new ConflictException(
          'Base Plan already exists and is immutable.',
        );
      }

      // Validate goalIndex & unique milestone codes before DB writes
      const codeSet = new Set<string>();
      for (const m of input.milestones) {
        if (codeSet.has(m.code)) {
          throw new BadRequestException(
            `Duplicate milestone code "${m.code}".`,
          );
        }
        codeSet.add(m.code);
        if (m.goalIndex < 0 || m.goalIndex >= input.goals.length) {
          throw new BadRequestException(
            `Milestone "${m.code}" references invalid goalIndex ${m.goalIndex}.`,
          );
        }
      }

      const [version] = await tx
        .insert(planVersions)
        .values({
          versionNumber: 1,
          kind: 'base',
          parentVersionId: null,
          isCurrent: true,
          approvalReason: input.approvalReason,
        })
        .returning();

      const insertedGoals = await tx
        .insert(goals)
        .values(
          input.goals.map((g) => ({
            workspace: g.workspace,
            title: g.title,
            outcome: g.outcome,
            targetDate: g.targetDate,
            isProtected: g.isProtected,
            successCriteria: g.successCriteria ?? null,
          })),
        )
        .returning();

      const insertedMilestones = await tx
        .insert(milestones)
        .values(
          input.milestones.map((m) => ({
            goalId: insertedGoals[m.goalIndex].id,
            code: m.code,
            title: m.title,
            kind: m.kind,
            completionRule: m.completionRule,
            status: 'pending',
          })),
        )
        .returning();

      const milestoneByCode = new Map(
        insertedMilestones.map((m) => [m.code, m]),
      );

      for (const dep of input.dependencies) {
        if (
          !milestoneByCode.has(dep.predecessorCode) ||
          !milestoneByCode.has(dep.successorCode)
        ) {
          throw new BadRequestException(
            `Dependency references unknown milestone (${dep.predecessorCode} -> ${dep.successorCode}).`,
          );
        }
        if (dep.predecessorCode === dep.successorCode) {
          throw new UnprocessableEntityException({
            message: `Self-dependency is not allowed (${dep.predecessorCode}).`,
            conflicts: [
              {
                type: 'dependency_cycle',
                message: `Milestone ${dep.predecessorCode} cannot depend on itself.`,
              },
            ],
          });
        }
      }

      // Run deterministic baseline scheduler to validate feasibility, cycles, and capacity
      const schedulerInput: SchedulerInput = {
        mode: 'baseline',
        goals: insertedGoals.map((g) => ({
          id: g.id,
          title: g.title,
          targetDate: g.targetDate,
          isProtected: g.isProtected,
        })),
        milestones: input.milestones.map((m) => {
          const row = milestoneByCode.get(m.code)!;
          return {
            id: row.id,
            code: m.code,
            title: m.title,
            goalId: row.goalId,
            kind: m.kind,
            status: 'pending',
            completedOn: null,
            startDate: m.startDate,
            dueDate: m.dueDate,
            originalEstimateDays: m.estimateDays,
            remainingEstimateDays: m.estimateDays,
            policy: m.policy,
            allocatedDays: {},
          };
        }),
        dependencies: input.dependencies.map((d) => ({
          predecessorId: milestoneByCode.get(d.predecessorCode)!.id,
          successorId: milestoneByCode.get(d.successorCode)!.id,
        })),
        capacities: input.capacities.map(studyCapacity),
      };

      const scheduleOutput = computeSchedule(schedulerInput);
      if (!scheduleOutput.ok) {
        throw new UnprocessableEntityException({
          message:
            scheduleOutput.conflicts[0]?.message ??
            'Proposed Base Plan is infeasible.',
          conflicts: scheduleOutput.conflicts,
        });
      }

      const scheduledById = new Map(
        scheduleOutput.milestones.map((s) => [s.milestoneId, s]),
      );

      await tx.insert(milestoneSchedule).values(
        input.milestones.map((m) => {
          const row = milestoneByCode.get(m.code)!;
          const scheduled = scheduledById.get(row.id)!;
          return {
            planVersionId: version.id,
            milestoneId: row.id,
            startDate: scheduled.startDate,
            dueDate: scheduled.dueDate,
            originalEstimateDays: String(m.estimateDays),
            remainingEstimateDays: String(m.estimateDays),
            policy: m.policy,
            allocatedDays: scheduled.allocatedDays,
          };
        }),
      );

      if (input.dependencies.length > 0) {
        await tx.insert(milestoneDependencies).values(
          input.dependencies.map((d) => ({
            planVersionId: version.id,
            predecessorId: milestoneByCode.get(d.predecessorCode)!.id,
            successorId: milestoneByCode.get(d.successorCode)!.id,
          })),
        );
      }

      await tx.insert(dayCapacity).values(
        schedulerInput.capacities.map((c) => ({
          planVersionId: version.id,
          date: c.date,
          capacityUnits: String(c.capacityUnits),
          purpose: c.purpose,
          consumedAsContingency: false,
        })),
      );

      await this.repo.appendChangeEvent(tx, {
        entityType: 'plan_version',
        entityId: version.id,
        action: 'base_plan_created',
        afterPayload: {
          versionNumber: version.versionNumber,
          milestoneCount: insertedMilestones.length,
        },
        reason: input.approvalReason,
      });

      const snapshot = await this.repo.loadPlanSnapshot(version, tx);
      return this.formatSnapshot(snapshot);
    });
  }

  async getBasePlan() {
    const version = await this.repo.findBasePlanVersion();
    if (!version) {
      throw new NotFoundException('Base Plan has not been created yet.');
    }
    const snapshot = await this.repo.loadPlanSnapshot(version);
    return this.formatSnapshot(snapshot);
  }

  async getCurrentPlan() {
    const version = await this.repo.findCurrentPlanVersion();
    if (!version) {
      throw new NotFoundException('No active Current Plan found.');
    }
    const snapshot = await this.repo.loadPlanSnapshot(version);
    return this.formatSnapshot(snapshot);
  }

  async compareCurrentWithBase() {
    const [baseVersion, currentVersion] = await Promise.all([
      this.repo.findBasePlanVersion(),
      this.repo.findCurrentPlanVersion(),
    ]);
    if (!baseVersion || !currentVersion) {
      throw new NotFoundException('Base Plan and Current Plan are required.');
    }

    const [baseSnap, currentSnap, postponementEvents] = await Promise.all([
      this.repo.loadPlanSnapshot(baseVersion),
      this.repo.loadPlanSnapshot(currentVersion),
      this.repo.db
        .select({ entityId: changeEvents.entityId })
        .from(changeEvents)
        .where(eq(changeEvents.action, 'postponement')),
    ]);

    const postponementCountByMilestone = new Map<string, number>();
    for (const ev of postponementEvents) {
      postponementCountByMilestone.set(
        ev.entityId,
        (postponementCountByMilestone.get(ev.entityId) ?? 0) + 1,
      );
    }

    const baseSchedById = new Map(
      baseSnap.schedules.map((s) => [s.milestoneId, s]),
    );
    const currentSchedById = new Map(
      currentSnap.schedules.map((s) => [s.milestoneId, s]),
    );

    const milestoneComparisons = currentSnap.milestones.map((m) => {
      const baseSched = baseSchedById.get(m.id);
      const currSched = currentSchedById.get(m.id);
      const agreedDeadline = baseSched?.dueDate ?? null;
      const completedLate = Boolean(
        agreedDeadline &&
        m.completedOn &&
        compareDates(m.completedOn, agreedDeadline) > 0,
      );
      const daysLate =
        completedLate && agreedDeadline && m.completedOn
          ? diffDays(agreedDeadline, m.completedOn)
          : 0;
      const postponementCount = postponementCountByMilestone.get(m.id) ?? 0;

      return {
        milestoneId: m.id,
        code: m.code,
        title: m.title,
        status: m.status,
        agreedDeadline,
        completedOn: m.completedOn,
        completedLate,
        daysLate,
        postponementCount,
        wasPostponed: postponementCount > 0,
        base: baseSched
          ? {
              startDate: baseSched.startDate,
              dueDate: baseSched.dueDate,
              estimateDays: Number(baseSched.originalEstimateDays),
            }
          : null,
        current: currSched
          ? {
              startDate: currSched.startDate,
              dueDate: currSched.dueDate,
              remainingEstimateDays: Number(currSched.remainingEstimateDays),
            }
          : null,
        moved:
          Boolean(baseSched && currSched) &&
          (baseSched!.startDate !== currSched!.startDate ||
            baseSched!.dueDate !== currSched!.dueDate),
      };
    });

    const consumedContingencyDates = currentSnap.capacities
      .filter((c) => c.consumedAsContingency)
      .map((c) => c.date);

    return {
      baseVersionNumber: baseVersion.versionNumber,
      currentVersionNumber: currentVersion.versionNumber,
      consumedContingencyDates,
      milestones: milestoneComparisons,
    };
  }

  async logProgress(input: LogProgressInput) {
    return this.repo.db.transaction(async (tx) =>
      this.applyMilestoneProgressInTx(tx, input),
    );
  }

  /**
   * Reusable transactional progress writer for both Planning and CE Prep.
   */
  async applyMilestoneProgressInTx(
    tx: DrizzleDatabase,
    input: LogProgressInput,
  ) {
    const inputHash = this.hashObject({
      milestoneCode: input.milestoneCode,
      kind: input.kind,
      actualDate: input.actualDate,
      unitsDelta: input.unitsDelta,
      remainingEstimateOverride: input.remainingEstimateOverride ?? null,
      completed: input.completed,
      note: input.note ?? null,
    });

    const existingEntry = await this.repo.findProgressByClientRequestId(
      input.clientRequestId,
      tx,
    );
    if (existingEntry) {
      if (existingEntry.inputHash !== inputHash) {
        throw new ConflictException(
          'clientRequestId was already used with different progress input.',
        );
      }
      const [milestoneRow] = await tx
        .select()
        .from(milestones)
        .where(eq(milestones.id, existingEntry.milestoneId))
        .limit(1);
      return {
        idempotent: true,
        entry: existingEntry,
        milestone: milestoneRow,
      };
    }

    const currentVersion = await this.repo.lockCurrentPlanVersion(tx);
    if (!currentVersion) {
      throw new NotFoundException('No active Current Plan found.');
    }

    const milestoneRows = await tx
      .select()
      .from(milestones)
      .where(eq(milestones.code, input.milestoneCode))
      .for('update');
    const milestone = milestoneRows[0];
    if (!milestone) {
      throw new NotFoundException(
        `Milestone "${input.milestoneCode}" not found.`,
      );
    }

    const [scheduleRow] = await tx
      .select()
      .from(milestoneSchedule)
      .where(
        and(
          eq(milestoneSchedule.planVersionId, currentVersion.id),
          eq(milestoneSchedule.milestoneId, milestone.id),
        ),
      )
      .for('update');

    if (!scheduleRow) {
      throw new NotFoundException(
        `Schedule for milestone "${input.milestoneCode}" not found on current plan.`,
      );
    }

    const now = new Date();
    const prevCompletedUnits = Number(milestone.completedUnits);
    const nextCompletedUnits = fromHalfUnits(
      toHalfUnits(prevCompletedUnits) + toHalfUnits(input.unitsDelta),
    );
    const prevRemaining = Number(scheduleRow.remainingEstimateDays);

    let nextRemaining = prevRemaining;
    let nextStatus: MilestoneStatus = milestone.status as MilestoneStatus;
    let nextCompletedOn = milestone.completedOn;

    if (input.completed) {
      nextStatus = 'completed';
      nextCompletedOn = input.actualDate;
      nextRemaining = 0;
    } else {
      nextStatus = nextCompletedUnits > 0 ? 'in_progress' : 'pending';
      if (input.remainingEstimateOverride !== undefined) {
        nextRemaining = input.remainingEstimateOverride;
      } else if (input.unitsDelta > 0) {
        nextRemaining = Math.max(
          0,
          fromHalfUnits(
            toHalfUnits(prevRemaining) - toHalfUnits(input.unitsDelta),
          ),
        );
      }
    }

    const [entry] = await tx
      .insert(progressEntries)
      .values({
        milestoneId: milestone.id,
        kind: input.kind,
        actualDate: input.actualDate,
        unitsDelta: String(input.unitsDelta),
        remainingEstimateOverride:
          input.remainingEstimateOverride !== undefined
            ? String(input.remainingEstimateOverride)
            : null,
        completed: input.completed,
        note: input.note ?? null,
        clientRequestId: input.clientRequestId,
        inputHash,
      })
      .returning();

    const [updatedMilestone] = await tx
      .update(milestones)
      .set({
        status: nextStatus,
        completedOn: nextCompletedOn,
        completedUnits: String(nextCompletedUnits),
        updatedAt: now,
      })
      .where(eq(milestones.id, milestone.id))
      .returning();

    await tx
      .update(milestoneSchedule)
      .set({
        remainingEstimateDays: String(nextRemaining),
        remainingEstimateAppliesAt: now,
      })
      .where(eq(milestoneSchedule.id, scheduleRow.id));

    await this.repo.appendChangeEvent(tx, {
      entityType: 'milestone',
      entityId: milestone.id,
      action:
        input.kind === 'correction' ? 'progress_corrected' : 'progress_logged',
      beforePayload: {
        status: milestone.status,
        completedOn: milestone.completedOn,
        completedUnits: prevCompletedUnits,
        remainingEstimateDays: prevRemaining,
      },
      afterPayload: {
        status: nextStatus,
        completedOn: nextCompletedOn,
        completedUnits: nextCompletedUnits,
        remainingEstimateDays: nextRemaining,
      },
      reason: input.note ?? null,
    });

    return {
      idempotent: false,
      entry,
      milestone: updatedMilestone,
      remainingEstimateDays: nextRemaining,
    };
  }

  async correctProgress(progressEntryId: string, input: CorrectProgressInput) {
    const inputHash = this.hashObject({
      progressEntryId,
      unitsDelta: input.unitsDelta,
      actualDate: input.actualDate ?? null,
      completed: input.completed ?? null,
      note: input.note ?? null,
    });

    return this.repo.db.transaction(async (tx) => {
      const existingCorrection = await this.repo.findProgressByClientRequestId(
        input.clientRequestId,
        tx,
      );
      if (existingCorrection) {
        if (existingCorrection.inputHash !== inputHash) {
          throw new ConflictException(
            'clientRequestId was already used with different correction input.',
          );
        }
        const [milestoneRow] = await tx
          .select()
          .from(milestones)
          .where(eq(milestones.id, existingCorrection.milestoneId))
          .limit(1);
        return {
          idempotent: true,
          entry: existingCorrection,
          milestone: milestoneRow,
        };
      }

      const targetRows = await tx
        .select()
        .from(progressEntries)
        .where(eq(progressEntries.id, progressEntryId))
        .for('update');
      const targetEntry = targetRows[0];
      if (!targetEntry) {
        throw new NotFoundException(
          `Progress entry "${progressEntryId}" not found.`,
        );
      }

      const currentVersion = await this.repo.lockCurrentPlanVersion(tx);
      if (!currentVersion) {
        throw new NotFoundException('No active Current Plan found.');
      }

      const [milestone] = await tx
        .select()
        .from(milestones)
        .where(eq(milestones.id, targetEntry.milestoneId))
        .for('update');

      const [scheduleRow] = await tx
        .select()
        .from(milestoneSchedule)
        .where(
          and(
            eq(milestoneSchedule.planVersionId, currentVersion.id),
            eq(milestoneSchedule.milestoneId, milestone.id),
          ),
        )
        .for('update');

      const now = new Date();
      const oldEntryUnits = Number(targetEntry.unitsDelta);
      const deltaDiffHalf =
        toHalfUnits(input.unitsDelta) - toHalfUnits(oldEntryUnits);

      const prevCompletedUnits = Number(milestone.completedUnits);
      const nextCompletedUnits = Math.max(
        0,
        fromHalfUnits(toHalfUnits(prevCompletedUnits) + deltaDiffHalf),
      );
      const prevRemaining = Number(scheduleRow.remainingEstimateDays);
      const originalEst = Number(scheduleRow.originalEstimateDays);
      const nextRemaining = Math.min(
        originalEst,
        Math.max(0, fromHalfUnits(toHalfUnits(prevRemaining) - deltaDiffHalf)),
      );

      const nextCompleted = input.completed ?? targetEntry.completed;
      const nextActualDate = input.actualDate ?? targetEntry.actualDate;
      const nextStatus: MilestoneStatus = nextCompleted
        ? 'completed'
        : nextCompletedUnits > 0
          ? 'in_progress'
          : 'pending';
      const nextCompletedOn = nextCompleted ? nextActualDate : null;

      // Record a new correction entry for idempotency & auditability
      const [correctionEntry] = await tx
        .insert(progressEntries)
        .values({
          milestoneId: milestone.id,
          kind: 'correction',
          actualDate: nextActualDate,
          unitsDelta: String(fromHalfUnits(deltaDiffHalf)),
          completed: nextCompleted,
          note:
            input.note ??
            `Correction of entry ${progressEntryId} (${oldEntryUnits} -> ${input.unitsDelta})`,
          clientRequestId: input.clientRequestId,
          inputHash,
        })
        .returning();

      const [updatedMilestone] = await tx
        .update(milestones)
        .set({
          status: nextStatus,
          completedOn: nextCompletedOn,
          completedUnits: String(nextCompletedUnits),
          updatedAt: now,
        })
        .where(eq(milestones.id, milestone.id))
        .returning();

      await tx
        .update(milestoneSchedule)
        .set({
          remainingEstimateDays: String(nextRemaining),
          remainingEstimateAppliesAt: now,
        })
        .where(eq(milestoneSchedule.id, scheduleRow.id));

      await this.repo.appendChangeEvent(tx, {
        entityType: 'progress_entry',
        entityId: targetEntry.id,
        action: 'progress_corrected',
        beforePayload: {
          unitsDelta: oldEntryUnits,
          actualDate: targetEntry.actualDate,
          completed: targetEntry.completed,
          milestoneCompletedUnits: prevCompletedUnits,
          remainingEstimateDays: prevRemaining,
        },
        afterPayload: {
          unitsDelta: input.unitsDelta,
          actualDate: nextActualDate,
          completed: nextCompleted,
          milestoneCompletedUnits: nextCompletedUnits,
          remainingEstimateDays: nextRemaining,
        },
        reason: input.note ?? null,
      });

      return {
        idempotent: false,
        entry: correctionEntry,
        milestone: updatedMilestone,
        remainingEstimateDays: nextRemaining,
      };
    });
  }

  async updateCurrentCapacity(input: UpdateCapacityInput) {
    input = { ...input, ...studyCapacity(input) };
    return this.repo.db.transaction(async (tx) => {
      let currentVersion = await this.repo.lockCurrentPlanVersion(tx);
      if (!currentVersion) {
        throw new NotFoundException('No active Current Plan found.');
      }

      // Never mutate day_capacity on the immutable Base Plan row
      if (currentVersion.kind === 'base') {
        const baseSnap = await this.repo.loadPlanSnapshot(currentVersion, tx);
        await tx
          .update(planVersions)
          .set({ isCurrent: false })
          .where(eq(planVersions.id, currentVersion.id));

        const [forkedVersion] = await tx
          .insert(planVersions)
          .values({
            versionNumber: currentVersion.versionNumber + 1,
            kind: 'approved',
            parentVersionId: currentVersion.id,
            isCurrent: true,
            approvalReason: input.reason ?? 'Capacity adjustment',
          })
          .returning();

        if (baseSnap.schedules.length > 0) {
          await tx.insert(milestoneSchedule).values(
            baseSnap.schedules.map((s) => ({
              planVersionId: forkedVersion.id,
              milestoneId: s.milestoneId,
              startDate: s.startDate,
              dueDate: s.dueDate,
              originalEstimateDays: s.originalEstimateDays,
              remainingEstimateDays: s.remainingEstimateDays,
              remainingEstimateAppliesAt: s.remainingEstimateAppliesAt,
              policy: s.policy,
              allocatedDays: s.allocatedDays,
            })),
          );
        }
        if (baseSnap.dependencies.length > 0) {
          await tx.insert(milestoneDependencies).values(
            baseSnap.dependencies.map((d) => ({
              planVersionId: forkedVersion.id,
              predecessorId: d.predecessorId,
              successorId: d.successorId,
            })),
          );
        }
        if (baseSnap.capacities.length > 0) {
          await tx.insert(dayCapacity).values(
            baseSnap.capacities.map((c) => ({
              planVersionId: forkedVersion.id,
              date: c.date,
              capacityUnits: c.capacityUnits,
              purpose: c.purpose,
              consumedAsContingency: c.consumedAsContingency,
            })),
          );
        }
        currentVersion = forkedVersion;
      }

      const [existing] = await tx
        .select()
        .from(dayCapacity)
        .where(
          and(
            eq(dayCapacity.planVersionId, currentVersion.id),
            eq(dayCapacity.date, input.date),
          ),
        )
        .for('update');

      const now = new Date();
      let updatedRow: DayCapacityRecord;
      if (existing) {
        [updatedRow] = await tx
          .update(dayCapacity)
          .set({
            capacityUnits: String(input.capacityUnits),
            purpose: input.purpose,
            updatedAt: now,
          })
          .where(eq(dayCapacity.id, existing.id))
          .returning();
      } else {
        [updatedRow] = await tx
          .insert(dayCapacity)
          .values({
            planVersionId: currentVersion.id,
            date: input.date,
            capacityUnits: String(input.capacityUnits),
            purpose: input.purpose,
            consumedAsContingency: false,
          })
          .returning();
      }

      await this.repo.appendChangeEvent(tx, {
        entityType: 'day_capacity',
        entityId: updatedRow.id,
        action: 'capacity_updated',
        beforePayload: existing
          ? {
              date: existing.date,
              capacityUnits: Number(existing.capacityUnits),
              purpose: existing.purpose,
            }
          : null,
        afterPayload: {
          date: updatedRow.date,
          capacityUnits: Number(updatedRow.capacityUnits),
          purpose: updatedRow.purpose,
        },
        reason: input.reason ?? null,
      });

      return {
        date: updatedRow.date,
        capacityUnits: Number(updatedRow.capacityUnits),
        purpose: updatedRow.purpose,
      };
    });
  }

  async previewCascade() {
    const currentVersion = await this.repo.findCurrentPlanVersion();
    if (!currentVersion) {
      throw new NotFoundException('No active Current Plan found.');
    }

    const snapshot = await this.repo.loadPlanSnapshot(currentVersion);
    const factRevision = this.computeFactRevision(snapshot);
    const schedulerOutput = computeSchedule(this.toSchedulerInput(snapshot));

    const [proposal] = await this.repo.db
      .insert(scheduleProposals)
      .values({
        basePlanVersionId: currentVersion.id,
        factRevision,
        status: 'pending',
        previewPayload: schedulerOutput as unknown as Record<string, unknown>,
      })
      .returning();

    return {
      proposalId: proposal.id,
      basePlanVersionId: currentVersion.id,
      factRevision,
      preview: schedulerOutput,
    };
  }

  async approveProposal(proposalId: string, input: ApproveProposalInput) {
    const approvalInputHash = this.hashObject({
      proposalId,
      approvalReason: input.approvalReason,
    });

    const result = await this.repo.db.transaction(async (tx) => {
      // 1. Check idempotency key first
      const existingByKey = await this.repo.findProposalByIdempotencyKey(
        input.idempotencyKey,
        tx,
      );
      if (existingByKey) {
        if (existingByKey.approvalInputHash !== approvalInputHash) {
          throw new ConflictException(
            'Approval idempotencyKey was already used with different input.',
          );
        }
        const [appliedVersion] = await tx
          .select()
          .from(planVersions)
          .where(eq(planVersions.id, existingByKey.appliedPlanVersionId!))
          .limit(1);
        const snapshot = await this.repo.loadPlanSnapshot(appliedVersion, tx);
        return {
          idempotent: true,
          proposalId: existingByKey.id,
          plan: this.formatSnapshot(snapshot),
        };
      }

      // 2. Lock proposal row and its base plan version row
      const proposalRows = await tx
        .select()
        .from(scheduleProposals)
        .where(eq(scheduleProposals.id, proposalId))
        .for('update');
      const proposal = proposalRows[0];
      if (!proposal) {
        throw new NotFoundException(`Proposal "${proposalId}" not found.`);
      }

      if (proposal.status === 'applied') {
        throw new ConflictException(
          'Proposal has already been applied with a different idempotency key.',
        );
      }

      if (proposal.status !== 'pending') {
        throw new ConflictException(
          `Proposal cannot be approved in status "${proposal.status}".`,
        );
      }

      // Lock the proposal's base plan version so concurrent approvals serialize cleanly
      const baseVersionRows = await tx
        .select()
        .from(planVersions)
        .where(eq(planVersions.id, proposal.basePlanVersionId))
        .for('update');
      const lockedBaseVersion = baseVersionRows[0];

      const currentHeadRows = await tx
        .select()
        .from(planVersions)
        .where(eq(planVersions.isCurrent, true))
        .for('update');
      const currentHead = currentHeadRows[0];
      if (!currentHead) {
        throw new NotFoundException('No active Current Plan found.');
      }

      if (!lockedBaseVersion || !lockedBaseVersion.isCurrent) {
        await tx
          .update(scheduleProposals)
          .set({ status: 'stale' })
          .where(eq(scheduleProposals.id, proposal.id));
        return {
          stale:
            'Proposal is stale because a newer plan version is already active. Preview again.',
        };
      }

      // 3. Recheck head & factRevision inside the write transaction
      const snapshot = await this.repo.loadPlanSnapshot(currentHead, tx);
      const currentFactRevision = this.computeFactRevision(snapshot);

      if (
        proposal.basePlanVersionId !== currentHead.id ||
        proposal.factRevision !== currentFactRevision
      ) {
        await tx
          .update(scheduleProposals)
          .set({ status: 'stale' })
          .where(eq(scheduleProposals.id, proposal.id));
        return {
          stale:
            'Proposal is stale because the plan, progress, or capacity changed. Preview again.',
        };
      }

      // 4. Re-run the exact same pure scheduler inside the write transaction
      const output: SchedulerOutput = computeSchedule(
        this.toSchedulerInput(snapshot),
      );
      if (!output.ok) {
        throw new UnprocessableEntityException({
          message:
            output.conflicts[0]?.message ?? 'Schedule cannot be approved.',
          conflicts: output.conflicts,
        });
      }

      // 4b. Revalidate pendingAdditions against remaining capacity on the current schedule
      const additions = proposal.pendingAdditions ?? [];
      if (additions.length > 0) {
        const revisions = await tx
          .select()
          .from(ceRevisions)
          .where(eq(ceRevisions.proposalId, proposal.id))
          .for('update');
        if (
          additions.some(
            (addition) =>
              !revisions.some(
                (revision) =>
                  revision.id === addition.ceRevisionId &&
                  revision.milestoneId === addition.milestoneId &&
                  revision.status === 'pending',
              ),
          )
        ) {
          await tx
            .update(scheduleProposals)
            .set({ status: 'stale' })
            .where(eq(scheduleProposals.id, proposal.id));
          return {
            stale:
              'The pending revision has changed. Prepare a fresh proposal.',
          };
        }
        const remainingMap = this.getRemainingCapacityHalfUnitsMap(
          snapshot,
          output.milestones,
        );
        for (const add of additions) {
          for (const [date, units] of Object.entries(add.allocatedDays)) {
            const neededHalf = toHalfUnits(units);
            const availHalf = remainingMap.get(date) ?? 0;
            if (availHalf < neededHalf) {
              await tx
                .update(scheduleProposals)
                .set({ status: 'stale' })
                .where(eq(scheduleProposals.id, proposal.id));
              return {
                stale: `Insufficient remaining capacity on ${date} for revision; revalidate proposal.`,
              };
            }
            remainingMap.set(date, availHalf - neededHalf);
          }
        }
      }

      // 5. Flip current head and insert new approved snapshot via shared helper
      const newVersion = await this.commitApprovedPlanVersionInTx(tx, {
        currentHead,
        snapshot,
        output,
        approvalReason: input.approvalReason,
        additions,
      });

      const now = new Date();
      await tx
        .update(scheduleProposals)
        .set({
          status: 'applied',
          appliedPlanVersionId: newVersion.id,
          approvalIdempotencyKey: input.idempotencyKey,
          approvalInputHash,
          appliedAt: now,
        })
        .where(eq(scheduleProposals.id, proposal.id));

      await this.repo.appendChangeEvent(tx, {
        entityType: 'plan_version',
        entityId: newVersion.id,
        action: 'schedule_approved',
        proposalId: proposal.id,
        beforePayload: { versionNumber: currentHead.versionNumber },
        afterPayload: {
          versionNumber: newVersion.versionNumber,
          bufferDaysConsumed: output.bufferDaysConsumed,
          consumedContingencyDates: output.consumedContingencyDates,
        },
        reason: input.approvalReason,
      });

      const nextSnapshot = await this.repo.loadPlanSnapshot(newVersion, tx);
      return {
        idempotent: false,
        proposalId: proposal.id,
        plan: this.formatSnapshot(nextSnapshot),
      };
    });
    if ('stale' in result) throw new ConflictException(result.stale);
    return result;
  }

  async getCalendar(query: CalendarQueryInput) {
    if (compareDates(query.from, query.to) > 0) {
      throw new BadRequestException('"from" date must be <= "to" date.');
    }

    const currentVersion = await this.repo.findCurrentPlanVersion();
    if (!currentVersion) {
      throw new NotFoundException('No active Current Plan found.');
    }

    const [
      { capacities, schedules, milestones: milestoneRows },
      rawSocialItems,
    ] = await Promise.all([
      this.repo.loadCalendarRange(
        currentVersion.id,
        query.from,
        query.to,
        query.workspace,
      ),
      !query.workspace || query.workspace === 'social'
        ? this.repo.loadSocialCalendarItems(query.from, query.to)
        : Promise.resolve([]),
    ]);

    const socialByDate = new Map<
      string,
      Array<{
        planId: string;
        personId: string;
        personName: string;
        kind: string;
        label: string;
        description: string;
      }>
    >();
    for (const s of rawSocialItems) {
      if (s.kind !== 'confirmed' && s.kind !== 'promise') continue;
      if (!s.scheduledDate) continue;
      const list = socialByDate.get(s.scheduledDate) ?? [];
      list.push({
        planId: s.planId,
        personId: s.personId,
        personName: query.privacy ? 'Private Contact' : s.personName,
        kind: s.kind,
        label: s.kind === 'promise' ? 'Follow-up due' : 'Confirmed plan',
        description: query.privacy ? '[Redacted]' : s.description,
      });
      socialByDate.set(s.scheduledDate, list);
    }

    const milestoneById = new Map(milestoneRows.map((m) => [m.id, m]));
    const placementProblems = milestoneRows.length
      ? await this.repo.db
          .select({
            id: dsaProblems.id,
            title: dsaProblems.title,
            milestoneId: dsaProblems.milestoneId,
            sourceUrl: dsaProblems.sourceUrl,
            position: dsaProblems.position,
            sheetCode: dsaSheets.code,
          })
          .from(dsaProblems)
          .innerJoin(dsaSheets, eq(dsaSheets.id, dsaProblems.sheetId))
          .where(
            inArray(
              dsaProblems.milestoneId,
              milestoneRows.map((m) => m.id),
            ),
          )
      : [];
    const problemsByMilestone = new Map<string, typeof placementProblems>();
    for (const problem of placementProblems) {
      if (!problem.milestoneId) continue;
      const problems = problemsByMilestone.get(problem.milestoneId) ?? [];
      problems.push(problem);
      problemsByMilestone.set(problem.milestoneId, problems);
    }
    const today = todayInKolkata();
    const solves = placementProblems.length
      ? await this.repo.db
          .selectDistinct({ id: dsaAttempts.problemId })
          .from(dsaAttempts)
          .where(
            and(
              inArray(
                dsaAttempts.problemId,
                placementProblems.map((problem) => problem.id),
              ),
              inArray(dsaAttempts.outcome, [
                'solved_with_help',
                'solved_independently',
              ]),
              lte(dsaAttempts.actualDate, today),
            ),
          )
      : [];
    const solved = new Set(solves.map((entry) => entry.id));

    if (
      placementProblems.some(
        (problem) => curriculumRank(problem.sheetCode) < curriculum.length,
      )
    ) {
      const canonical = await canonicalSolveDates(this.repo.db, today);
      for (const problem of placementProblems)
        if (
          curriculumRank(problem.sheetCode) < curriculum.length &&
          canonical.has(problemKey(problem.sourceUrl))
        )
          solved.add(problem.id);
    }

    const days = capacities.map((cap) => {
      const items: Array<{
        milestoneId: string;
        code: string;
        title: string;
        status: string;
        allocatedUnits: number;
      }> = [];

      let usedHalf = 0;
      for (const sched of schedules) {
        const allocated = sched.allocatedDays?.[cap.date];
        if (allocated && allocated > 0) {
          const m = milestoneById.get(sched.milestoneId);
          if (m) {
            items.push({
              milestoneId: m.id,
              code: m.code,
              title: m.title,
              status: m.status,
              allocatedUnits: allocated,
            });
            usedHalf += toHalfUnits(allocated);
          }
        }
      }

      const normalized = studyCapacity(cap);
      const totalHalf = toHalfUnits(normalized.capacityUnits);
      const placement = items.flatMap(
        (item) => problemsByMilestone.get(item.milestoneId) ?? [],
      );
      const uniqueProblems = [
        ...new Map(placement.map((problem) => [problem.id, problem])).values(),
      ].sort(
        (a, b) =>
          curriculumRank(a.sheetCode) - curriculumRank(b.sheetCode) ||
          a.position - b.position,
      );
      return {
        date: cap.date,
        purpose: normalized.purpose,
        consumedAsContingency: cap.consumedAsContingency,
        capacityUnits: normalized.capacityUnits,
        usedUnits: fromHalfUnits(usedHalf),
        remainingUnits: Math.max(0, fromHalfUnits(totalHalf - usedHalf)),
        items,
        placement: {
          milestoneIds: items
            .filter((item) => problemsByMilestone.has(item.milestoneId))
            .map((item) => item.milestoneId),
          problems: uniqueProblems.map((problem) => ({
            id: problem.id,
            title: problem.title,
            status: solved.has(problem.id)
              ? 'completed'
              : cap.date < today
                ? 'overdue'
                : 'pending',
          })),
        },
        socialItems: socialByDate.get(cap.date) ?? [],
      };
    });

    return {
      planVersionId: currentVersion.id,
      versionNumber: currentVersion.versionNumber,
      from: query.from,
      to: query.to,
      days,
    };
  }

  toSchedulerInput(snapshot: PlanSnapshotData): SchedulerInput {
    const milestoneById = new Map(snapshot.milestones.map((m) => [m.id, m]));
    const schedByMilestoneId = new Map(
      snapshot.schedules.map((s) => [s.milestoneId, s]),
    );

    return {
      mode: 'forecast',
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
        predecessorId: milestoneById.get(d.predecessorId)!.id,
        successorId: milestoneById.get(d.successorId)!.id,
      })),
      capacities: snapshot.capacities.map(studyCapacity),
    };
  }

  /**
   * Shared transactional helper for committing an approved plan version snapshot.
   * Reused by both PlanningService.approveProposal and HagenService.approveProposal.
   */
  async commitApprovedPlanVersionInTx(
    tx: DrizzleDatabase,
    params: {
      currentHead: PlanVersionRecord;
      snapshot: PlanSnapshotData;
      output: SchedulerOutput;
      approvalReason: string;
      additions?: Array<{
        ceRevisionId: string;
        milestoneId: string;
        startDate: string;
        dueDate: string;
        estimateDays: number;
        allocatedDays: Record<string, number>;
      }>;
      openedDates?: { date: string; capacityUnits: number }[];
      placementCadence?: PlacementCadence;
    },
  ): Promise<PlanVersionRecord> {
    const { currentHead, snapshot, output, approvalReason } = params;
    const additions = params.additions ?? [];
    const opened = new Map(
      params.openedDates?.map((day) => [day.date, day.capacityUnits]),
    );
    const increased = new Map(
      params.placementCadence?.capacityIncreases?.map((day) => [
        day.date,
        day.capacityUnits,
      ]),
    );

    await tx
      .update(planVersions)
      .set({ isCurrent: false })
      .where(eq(planVersions.id, currentHead.id));

    const [newVersion] = await tx
      .insert(planVersions)
      .values({
        versionNumber: currentHead.versionNumber + 1,
        kind: 'approved',
        parentVersionId: currentHead.id,
        isCurrent: true,
        approvalReason,
      })
      .returning();

    const oldSchedByMilestoneId = new Map(
      snapshot.schedules.map((s) => [s.milestoneId, s]),
    );
    const scheduledByMilestoneId = new Map(
      output.milestones.map((s) => [s.milestoneId, s]),
    );

    const newScheduleRows = snapshot.milestones
      .filter((m) => oldSchedByMilestoneId.has(m.id))
      .map((m) => {
        const oldSched = oldSchedByMilestoneId.get(m.id)!;
        const nextSched = scheduledByMilestoneId.get(m.id)!;
        return {
          planVersionId: newVersion.id,
          milestoneId: m.id,
          startDate:
            nextSched.startDate <= nextSched.dueDate
              ? nextSched.startDate
              : nextSched.dueDate,
          dueDate: nextSched.dueDate,
          originalEstimateDays: oldSched.originalEstimateDays,
          remainingEstimateDays: String(nextSched.remainingEstimateDays),
          remainingEstimateAppliesAt: oldSched.remainingEstimateAppliesAt,
          policy: oldSched.policy,
          allocatedDays: nextSched.allocatedDays,
        };
      });

    for (const add of additions) {
      newScheduleRows.push({
        planVersionId: newVersion.id,
        milestoneId: add.milestoneId,
        startDate: add.startDate,
        dueDate: add.dueDate,
        originalEstimateDays: String(add.estimateDays),
        remainingEstimateDays: String(add.estimateDays),
        remainingEstimateAppliesAt: null,
        policy: 'movable',
        allocatedDays: add.allocatedDays,
      });
    }

    for (const add of params.placementCadence?.additions ?? []) {
      await tx.insert(milestones).values({
        id: add.id,
        goalId: add.goalId,
        code: `DSA-${add.id}`,
        title: add.title,
        kind: 'dsa_question',
      });
      await tx
        .update(dsaProblems)
        .set({ milestoneId: add.id })
        .where(eq(dsaProblems.id, add.problemId));
      newScheduleRows.push({
        planVersionId: newVersion.id,
        milestoneId: add.id,
        startDate: add.date,
        dueDate: add.date,
        originalEstimateDays: '0.5',
        remainingEstimateDays: '0.5',
        remainingEstimateAppliesAt: null,
        policy: 'movable',
        allocatedDays: { [add.date]: 0.5 },
      });
    }

    if (newScheduleRows.length > 0) {
      await tx.insert(milestoneSchedule).values(newScheduleRows);
    }

    const revisedMilestones = new Set(
      snapshot.milestones
        .filter((row) => row.kind === 'revision')
        .map((row) => row.id),
    );
    for (const row of newScheduleRows) {
      const previous = oldSchedByMilestoneId.get(row.milestoneId);
      if (
        !previous ||
        previous.dueDate === row.dueDate ||
        !revisedMilestones.has(row.milestoneId)
      )
        continue;
      await tx
        .update(ceRevisions)
        .set({ approvedDate: row.dueDate, updatedAt: new Date() })
        .where(
          and(
            eq(ceRevisions.milestoneId, row.milestoneId),
            eq(ceRevisions.status, 'approved'),
          ),
        );
    }

    for (const add of additions) {
      await tx
        .update(ceRevisions)
        .set({
          status: 'approved',
          approvedDate: add.dueDate,
          updatedAt: new Date(),
        })
        .where(eq(ceRevisions.id, add.ceRevisionId));
    }

    if (snapshot.dependencies.length > 0) {
      await tx.insert(milestoneDependencies).values(
        snapshot.dependencies.map((d) => ({
          planVersionId: newVersion.id,
          predecessorId: d.predecessorId,
          successorId: d.successorId,
        })),
      );
    }

    const consumedContingencySet = new Set(output.consumedContingencyDates);
    await tx.insert(dayCapacity).values(
      snapshot.capacities.map((c) => {
        const day = studyCapacity(c);
        return {
          planVersionId: newVersion.id,
          date: c.date,
          capacityUnits: String(
            increased.get(c.date) ?? opened.get(c.date) ?? day.capacityUnits,
          ),
          purpose: opened.has(c.date) ? 'study' : day.purpose,
          consumedAsContingency:
            c.consumedAsContingency || consumedContingencySet.has(c.date),
        };
      }),
    );

    return newVersion;
  }

  getRemainingCapacityHalfUnitsMap(
    snapshot: PlanSnapshotData,
    scheduledOverride?: Array<{ allocatedDays: Record<string, number> }>,
  ): Map<string, number> {
    const remaining = new Map<string, number>();
    for (const c of snapshot.capacities.map(studyCapacity)) {
      const usable =
        c.purpose === 'study' || c.purpose === 'protected_revision'
          ? toHalfUnits(Number(c.capacityUnits))
          : 0;
      remaining.set(c.date, usable);
    }

    const allocations = scheduledOverride ?? snapshot.schedules;
    for (const item of allocations) {
      for (const [date, units] of Object.entries(item.allocatedDays ?? {})) {
        if (units > 0 && remaining.has(date)) {
          remaining.set(
            date,
            Math.max(0, remaining.get(date)! - toHalfUnits(units)),
          );
        }
      }
    }
    return remaining;
  }

  computeFactRevision(snapshot: PlanSnapshotData): string {
    const scheduledIds = new Set(snapshot.schedules.map((s) => s.milestoneId));
    const canonical = {
      versionId: snapshot.version.id,
      milestones: [...snapshot.milestones]
        .filter((m) => scheduledIds.has(m.id))
        .sort((a, b) => a.code.localeCompare(b.code))
        .map((m) => ({
          id: m.id,
          status: m.status,
          completedOn: m.completedOn,
          completedUnits: Number(m.completedUnits),
        })),
      schedules: [...snapshot.schedules]
        .sort((a, b) => a.milestoneId.localeCompare(b.milestoneId))
        .map((s) => ({
          milestoneId: s.milestoneId,
          startDate: s.startDate,
          dueDate: s.dueDate,
          remainingEstimateDays: Number(s.remainingEstimateDays),
          policy: s.policy,
          allocatedDays: Object.entries(s.allocatedDays ?? {}).sort(
            ([a], [b]) => a.localeCompare(b),
          ),
        })),
      dependencies: snapshot.dependencies
        .map((d) => [d.predecessorId, d.successorId].join(':'))
        .sort(),
      goals: snapshot.goals
        .map((g) => [g.id, g.targetDate, g.isProtected])
        .sort(),
      capacities: [...snapshot.capacities]
        .sort((a, b) => compareDates(a.date, b.date))
        .map((c) => ({
          ...studyCapacity(c),
          consumedAsContingency: c.consumedAsContingency,
        })),
    };
    return this.hashObject(canonical);
  }

  private hashObject(value: unknown): string {
    return crypto
      .createHash('sha256')
      .update(JSON.stringify(value))
      .digest('hex');
  }

  private formatSnapshot(snapshot: PlanSnapshotData) {
    const schedByMilestoneId = new Map(
      snapshot.schedules.map((s) => [s.milestoneId, s]),
    );
    const milestoneCodeById = new Map(
      snapshot.milestones.map((m) => [m.id, m.code]),
    );

    return {
      version: {
        id: snapshot.version.id,
        versionNumber: snapshot.version.versionNumber,
        kind: snapshot.version.kind,
        parentVersionId: snapshot.version.parentVersionId,
        isCurrent: snapshot.version.isCurrent,
        approvalReason: snapshot.version.approvalReason,
        approvedAt: snapshot.version.approvedAt,
      },
      goals: snapshot.goals,
      milestones: snapshot.milestones.map((m) => {
        const s = schedByMilestoneId.get(m.id);
        return {
          id: m.id,
          code: m.code,
          title: m.title,
          goalId: m.goalId,
          kind: m.kind,
          status: m.status,
          completedOn: m.completedOn,
          completedUnits: Number(m.completedUnits),
          liveActuals: {
            status: m.status,
            completedOn: m.completedOn,
            completedUnits: Number(m.completedUnits),
          },
          startDate: s?.startDate ?? null,
          dueDate: s?.dueDate ?? null,
          originalEstimateDays: s ? Number(s.originalEstimateDays) : null,
          remainingEstimateDays: s ? Number(s.remainingEstimateDays) : null,
          policy: s?.policy ?? null,
          allocatedDays: s?.allocatedDays ?? {},
        };
      }),
      dependencies: snapshot.dependencies.map((d) => ({
        predecessorCode:
          milestoneCodeById.get(d.predecessorId) ?? d.predecessorId,
        successorCode: milestoneCodeById.get(d.successorId) ?? d.successorId,
      })),
      capacities: snapshot.capacities.map((c) => ({
        ...studyCapacity(c),
        consumedAsContingency: c.consumedAsContingency,
      })),
    };
  }
}
