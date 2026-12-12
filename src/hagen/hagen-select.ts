import { getTableColumns, getTableName, sql } from 'drizzle-orm';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { DrizzleDatabase } from '../database/database.service';
import * as schema from '../database/schema';

// Deliberately select domain tables and display fields. Credentials, session
// tokens, internal run state, idempotency hashes and audit payloads stay private.
const tables = {
  goals: schema.goals,
  plan_versions: schema.planVersions,
  milestones: schema.milestones,
  milestone_schedule: schema.milestoneSchedule,
  milestone_dependencies: schema.milestoneDependencies,
  day_capacity: schema.dayCapacity,
  progress_entries: schema.progressEntries,
  ce_chapters: schema.ceChapters,
  ce_assignments: schema.ceAssignments,
  ce_revisions: schema.ceRevisions,
  ce_sessions: schema.ceSessions,
  ce_session_items: schema.ceSessionItems,
  assessment_results: schema.assessmentResults,
  dsa_sheets: schema.dsaSheets,
  dsa_problems: schema.dsaProblems,
  dsa_sessions: schema.dsaSessions,
  dsa_attempts: schema.dsaAttempts,
  people: schema.people,
  social_plans: schema.socialPlans,
  social_entries: schema.socialEntries,
};

const columnsFor = (table: (typeof tables)[keyof typeof tables]) =>
  Object.fromEntries(
    Object.entries(getTableColumns(table)).filter(
      ([name]) =>
        ![
          'clientRequestId',
          'inputHash',
          'dedupeHash',
          'normalizedHash',
          'privateReflection',
          'experience',
        ].includes(name),
    ),
  );

export function inspectAgentSchema(selected?: keyof typeof tables) {
  if (!selected) return { tables: Object.keys(tables) };
  const table = tables[selected];
  const config = getTableConfig(table);
  const columns = columnsFor(table);
  return {
    table: selected,
    columns: Object.fromEntries(
      Object.entries(columns).map(([key, column]) => [
        key,
        {
          type: column.getSQLType(),
          nullable: !column.notNull,
          primary: column.primary,
        },
      ]),
    ),
    foreignKeys: config.foreignKeys.map((key) => {
      const ref = key.reference();
      return {
        columns: ref.columns.map((column) =>
          Object.keys(columns).find((field) => columns[field] === column),
        ),
        table: getTableName(ref.foreignTable),
        targetColumns: ref.foreignColumns.map((column) => column.name),
        onDelete: key.onDelete,
      };
    }),
    constraints: config.checks.map((check) => check.name),
  };
}

const scalar = z.union([z.string().max(250), z.number(), z.boolean()]);
export const selectSchema = z
  .object({
    table: z.enum(
      Object.keys(tables) as [keyof typeof tables, ...(keyof typeof tables)[]],
    ),
    columns: z.array(z.string().max(60)).min(1).max(12),
    where: z
      .array(
        z
          .object({
            column: z.string().max(60),
            op: z.enum(['eq', 'lt', 'lte', 'gt', 'gte', 'contains', 'is_null']),
            value: scalar.optional(),
          })
          .strict(),
      )
      .max(8)
      .default([]),
    order: z
      .array(
        z
          .object({ column: z.string(), direction: z.enum(['asc', 'desc']) })
          .strict(),
      )
      .max(3)
      .default([]),
    limit: z.number().int().min(1).max(50).default(20),
    offset: z.number().int().min(0).max(10000).default(0),
  })
  .strict();

export async function selectDomainRows(
  db: DrizzleDatabase,
  input: z.infer<typeof selectSchema>,
) {
  const table = tables[input.table];
  const columns = columnsFor(table);
  const lookup = (key: string) => {
    if (!Object.hasOwn(columns, key))
      throw new Error(`Unknown or unavailable column: ${key}.`);
    return columns[key];
  };
  const projection = input.columns.map(
    (key) => sql`${lookup(key)} AS ${sql.identifier(key)}`,
  );
  const operators = {
    eq: sql`=`,
    lt: sql`<`,
    lte: sql`<=`,
    gt: sql`>`,
    gte: sql`>=`,
  };
  const filters = input.where.map(({ column, op, value }) => {
    const field = lookup(column);
    if (op === 'is_null') return sql`${field} IS NULL`;
    if (value === undefined) throw new Error('Comparison requires a value.');
    if (op === 'contains')
      return sql`strpos(lower(${field}::text), lower(${String(value)})) > 0`;
    return sql`${field} ${operators[op]} ${value}`;
  });
  const order = input.order.map(
    ({ column, direction }) =>
      sql`${lookup(column)} ${direction === 'asc' ? sql`ASC` : sql`DESC`}`,
  );
  // Stable tie-breaker for pagination and deterministic execution.
  order.push(sql`${lookup('id')} ASC`);
  const result = await db.execute(sql`
    SELECT ${sql.join(projection, sql`, `)} FROM ${table}
    ${filters.length ? sql`WHERE ${sql.join(filters, sql` AND `)}` : sql.empty()}
    ORDER BY ${sql.join(order, sql`, `)}
    LIMIT ${input.limit + 1} OFFSET ${input.offset}
  `);
  return {
    rows: result.rows.slice(0, input.limit),
    nextOffset:
      result.rows.length > input.limit ? input.offset + input.limit : null,
  };
}
