import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Singleton owner credential table.
 * The CHECK constraint (id = 1) guarantees at most one owner row in PostgreSQL,
 * even under concurrent provisioning attempts.
 */
export const ownerCredentials = pgTable(
  'owner_credentials',
  {
    id: smallint('id').primaryKey().default(1),
    passwordHash: text('password_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [check('owner_credentials_singleton_check', sql`${table.id} = 1`)],
);

/**
 * Opaque device sessions. Only SHA-256 digests of raw session tokens are stored.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tokenDigest: text('token_digest').notNull().unique(),
    deviceLabel: text('device_label'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index('sessions_expires_at_idx').on(table.expiresAt)],
);

/**
 * High-level workspace goals (CE Prep, Placement, Social).
 * Protected goals (e.g. fixed syllabus finish, exam date) guard revision runway.
 */
export const goals = pgTable('goals', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspace: text('workspace').notNull(),
  title: text('title').notNull(),
  outcome: text('outcome').notNull(),
  targetDate: date('target_date', { mode: 'string' }).notNull(),
  isProtected: boolean('is_protected').notNull().default(false),
  successCriteria: text('success_criteria'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Immutable Base Plan and approved successor snapshots.
 * Partial unique indexes guarantee at most one Base Plan and one Current head.
 */
export const planVersions = pgTable(
  'plan_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    versionNumber: integer('version_number').notNull().unique(),
    kind: text('kind').notNull(),
    parentVersionId: uuid('parent_version_id'),
    isCurrent: boolean('is_current').notNull().default(false),
    approvalReason: text('approval_reason').notNull(),
    approvedAt: timestamp('approved_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'plan_versions_kind_check',
      sql`${table.kind} IN ('base', 'approved')`,
    ),
    uniqueIndex('plan_versions_single_current_idx')
      .on(table.isCurrent)
      .where(sql`${table.isCurrent} = true`),
    uniqueIndex('plan_versions_single_base_idx')
      .on(table.kind)
      .where(sql`${table.kind} = 'base'`),
  ],
);

/**
 * Stable goal-linked units across snapshots.
 */
export const milestones = pgTable(
  'milestones',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    goalId: uuid('goal_id')
      .notNull()
      .references(() => goals.id, { onDelete: 'cascade' }),
    code: text('code').notNull().unique(),
    title: text('title').notNull(),
    kind: text('kind').notNull(),
    completionRule: text('completion_rule').notNull().default('full_estimate'),
    status: text('status').notNull().default('pending'),
    completedOn: date('completed_on', { mode: 'string' }),
    completedUnits: numeric('completed_units', { precision: 6, scale: 2 })
      .notNull()
      .default('0'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'milestones_status_check',
      sql`${table.status} IN ('pending', 'in_progress', 'completed', 'dropped')`,
    ),
    check(
      'milestones_completed_units_nonneg',
      sql`${table.completedUnits} >= 0`,
    ),
  ],
);

/**
 * Per-version milestone schedule, estimates, policy, and per-date allocations.
 */
export const milestoneSchedule = pgTable(
  'milestone_schedule',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    planVersionId: uuid('plan_version_id')
      .notNull()
      .references(() => planVersions.id, { onDelete: 'cascade' }),
    milestoneId: uuid('milestone_id')
      .notNull()
      .references(() => milestones.id, { onDelete: 'cascade' }),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    dueDate: date('due_date', { mode: 'string' }).notNull(),
    originalEstimateDays: numeric('original_estimate_days', {
      precision: 6,
      scale: 2,
    }).notNull(),
    remainingEstimateDays: numeric('remaining_estimate_days', {
      precision: 6,
      scale: 2,
    }).notNull(),
    remainingEstimateAppliesAt: timestamp('remaining_estimate_applies_at', {
      withTimezone: true,
    }),
    policy: text('policy').notNull().default('movable'),
    allocatedDays: jsonb('allocated_days')
      .$type<Record<string, number>>()
      .notNull()
      .default({}),
  },
  (table) => [
    uniqueIndex('milestone_schedule_version_milestone_idx').on(
      table.planVersionId,
      table.milestoneId,
    ),
    check(
      'milestone_schedule_dates_check',
      sql`${table.startDate} <= ${table.dueDate}`,
    ),
    check(
      'milestone_schedule_orig_est_pos',
      sql`${table.originalEstimateDays} > 0`,
    ),
    check(
      'milestone_schedule_rem_est_nonneg',
      sql`${table.remainingEstimateDays} >= 0`,
    ),
    check(
      'milestone_schedule_policy_check',
      sql`${table.policy} IN ('fixed', 'movable')`,
    ),
  ],
);

/**
 * Versioned predecessor -> successor dependency edges.
 */
export const milestoneDependencies = pgTable(
  'milestone_dependencies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    planVersionId: uuid('plan_version_id')
      .notNull()
      .references(() => planVersions.id, { onDelete: 'cascade' }),
    predecessorId: uuid('predecessor_id')
      .notNull()
      .references(() => milestones.id, { onDelete: 'cascade' }),
    successorId: uuid('successor_id')
      .notNull()
      .references(() => milestones.id, { onDelete: 'cascade' }),
  },
  (table) => [
    uniqueIndex('milestone_dependencies_unique_edge_idx').on(
      table.planVersionId,
      table.predecessorId,
      table.successorId,
    ),
    check(
      'milestone_dependencies_no_self_loop',
      sql`${table.predecessorId} <> ${table.successorId}`,
    ),
  ],
);

