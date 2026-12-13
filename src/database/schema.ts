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
    pendingAdditions: jsonb('pending_additions').$type<
      Array<{
        ceRevisionId: string;
        milestoneId: string;
        startDate: string;
        dueDate: string;
        estimateDays: number;
        allocatedDays: Record<string, number>;
      }>
    >(),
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

/**
 * Civil Engineering (CE) chapters across technical subjects, static GS, and current affairs.
 */
export const ceChapters = pgTable(
  'ce_chapters',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    subject: text('subject').notNull(),
    subjectCategory: text('subject_category').notNull().default('technical'),
    chapterOrder: integer('chapter_order').notNull(),
    code: text('code').notNull().unique(),
    title: text('title').notNull(),
    syllabusScope: text('syllabus_scope').notNull(),
    sourceReference: text('source_reference').notNull(),
    isVerifiedCurriculum: boolean('is_verified_curriculum')
      .notNull()
      .default(false),
    milestoneId: uuid('milestone_id').references(() => milestones.id, {
      onDelete: 'set null',
    }),
    currentPass: integer('current_pass').notNull().default(1),
    firstPassCompletedOn: date('first_pass_completed_on', { mode: 'string' }),
    manualConfidence: integer('manual_confidence'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('ce_chapters_subject_order_idx').on(
      table.subject,
      table.chapterOrder,
    ),
    check(
      'ce_chapters_category_check',
      sql`${table.subjectCategory} IN ('technical', 'static_gs', 'current_affairs')`,
    ),
    check(
      'ce_chapters_confidence_check',
      sql`${table.manualConfidence} IS NULL OR (${table.manualConfidence} >= 1 AND ${table.manualConfidence} <= 5)`,
    ),
  ],
);

/**
 * Chapter assignments (lectures, workbook/DPP, PYQs, revision, notes) linked to pass & optional milestone.
 */
export const ceAssignments = pgTable(
  'ce_assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    chapterId: uuid('chapter_id')
      .notNull()
      .references(() => ceChapters.id, { onDelete: 'cascade' }),
    milestoneId: uuid('milestone_id').references(() => milestones.id, {
      onDelete: 'set null',
    }),
    passNumber: integer('pass_number').notNull().default(1),
    kind: text('kind').notNull(),
    resourceName: text('resource_name').notNull(),
    itemRange: text('item_range'),
    targetCount: integer('target_count').notNull(),
    completedCount: integer('completed_count').notNull().default(0),
    bookmark: text('bookmark'),
    flaggedItems: jsonb('flagged_items')
      .$type<string[]>()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'ce_assignments_kind_check',
      sql`${table.kind} IN ('lectures', 'workbook', 'pyq', 'revision', 'notes')`,
    ),
    check('ce_assignments_target_pos', sql`${table.targetCount} > 0`),
    check('ce_assignments_completed_nonneg', sql`${table.completedCount} >= 0`),
  ],
);

/**
 * Study burst sessions (atomic container for multi-item CE logs).
 */
export const ceSessions = pgTable('ce_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  chapterId: uuid('chapter_id')
    .notNull()
    .references(() => ceChapters.id, { onDelete: 'cascade' }),
  actualDate: date('actual_date', { mode: 'string' }).notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  manualConfidence: integer('manual_confidence'),
  note: text('note'),
  revisionCount: integer('revision_count').notNull().default(0),
  clientRequestId: text('client_request_id').notNull().unique(),
  inputHash: text('input_hash').notNull(),
});

/**
 * Individual assignment updates within a CE study burst session.
 */
export const ceSessionItems = pgTable(
  'ce_session_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => ceSessions.id, { onDelete: 'cascade' }),
    assignmentId: uuid('assignment_id')
      .notNull()
      .references(() => ceAssignments.id, { onDelete: 'cascade' }),
    progressEntryId: uuid('progress_entry_id').references(
      () => progressEntries.id,
      { onDelete: 'set null' },
    ),
    inputMode: text('input_mode').notNull().default('delta'),
    quantityDelta: integer('quantity_delta').notNull(),
    bookmark: text('bookmark'),
    flaggedItems: jsonb('flagged_items')
      .$type<string[]>()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'ce_session_items_mode_check',
      sql`${table.inputMode} IN ('delta', 'cumulative')`,
    ),
  ],
);

