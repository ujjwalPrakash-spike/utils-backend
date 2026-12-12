import { Injectable } from '@nestjs/common';
import { and, asc, eq, gte, lte } from 'drizzle-orm';
import {
  DatabaseService,
  type DrizzleDatabase,
} from '../database/database.service';
import {
  changeEvents,
  dayCapacity,
  goals,
  milestoneDependencies,
  milestones,
  milestoneSchedule,
  people,
  planVersions,
  progressEntries,
  scheduleProposals,
  socialPlans,
  type DayCapacityRecord,
  type GoalRecord,
  type MilestoneDependencyRecord,
  type MilestoneRecord,
  type MilestoneScheduleRecord,
  type PlanVersionRecord,
  type ProgressEntryRecord,
  type ScheduleProposalRecord,
} from '../database/schema';

export interface PlanSnapshotData {
  version: PlanVersionRecord;
  goals: GoalRecord[];
  milestones: MilestoneRecord[];
  schedules: MilestoneScheduleRecord[];
  dependencies: MilestoneDependencyRecord[];
  capacities: DayCapacityRecord[];
}

@Injectable()
export class PlanningRepository {
  constructor(private readonly database: DatabaseService) {}

  get db(): DrizzleDatabase {
    return this.database.db;
  }

  async findBasePlanVersion(
    tx: DrizzleDatabase = this.database.db,
  ): Promise<PlanVersionRecord | null> {
    const rows = await tx
      .select()
      .from(planVersions)
      .where(eq(planVersions.kind, 'base'))
      .limit(1);
    return rows[0] ?? null;
  }

  async findCurrentPlanVersion(
    tx: DrizzleDatabase = this.database.db,
  ): Promise<PlanVersionRecord | null> {
    const rows = await tx
      .select()
      .from(planVersions)
      .where(eq(planVersions.isCurrent, true))
      .limit(1);
    return rows[0] ?? null;
  }

  async lockCurrentPlanVersion(
    tx: DrizzleDatabase,
  ): Promise<PlanVersionRecord | null> {
    const [version] = await tx
      .select()
      .from(planVersions)
      .where(eq(planVersions.isCurrent, true))
      .for('update');
    // A concurrent approval can replace the qualifying row while we wait.
    if (version) return version;
    const [replacement] = await tx
      .select()
      .from(planVersions)
      .where(eq(planVersions.isCurrent, true))
      .for('update');
    return replacement ?? null;
  }

  async loadPlanSnapshot(
    version: PlanVersionRecord,
    tx: DrizzleDatabase = this.database.db,
  ): Promise<PlanSnapshotData> {
    const [goalRows, milestoneRows, scheduleRows, depRows, capRows] =
      await Promise.all([
        tx
          .select()
          .from(goals)
          .orderBy(asc(goals.targetDate), asc(goals.title)),
        tx.select().from(milestones).orderBy(asc(milestones.code)),
        tx
          .select()
          .from(milestoneSchedule)
          .where(eq(milestoneSchedule.planVersionId, version.id)),
        tx
          .select()
          .from(milestoneDependencies)
          .where(eq(milestoneDependencies.planVersionId, version.id)),
        tx
          .select()
          .from(dayCapacity)
          .where(eq(dayCapacity.planVersionId, version.id))
          .orderBy(asc(dayCapacity.date)),
      ]);

    return {
      version,
      goals: goalRows,
      milestones: milestoneRows,
      schedules: scheduleRows,
      dependencies: depRows,
      capacities: capRows,
    };
  }

  async findProgressByClientRequestId(
    clientRequestId: string,
    tx: DrizzleDatabase = this.database.db,
  ): Promise<ProgressEntryRecord | null> {
    const rows = await tx
      .select()
      .from(progressEntries)
      .where(eq(progressEntries.clientRequestId, clientRequestId))
      .limit(1);
    return rows[0] ?? null;
  }

  async findProposalById(
    proposalId: string,
    tx: DrizzleDatabase = this.database.db,
  ): Promise<ScheduleProposalRecord | null> {
    const rows = await tx
      .select()
      .from(scheduleProposals)
      .where(eq(scheduleProposals.id, proposalId))
      .limit(1);
    return rows[0] ?? null;
  }

  async findProposalByIdempotencyKey(
    key: string,
    tx: DrizzleDatabase = this.database.db,
  ): Promise<ScheduleProposalRecord | null> {
    const rows = await tx
      .select()
      .from(scheduleProposals)
      .where(eq(scheduleProposals.approvalIdempotencyKey, key))
      .limit(1);
    return rows[0] ?? null;
  }

  async loadCalendarRange(
    planVersionId: string,
    from: string,
    to: string,
    workspace?: string,
    tx: DrizzleDatabase = this.database.db,
  ): Promise<{
    capacities: DayCapacityRecord[];
    schedules: MilestoneScheduleRecord[];
    milestones: MilestoneRecord[];
  }> {
    const [capacities, schedules, milestoneRows, goalRows] = await Promise.all([
      tx
        .select()
        .from(dayCapacity)
        .where(
          and(
            eq(dayCapacity.planVersionId, planVersionId),
            gte(dayCapacity.date, from),
            lte(dayCapacity.date, to),
          ),
        )
        .orderBy(asc(dayCapacity.date)),
      tx
        .select()
        .from(milestoneSchedule)
        .where(eq(milestoneSchedule.planVersionId, planVersionId)),
      tx.select().from(milestones).orderBy(asc(milestones.code)),
      workspace
        ? tx.select().from(goals).where(eq(goals.workspace, workspace))
        : Promise.resolve([] as GoalRecord[]),
    ]);

    const filteredMilestones = workspace
      ? milestoneRows.filter((m) => goalRows.some((g) => g.id === m.goalId))
      : milestoneRows;

    return { capacities, schedules, milestones: filteredMilestones };
  }

  async loadSocialCalendarItems(
    from: string,
    to: string,
    tx: DrizzleDatabase = this.database.db,
  ) {
    return tx
      .select({
        planId: socialPlans.id,
        personId: socialPlans.personId,
        personName: people.name,
        kind: socialPlans.kind,
        scheduledDate: socialPlans.scheduledDate,
        description: socialPlans.description,
      })
      .from(socialPlans)
      .innerJoin(people, eq(socialPlans.personId, people.id))
      .where(
        and(
          eq(socialPlans.state, 'open'),
          gte(socialPlans.scheduledDate, from),
          lte(socialPlans.scheduledDate, to),
        ),
      );
  }

  async appendChangeEvent(
    tx: DrizzleDatabase,
    event: {
      entityType: string;
      entityId: string;
      action: string;
      beforePayload?: Record<string, unknown> | null;
      afterPayload?: Record<string, unknown> | null;
      reason?: string | null;
      proposalId?: string | null;
    },
  ): Promise<void> {
    await tx.insert(changeEvents).values({
      entityType: event.entityType,
      entityId: event.entityId,
      action: event.action,
      beforePayload: event.beforePayload ?? null,
      afterPayload: event.afterPayload ?? null,
      reason: event.reason ?? null,
      proposalId: event.proposalId ?? null,
    });
  }
}
