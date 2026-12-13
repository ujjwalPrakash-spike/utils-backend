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
const tableName = z.enum(
  Object.keys(tables) as [keyof typeof tables, ...(keyof typeof tables)[]],
);
export const selectSchema = z
  .object({
    table: tableName,
    columns: z.array(z.string().max(60)).max(12),
    join: tableName.optional(),
    countAs: z
      .string()
      .regex(/^[a-z][A-Za-z0-9_]{0,39}$/)
      .optional(),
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
  .strict()
  .refine(
    (input) => input.columns.length > 0 || Boolean(input.countAs),
    'Choose at least one field or a count.',
  );

export const domainQueryGrants = Object.values(tables).map((table) => ({
  table: getTableName(table),
  columns: Object.values(columnsFor(table)).map((column) => column.name),
}));

export async function selectDomainRows(
  db: DrizzleDatabase,
  input: z.infer<typeof selectSchema>,
) {
  const table = tables[input.table];
  const columns = columnsFor(table);
  const joined = input.join && tables[input.join];
  const joinedColumns = input.join ? columnsFor(tables[input.join]) : {};
  const relation =
    joined && joined !== table
      ? [getTableConfig(table), getTableConfig(joined)]
          .flatMap((config) => config.foreignKeys.map((key) => key.reference()))
          .filter(
            (key) =>
              (key.columns[0].table === table && key.foreignTable === joined) ||
              (key.columns[0].table === joined && key.foreignTable === table),
          )
      : [];
  if (input.join && relation.length !== 1)
    throw new Error(
      'Choose a table with a single direct relationship to the source.',
    );
  const lookup = (key: string) => {
    const [prefix, name, extra] = key.split('.');
    const fields = extra
      ? {}
      : !name || prefix === input.table
        ? columns
        : prefix === input.join
          ? joinedColumns
          : {};
    const field = name ?? prefix;
    if (!Object.hasOwn(fields, field))
      throw new Error(`Unknown or unavailable column: ${key}.`);
    return fields[field];
  };
  if (
    new Set(input.columns).size !== input.columns.length ||
    input.columns.includes(input.countAs ?? '')
  )
    throw new Error('Choose unique output field names.');
  const projection = input.columns.map(
    (key) => sql`${lookup(key)} AS ${sql.identifier(key)}`,
  );
  if (input.countAs)
    projection.push(sql`count(*)::integer AS ${sql.identifier(input.countAs)}`);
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
  const order = input.order.map(({ column, direction }) => {
    if (
      input.countAs &&
      column !== input.countAs &&
      !input.columns.includes(column)
    )
      throw new Error(
        'Aggregate queries can only order by projected fields or the count.',
      );
    const field =
      column === input.countAs ? sql.identifier(column) : lookup(column);
    return sql`${field} ${direction === 'asc' ? sql`ASC` : sql`DESC`}`;
  });
  if (input.countAs)
    order.push(...input.columns.map((name) => sql`${lookup(name)} ASC`));
  else {
    order.push(sql`${lookup('id')} ASC`);
    if (input.join) order.push(sql`${lookup(`${input.join}.id`)} ASC`);
  }
  const [key] = relation;
  const linked = key
    ? key.columns.map(
        (column, index) => sql`${column} = ${key.foreignColumns[index]}`,
      )
    : [];
  const result = await db.execute(sql`
    SELECT ${sql.join(projection, sql`, `)} FROM ${table}
    ${joined ? sql`JOIN ${joined} ON ${sql.join(linked, sql` AND `)}` : sql.empty()}
    ${filters.length ? sql`WHERE ${sql.join(filters, sql` AND `)}` : sql.empty()}
    ${
      input.countAs && input.columns.length
        ? sql`GROUP BY ${sql.join(input.columns.map(lookup), sql`, `)}`
        : sql.empty()
    }
    ${order.length ? sql`ORDER BY ${sql.join(order, sql`, `)}` : sql.empty()}
    LIMIT ${input.limit + 1} OFFSET ${input.offset}
  `);
  if (Buffer.byteLength(JSON.stringify(result.rows)) > 48_000)
    throw new Error(
      'This result is too large. Request fewer rows or narrower fields.',
    );
  return {
    rows: result.rows.slice(0, input.limit),
    nextOffset:
      result.rows.length > input.limit ? input.offset + input.limit : null,
  };
}
