import { Injectable } from '@nestjs/common';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import {
  ownerCredentials,
  sessions,
  type OwnerCredential,
  type SessionRecord,
} from '../database/schema';
import { OWNER_SINGLETON_ID } from './auth.constants';

export class OwnerAlreadyProvisionedError extends Error {
  constructor() {
    super('Owner credential is already provisioned. Use owner:reset instead.');
    this.name = 'OwnerAlreadyProvisionedError';
  }
}

export class OwnerNotProvisionedError extends Error {
  constructor() {
    super(
      'Owner credential is not provisioned yet. Use owner:provision first.',
    );
    this.name = 'OwnerNotProvisionedError';
  }
}

@Injectable()
export class AuthRepository {
  constructor(private readonly database: DatabaseService) {}

  async findOwnerCredential(): Promise<OwnerCredential | null> {
    const rows = await this.database.db
      .select()
      .from(ownerCredentials)
      .where(eq(ownerCredentials.id, OWNER_SINGLETON_ID))
      .limit(1);
    return rows[0] ?? null;
  }

  async provisionOwner(passwordHash: string): Promise<OwnerCredential> {
    const inserted = await this.database.db
      .insert(ownerCredentials)
      .values({
        id: OWNER_SINGLETON_ID,
        passwordHash,
      })
      .onConflictDoNothing({ target: ownerCredentials.id })
      .returning();

    if (inserted.length === 0) {
      throw new OwnerAlreadyProvisionedError();
    }
    return inserted[0];
  }

  async resetOwnerAndRevokeAllSessions(
    passwordHash: string,
  ): Promise<{ owner: OwnerCredential; revokedSessionCount: number }> {
    return this.database.db.transaction(async (tx) => {
      const now = new Date();
      const updated = await tx
        .update(ownerCredentials)
        .set({
          passwordHash,
          updatedAt: now,
        })
        .where(eq(ownerCredentials.id, OWNER_SINGLETON_ID))
        .returning();

      if (updated.length === 0) {
        throw new OwnerNotProvisionedError();
      }

      const revoked = await tx
        .update(sessions)
        .set({ revokedAt: now })
        .where(isNull(sessions.revokedAt))
        .returning({ id: sessions.id });

      return {
        owner: updated[0],
        revokedSessionCount: revoked.length,
      };
    });
  }

  async createSessionIfCredentialUnchanged(params: {
    expectedPasswordHash: string;
    expectedUpdatedAt: Date;
    tokenDigest: string;
    deviceLabel: string | null;
    expiresAt: Date;
  }): Promise<SessionRecord | null> {
    return this.database.db.transaction(async (tx) => {
      const rows = await tx
        .select({
          passwordHash: ownerCredentials.passwordHash,
          updatedAt: ownerCredentials.updatedAt,
        })
        .from(ownerCredentials)
        .where(eq(ownerCredentials.id, OWNER_SINGLETON_ID))
        .for('share');

      const current = rows[0];
      if (
        !current ||
        current.passwordHash !== params.expectedPasswordHash ||
        current.updatedAt.getTime() !== params.expectedUpdatedAt.getTime()
      ) {
        return null;
      }

      const inserted = await tx
        .insert(sessions)
        .values({
          tokenDigest: params.tokenDigest,
          deviceLabel: params.deviceLabel,
          expiresAt: params.expiresAt,
        })
        .returning();
      return inserted[0];
    });
  }

  async findActiveSessionByDigest(
    tokenDigest: string,
    now: Date = new Date(),
  ): Promise<SessionRecord | null> {
    const rows = await this.database.db
      .select()
      .from(sessions)
      .where(
        and(
          eq(sessions.tokenDigest, tokenDigest),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, now),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async touchSession(sessionId: string, now: Date = new Date()): Promise<void> {
    await this.database.db
      .update(sessions)
      .set({ lastSeenAt: now })
      .where(eq(sessions.id, sessionId));
  }

  async revokeSessionById(
    sessionId: string,
    now: Date = new Date(),
  ): Promise<void> {
    await this.database.db
      .update(sessions)
      .set({ revokedAt: now })
      .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
  }
}