/**
 * Exam-specific mock/test evidence for CE readiness (SSC JE, GATE/PSU, ESE).
 */
export const assessmentResults = pgTable(
  'assessment_results',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    goalId: uuid('goal_id').references(() => goals.id, {
      onDelete: 'set null',
    }),
    exam: text('exam').notNull(),
    paper: text('paper').notNull(),
    actualDate: date('actual_date', { mode: 'string' }).notNull(),
    timed: boolean('timed').notNull().default(true),
    score: numeric('score', { precision: 6, scale: 2 }).notNull(),
    maximum: numeric('maximum', { precision: 6, scale: 2 }).notNull(),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'assessment_results_exam_check',
      sql`${table.exam} IN ('ssc_je', 'gate_psu', 'ese')`,
    ),
    check('assessment_results_max_pos', sql`${table.maximum} > 0`),
    check(
      'assessment_results_score_range',
      sql`${table.score} >= 0 AND ${table.score} <= ${table.maximum}`,
    ),
  ],
);

/**
 * Pending/approved/undermined revision suggestions linked to planning proposals.
 */
export const ceRevisions = pgTable(
  'ce_revisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    chapterId: uuid('chapter_id')
      .notNull()
      .references(() => ceChapters.id, { onDelete: 'cascade' }),
    revisionNumber: integer('revision_number').notNull().default(1),
    suggestedDate: date('suggested_date', { mode: 'string' }).notNull(),
    approvedDate: date('approved_date', { mode: 'string' }),
    completedOn: date('completed_on', { mode: 'string' }),
    milestoneId: uuid('milestone_id').references(() => milestones.id, {
      onDelete: 'set null',
    }),
    proposalId: uuid('proposal_id').references(() => scheduleProposals.id, {
      onDelete: 'set null',
    }),
    status: text('status').notNull().default('pending'),
    policyBasis: text('policy_basis').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'ce_revisions_status_check',
      sql`${table.status} IN ('pending', 'approved', 'completed', 'undermined', 'dismissed')`,
    ),
    uniqueIndex('ce_revisions_one_pending_per_chapter_idx')
      .on(table.chapterId)
      .where(sql`${table.status} = 'pending'`),
  ],
);

export type CeChapterRecord = typeof ceChapters.$inferSelect;
export type CeAssignmentRecord = typeof ceAssignments.$inferSelect;
export type CeSessionRecord = typeof ceSessions.$inferSelect;
export type CeSessionItemRecord = typeof ceSessionItems.$inferSelect;
export type AssessmentResultRecord = typeof assessmentResults.$inferSelect;
export type CeRevisionRecord = typeof ceRevisions.$inferSelect;

/**
 * Placement Prep: configured DSA sheet (e.g. Striver SDE Sheet).
 */
export const dsaSheets = pgTable('dsa_sheets', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  title: text('title').notNull(),
  sourceLabel: text('source_label').notNull(),
  isFixture: boolean('is_fixture').notNull().default(false),
  startDate: date('start_date', { mode: 'string' }).notNull(),
  targetDate: date('target_date', { mode: 'string' }).notNull(),
  timedSetTargetPct: integer('timed_set_target_pct').notNull().default(70),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Individual problems within a configured DSA sheet.
 */
export const dsaProblems = pgTable(
  'dsa_problems',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sheetId: uuid('sheet_id')
      .notNull()
      .references(() => dsaSheets.id, { onDelete: 'cascade' }),
    problemCode: text('problem_code').notNull().unique(),
    section: text('section').notNull(),
    position: integer('position').notNull(),
    title: text('title').notNull(),
    sourceUrl: text('source_url').notNull(),
    milestoneId: uuid('milestone_id').references(() => milestones.id, {
      onDelete: 'set null',
    }),
    flaggedForRevisit: boolean('flagged_for_revisit').notNull().default(false),
  },
  (table) => [
    uniqueIndex('dsa_problems_sheet_section_pos_idx').on(
      table.sheetId,
      table.section,
      table.position,
    ),
  ],
);

/**
 * Idempotent DSA study burst / timed set sessions.
 */
