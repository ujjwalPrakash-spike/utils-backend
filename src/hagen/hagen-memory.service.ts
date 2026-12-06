import { Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, ne } from 'drizzle-orm';
import { ClockService } from '../common/clock.service';
import { DatabaseService } from '../database/database.service';
import { changeEvents, hagenMemory } from '../database/schema';

export interface CreateMemoryInput {
  kind: 'preference' | 'observation';
  scope: 'global' | 'ce' | 'placement' | 'social';
  key: string;
  content: string;
  evidenceRefs?: Array<{ type: string; id: string; detail?: string }>;
  confirmationStatus?: 'confirmed' | 'tentative' | 'retired';
}

export interface UpdateMemoryInput {
  content?: string;
  confirmationStatus?: 'confirmed' | 'tentative' | 'retired';
}

@Injectable()
export class HagenMemoryService {
  constructor(
    private readonly database: DatabaseService,
    private readonly clock: ClockService,
  ) {}

  async recordMemory(input: CreateMemoryInput) {
    const now = this.clock.now();
    const [created] = await this.database.db
      .insert(hagenMemory)
      .values({
        kind: input.kind,
        scope: input.scope,
        key: input.key,
        content: input.content,
        evidenceRefs: input.evidenceRefs ?? [],
        confirmationStatus:
          input.confirmationStatus ??
          (input.kind === 'preference' ? 'confirmed' : 'tentative'),
        lastVerifiedAt: now,
      })
      .returning();
    return created;
  }

  async updateMemory(memoryId: string, input: UpdateMemoryInput) {
    const [existing] = await this.database.db
      .select()
      .from(hagenMemory)
      .where(eq(hagenMemory.id, memoryId))
      .limit(1);
    if (!existing) {
      throw new NotFoundException(`Hagen memory "${memoryId}" not found.`);
    }

    const [updated] = await this.database.db
      .update(hagenMemory)
      .set({
        content: input.content ?? existing.content,
        confirmationStatus:
          input.confirmationStatus ?? existing.confirmationStatus,
        lastVerifiedAt: this.clock.now(),
        updatedAt: this.clock.now(),
      })
      .where(eq(hagenMemory.id, existing.id))
      .returning();

    return updated;
  }

  async listActiveMemories(scope?: string) {
    if (scope) {
      return this.database.db
        .select()
        .from(hagenMemory)
        .where(
          and(
            eq(hagenMemory.scope, scope),
            ne(hagenMemory.confirmationStatus, 'retired'),
          ),
        )
        .orderBy(desc(hagenMemory.updatedAt));
    }
    return this.database.db
      .select()
      .from(hagenMemory)
      .where(ne(hagenMemory.confirmationStatus, 'retired'))
      .orderBy(desc(hagenMemory.updatedAt));
  }

  async getPostponementCountFromEvents(): Promise<number> {
    const rows = await this.database.db
      .select({ id: changeEvents.id })
      .from(changeEvents)
      .where(eq(changeEvents.action, 'postponement'));
    return rows.length;
  }
}
