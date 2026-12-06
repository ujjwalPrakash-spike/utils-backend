import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  smallint,
  text,
  timestamp,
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

export type OwnerCredential = typeof ownerCredentials.$inferSelect;
export type SessionRecord = typeof sessions.$inferSelect;