export const dsaSessions = pgTable('dsa_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  sheetId: uuid('sheet_id')
    .notNull()
    .references(() => dsaSheets.id, { onDelete: 'cascade' }),
  actualDate: date('actual_date', { mode: 'string' }).notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  isTimedSet: boolean('is_timed_set').notNull().default(false),
  timedScorePct: integer('timed_score_pct'),
  note: text('note'),
  clientRequestId: text('client_request_id').notNull().unique(),
  inputHash: text('input_hash').notNull(),
});

/**
 * Individual problem attempts (manual or imported) with import deduplication.
 */
export const dsaAttempts = pgTable(
  'dsa_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id').references(() => dsaSessions.id, {
      onDelete: 'cascade',
    }),
    problemId: uuid('problem_id')
      .notNull()
      .references(() => dsaProblems.id, { onDelete: 'cascade' }),
    actualDate: date('actual_date', { mode: 'string' }).notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    outcome: text('outcome').notNull(),
    isRevisit: boolean('is_revisit').notNull().default(false),
    importSource: text('import_source'),
    externalRef: text('external_ref'),
  },
  (table) => [
    check(
      'dsa_attempts_outcome_check',
      sql`${table.outcome} IN ('attempted', 'solved_with_help', 'solved_independently')`,
    ),
    uniqueIndex('dsa_attempts_import_dedupe_idx')
      .on(table.importSource, table.externalRef)
      .where(
        sql`${table.importSource} IS NOT NULL AND ${table.externalRef} IS NOT NULL`,
      ),
  ],
);

export type DsaSheetRecord = typeof dsaSheets.$inferSelect;
export type DsaProblemRecord = typeof dsaProblems.$inferSelect;
export type DsaSessionRecord = typeof dsaSessions.$inferSelect;
export type DsaAttemptRecord = typeof dsaAttempts.$inferSelect;

/**
 * Social Life: people (name is sufficient to start; stage & rating are manual).
 */
export const people = pgTable(
  'people',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    stage: text('stage'),
    rating: integer('rating'),
    pinnedToHome: boolean('pinned_to_home').notNull().default(false),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('people_single_home_pin_idx')
      .on(table.pinnedToHome)
      .where(sql`${table.pinnedToHome} = true`),
    check(
      'people_rating_check',
      sql`${table.rating} IS NULL OR (${table.rating} >= 1 AND ${table.rating} <= 5)`,
    ),
  ],
);

/**
 * Dated journal entries & private reflections per person.
 */
export const socialEntries = pgTable('social_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  personId: uuid('person_id')
    .notNull()
    .references(() => people.id, { onDelete: 'cascade' }),
  actualDate: date('actual_date', { mode: 'string' }).notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  experience: text('experience').notNull(),
  privateReflection: text('private_reflection'),
  clientRequestId: text('client_request_id').unique(),
  inputHash: text('input_hash'),
});

/**
 * Social ideas, promises (follow-ups), waiting_reply, tentative outings, and confirmed plans.
 */
export const socialPlans = pgTable(
  'social_plans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    sourceEntryId: uuid('source_entry_id').references(() => socialEntries.id, {
      onDelete: 'set null',
    }),
    kind: text('kind').notNull(),
    state: text('state').notNull().default('open'),
    scheduledDate: date('scheduled_date', { mode: 'string' }),
    description: text('description').notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'social_plans_kind_check',
      sql`${table.kind} IN ('idea', 'promise', 'waiting_reply', 'tentative', 'confirmed')`,
    ),
    check(
      'social_plans_state_check',
      sql`${table.state} IN ('open', 'completed', 'cancelled')`,
    ),
  ],
);

export type PersonRecord = typeof people.$inferSelect;
export type SocialEntryRecord = typeof socialEntries.$inferSelect;
export type SocialPlanRecord = typeof socialPlans.$inferSelect;

/**
 * Cached Weekly Review briefings keyed by local as-of date, privacy mode, and facts hash.
 */