/**
 * Per-version usable capacity by local date (Asia/Kolkata) and purpose.
 */
export const dayCapacity = pgTable(
  'day_capacity',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    planVersionId: uuid('plan_version_id')
      .notNull()
      .references(() => planVersions.id, { onDelete: 'cascade' }),
    date: date('date', { mode: 'string' }).notNull(),
    capacityUnits: numeric('capacity_units', {
      precision: 4,
      scale: 2,
    }).notNull(),
    purpose: text('purpose').notNull().default('study'),
    consumedAsContingency: boolean('consumed_as_contingency')
      .notNull()
      .default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('day_capacity_version_date_idx').on(
      table.planVersionId,
      table.date,
    ),
    check('day_capacity_nonneg', sql`${table.capacityUnits} >= 0`),
    check(
      'day_capacity_purpose_check',
      sql`${table.purpose} IN ('study', 'contingency', 'protected_revision', 'unavailable')`,
    ),
  ],
);

/**
 * Progress logs and corrections with idempotent clientRequestId + inputHash.
 */
export const progressEntries = pgTable(
  'progress_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    milestoneId: uuid('milestone_id')
      .notNull()
      .references(() => milestones.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    actualDate: date('actual_date', { mode: 'string' }).notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    unitsDelta: numeric('units_delta', { precision: 6, scale: 2 })
      .notNull()
      .default('0'),
    remainingEstimateOverride: numeric('remaining_estimate_override', {
      precision: 6,
      scale: 2,
    }),
    completed: boolean('completed').notNull().default(false),
    note: text('note'),
    clientRequestId: text('client_request_id').notNull().unique(),
    inputHash: text('input_hash').notNull(),
  },
  (table) => [
    check(
      'progress_entries_kind_check',
      sql`${table.kind} IN ('work', 'completion', 'correction')`,
    ),
  ],
);

/**
 * Audit trail for baseline creation, progress logging, approvals, and capacity changes.
 */
export const changeEvents = pgTable(
  'change_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    action: text('action').notNull(),
    actor: text('actor').notNull().default('owner'),
    beforePayload: jsonb('before_payload').$type<Record<
      string,
      unknown
    > | null>(),
    afterPayload: jsonb('after_payload').$type<Record<
      string,
      unknown
    > | null>(),
    reason: text('reason'),
    proposalId: uuid('proposal_id'),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index('change_events_occurred_at_idx').on(table.occurredAt)],
);

/**
 * Minimal pending schedule proposals for deterministic preview and retry-safe approval.
 */
export const scheduleProposals = pgTable(
  'schedule_proposals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    basePlanVersionId: uuid('base_plan_version_id')
      .notNull()
      .references(() => planVersions.id, { onDelete: 'cascade' }),
    factRevision: text('fact_revision').notNull(),
    status: text('status').notNull().default('pending'),
    previewPayload: jsonb('preview_payload')
      .$type<Record<string, unknown>>()
      .notNull(),
    appliedPlanVersionId: uuid('applied_plan_version_id').references(
      () => planVersions.id,
    ),
    approvalIdempotencyKey: text('approval_idempotency_key').unique(),
    approvalInputHash: text('approval_input_hash'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    appliedAt: timestamp('applied_at', { withTimezone: true }),
  },
  (table) => [
    check(
      'schedule_proposals_status_check',
      sql`${table.status} IN ('pending', 'applied', 'stale', 'dismissed')`,
    ),
  ],
);

export type OwnerCredential = typeof ownerCredentials.$inferSelect;
export type SessionRecord = typeof sessions.$inferSelect;
export type GoalRecord = typeof goals.$inferSelect;
export type PlanVersionRecord = typeof planVersions.$inferSelect;
export type MilestoneRecord = typeof milestones.$inferSelect;
export type MilestoneScheduleRecord = typeof milestoneSchedule.$inferSelect;
export type MilestoneDependencyRecord =
  typeof milestoneDependencies.$inferSelect;
export type DayCapacityRecord = typeof dayCapacity.$inferSelect;
export type ProgressEntryRecord = typeof progressEntries.$inferSelect;
export type ChangeEventRecord = typeof changeEvents.$inferSelect;
export type ScheduleProposalRecord = typeof scheduleProposals.$inferSelect;