export const weeklyReviews = pgTable(
  'weekly_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    weekStart: date('week_start', { mode: 'string' }).notNull(),
    asOfDate: date('as_of_date', { mode: 'string' }).notNull(),
    privacy: boolean('privacy').notNull().default(false),
    factsHash: text('facts_hash').notNull(),
    metricsPayload: jsonb('metrics_payload')
      .$type<Record<string, unknown>>()
      .notNull(),
    proseBriefing: text('prose_briefing'),
    proseStatus: text('prose_status').notNull().default('deterministic_only'),
    calculatedAt: timestamp('calculated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('weekly_reviews_cache_key_idx').on(
      table.asOfDate,
      table.privacy,
      table.factsHash,
    ),
    check(
      'weekly_reviews_prose_status_check',
      sql`${table.proseStatus} IN ('deterministic_only', 'refreshing', 'ready', 'failed')`,
    ),
  ],
);

export type WeeklyReviewRecord = typeof weeklyReviews.$inferSelect;

/**
 * Hagen LangGraph execution runs with durable state, retry scheduling, and worker lease fencing.
 */
export const hagenRuns = pgTable(
  'hagen_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    trigger: text('trigger').notNull(),
    originalRequest: text('original_request').notNull(),
    preparedRequest: jsonb('prepared_request').$type<Record<string, unknown>>(),
    contextRefs: jsonb('context_refs').$type<Record<string, unknown>>(),
    contextCutoff: date('context_cutoff', { mode: 'string' }).notNull(),
    inputVersion: integer('input_version'),
    parentRunId: uuid('parent_run_id'),
    status: text('status').notNull().default('queued'),
    lastStep: text('last_step'),
    attemptCount: integer('attempt_count').notNull().default(0),
    repairAttempts: integer('repair_attempts').notNull().default(0),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
    errorCategory: text('error_category'),
    sanitizedError: text('sanitized_error'),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    leaseToken: integer('lease_token').notNull().default(0),
    model: text('model'),
    tokenUsage: jsonb('token_usage').$type<{
      promptTokens?: number;
      completionTokens?: number;
      totalTokens?: number;
    } | null>(),
    validatedOutput: jsonb('validated_output').$type<Record<
      string,
      unknown
    > | null>(),
    clientRequestId: text('client_request_id').unique(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'hagen_runs_status_check',
      sql`${table.status} IN ('queued', 'running', 'retry_wait', 'paused_credential', 'completed', 'failed', 'cancelled')`,
    ),
  ],
);

/**
 * Hagen proposals storing computed options, supersession state, and approval links.
 */
export const hagenProposals = pgTable(
  'hagen_proposals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceRunId: uuid('source_run_id')
      .notNull()
      .references(() => hagenRuns.id, { onDelete: 'cascade' }),
    basePlanVersionId: uuid('base_plan_version_id')
      .notNull()
      .references(() => planVersions.id, { onDelete: 'cascade' }),
    factRevision: text('fact_revision').notNull(),
    scheduleProposalId: uuid('schedule_proposal_id').references(
      () => scheduleProposals.id,
      { onDelete: 'set null' },
    ),
    options: jsonb('options').$type<Array<Record<string, unknown>>>().notNull(),
    selectedOptionId: text('selected_option_id'),
    status: text('status').notNull().default('pending'),
    appliedPlanVersionId: uuid('applied_plan_version_id').references(
      () => planVersions.id,
    ),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'hagen_proposals_status_check',
      sql`${table.status} IN ('pending', 'applied', 'superseded', 'stale', 'dismissed')`,
    ),
  ],
);

/**
 * Hagen durable preferences and tentative observations with evidence references.
 */
export const hagenMemory = pgTable(
  'hagen_memory',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull(),
    scope: text('scope').notNull(),
    key: text('key').notNull(),
    content: text('content').notNull(),
    evidenceRefs: jsonb('evidence_refs')
      .$type<Array<{ type: string; id: string; detail?: string }>>()
      .notNull()
      .default([]),
    confirmationStatus: text('confirmation_status')
      .notNull()
      .default('tentative'),
    lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'hagen_memory_kind_check',
      sql`${table.kind} IN ('preference', 'observation')`,
    ),
    check(
      'hagen_memory_status_check',
      sql`${table.confirmationStatus} IN ('confirmed', 'tentative', 'retired')`,
    ),
  ],
);

export type HagenRunRecord = typeof hagenRuns.$inferSelect;
export type HagenProposalRecord = typeof hagenProposals.$inferSelect;
export type HagenMemoryRecord = typeof hagenMemory.$inferSelect;
