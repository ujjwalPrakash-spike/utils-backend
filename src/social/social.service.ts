import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as crypto from 'node:crypto';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import {
  people,
  socialEntries,
  socialPlans,
  type SocialPlanRecord,
} from '../database/schema';
import { compareDates } from '../planning/date-utils';
import { PlanningRepository } from '../planning/planning.repository';
import type {
  CreatePersonInput,
  CreateSocialPlanInput,
  LogSocialInteractionInput,
  PeopleByWeekQuery,
  UpdatePersonInput,
  UpdateSocialPlanInput,
} from './social.schemas';

@Injectable()
export class SocialService {
  constructor(
    private readonly database: DatabaseService,
    private readonly planningRepo: PlanningRepository,
  ) {}

  async createPerson(input: CreatePersonInput) {
    return this.database.db.transaction(async (tx) => {
      if (input.pinnedToHome) {
        await tx
          .update(people)
          .set({ pinnedToHome: false, updatedAt: new Date() })
          .where(eq(people.pinnedToHome, true));
      }

      const [created] = await tx
        .insert(people)
        .values({
          name: input.name,
          stage: input.stage ?? null,
          rating: input.rating ?? null,
          pinnedToHome: input.pinnedToHome,
        })
        .returning();
      return created;
    });
  }

  async updatePerson(personId: string, input: UpdatePersonInput) {
    return this.database.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(people)
        .where(eq(people.id, personId))
        .for('update');
      if (!existing) {
        throw new NotFoundException(`Person "${personId}" not found.`);
      }

      if (input.pinnedToHome === true) {
        await tx
          .update(people)
          .set({ pinnedToHome: false, updatedAt: new Date() })
          .where(eq(people.pinnedToHome, true));
      }

      const now = new Date();
      let archivedAt = existing.archivedAt;
      if (input.archived === true && !existing.archivedAt) {
        archivedAt = now;
      } else if (input.archived === false) {
        archivedAt = null;
      }

      const [updated] = await tx
        .update(people)
        .set({
          name: input.name ?? existing.name,
          stage: input.stage !== undefined ? input.stage : existing.stage,
          rating: input.rating !== undefined ? input.rating : existing.rating,
          pinnedToHome:
            input.pinnedToHome !== undefined
              ? input.pinnedToHome
              : existing.pinnedToHome,
          archivedAt,
          updatedAt: now,
        })
        .where(eq(people.id, existing.id))
        .returning();

      return updated;
    });
  }

  async listPeople(includeArchived: boolean = false) {
    if (includeArchived) {
      return this.database.db.select().from(people).orderBy(asc(people.name));
    }
    return this.database.db
      .select()
      .from(people)
      .where(isNull(people.archivedAt))
      .orderBy(asc(people.name));
  }

  async getPersonDetail(personId: string) {
    const [person] = await this.database.db
      .select()
      .from(people)
      .where(eq(people.id, personId))
      .limit(1);
    if (!person) {
      throw new NotFoundException(`Person "${personId}" not found.`);
    }

    const [entries, plans] = await Promise.all([
      this.database.db
        .select()
        .from(socialEntries)
        .where(eq(socialEntries.personId, person.id))
        .orderBy(
          desc(socialEntries.actualDate),
          desc(socialEntries.recordedAt),
        ),
      this.database.db
        .select()
        .from(socialPlans)
        .where(eq(socialPlans.personId, person.id))
        .orderBy(asc(socialPlans.scheduledDate), desc(socialPlans.createdAt)),
    ]);

    return { person, entries, plans };
  }

  async createPlan(input: CreateSocialPlanInput) {
    const [person] = await this.database.db
      .select()
      .from(people)
      .where(eq(people.id, input.personId))
      .limit(1);
    if (!person) {
      throw new NotFoundException(`Person "${input.personId}" not found.`);
    }

    const [created] = await this.database.db
      .insert(socialPlans)
      .values({
        personId: person.id,
        kind: input.kind,
        scheduledDate: input.scheduledDate ?? null,
        description: input.description,
      })
      .returning();
    return created;
  }

  async updatePlan(planId: string, input: UpdateSocialPlanInput) {
    const [existing] = await this.database.db
      .select()
      .from(socialPlans)
      .where(eq(socialPlans.id, planId))
      .limit(1);
    if (!existing) {
      throw new NotFoundException(`Social plan "${planId}" not found.`);
    }

    const now = new Date();
    const nextState = input.state ?? existing.state;
    const completedAt =
      nextState === 'completed'
        ? (existing.completedAt ?? now)
        : nextState === 'open'
          ? null
          : existing.completedAt;

    const [updated] = await this.database.db
      .update(socialPlans)
      .set({
        kind: input.kind ?? existing.kind,
        state: nextState,
        scheduledDate:
          input.scheduledDate !== undefined
            ? input.scheduledDate
            : existing.scheduledDate,
        description: input.description ?? existing.description,
        completedAt,
        updatedAt: now,
      })
      .where(eq(socialPlans.id, existing.id))
      .returning();

    return updated;
  }

  async logInteraction(input: LogSocialInteractionInput) {
    const inputHash = this.hashObject({
      personId: input.personId,
      actualDate: input.actualDate,
      experience: input.experience,
      privateReflection: input.privateReflection ?? null,
      completePlanId: input.completePlanId ?? null,
      newPlan: input.newPlan ?? null,
    });

    return this.database.db.transaction(async (tx) => {
      const [existingEntry] = await tx
        .select()
        .from(socialEntries)
        .where(eq(socialEntries.clientRequestId, input.clientRequestId))
        .limit(1);
      if (existingEntry) {
        if (existingEntry.inputHash !== inputHash) {
          throw new ConflictException(
            'clientRequestId was already used with different social interaction input.',
          );
        }
        const plans = await tx
          .select()
          .from(socialPlans)
          .where(eq(socialPlans.personId, existingEntry.personId));
        return {
          idempotent: true,
          entry: existingEntry,
          plans,
        };
      }

      const [person] = await tx
        .select()
        .from(people)
        .where(eq(people.id, input.personId))
        .for('update');
      if (!person) {
        throw new NotFoundException(`Person "${input.personId}" not found.`);
      }

      const [entry] = await tx
        .insert(socialEntries)
        .values({
          personId: person.id,
          actualDate: input.actualDate,
          experience: input.experience,
          privateReflection: input.privateReflection ?? null,
          clientRequestId: input.clientRequestId,
          inputHash,
        })
        .returning();

      const now = new Date();
      let completedPlan: SocialPlanRecord | null = null;
      if (input.completePlanId) {
        const [targetPlan] = await tx
          .select()
          .from(socialPlans)
          .where(eq(socialPlans.id, input.completePlanId))
          .for('update');
        if (!targetPlan || targetPlan.personId !== person.id) {
          throw new BadRequestException(
            `Plan "${input.completePlanId}" does not belong to person "${person.id}".`,
          );
        }
        [completedPlan] = await tx
          .update(socialPlans)
          .set({
            state: 'completed',
            completedAt: now,
            updatedAt: now,
          })
          .where(eq(socialPlans.id, targetPlan.id))
          .returning();
      }

      let createdPlan: SocialPlanRecord | null = null;
      if (input.newPlan) {
        [createdPlan] = await tx
          .insert(socialPlans)
          .values({
            personId: person.id,
            sourceEntryId: entry.id,
            kind: input.newPlan.kind,
            scheduledDate: input.newPlan.scheduledDate ?? null,
            description: input.newPlan.description,
          })
          .returning();
      }

      // Keep journal experience and private reflection text out of diagnostic/audit logs
      await this.planningRepo.appendChangeEvent(tx, {
        entityType: 'social_entry',
        entityId: entry.id,
        action: 'social_interaction_logged',
        afterPayload: {
          personId: person.id,
          actualDate: input.actualDate,
          completedPlanId: completedPlan?.id ?? null,
          createdPlanId: createdPlan?.id ?? null,
        },
      });

      return {
        idempotent: false,
        entry,
        completedPlan,
        createdPlan,
      };
    });
  }

  async getPeopleByWeek(query: PeopleByWeekQuery) {
    if (compareDates(query.from, query.to) > 0) {
      throw new BadRequestException('"from" date must be <= "to" date.');
    }

    const [activePeople, allPlans] = await Promise.all([
      this.database.db
        .select()
        .from(people)
        .where(isNull(people.archivedAt))
        .orderBy(asc(people.name)),
      this.database.db
        .select()
        .from(socialPlans)
        .where(eq(socialPlans.state, 'open'))
        .orderBy(asc(socialPlans.scheduledDate), asc(socialPlans.createdAt)),
    ]);

    const plansByPerson = new Map<string, typeof allPlans>();
    for (const p of allPlans) {
      const list = plansByPerson.get(p.personId) ?? [];
      list.push(p);
      plansByPerson.set(p.personId, list);
    }

    const timelines = activePeople.map((person, index) => {
      const personPlans = plansByPerson.get(person.id) ?? [];
      const redact = (descText: string) =>
        query.privacy ? '[Redacted]' : descText;

      const unscheduled = personPlans
        .filter((p) => !p.scheduledDate)
        .map((p) => ({
          id: p.id,
          kind: p.kind,
          description: redact(p.description),
        }));

      const daysMap = new Map<
        string,
        Array<{ id: string; kind: string; description: string }>
      >();
      let dueFollowUpCount = 0;

      for (const p of personPlans) {
        if (p.kind === 'promise') {
          dueFollowUpCount++;
        }
        if (
          p.scheduledDate &&
          compareDates(p.scheduledDate, query.from) >= 0 &&
          compareDates(p.scheduledDate, query.to) <= 0
        ) {
          const list = daysMap.get(p.scheduledDate) ?? [];
          list.push({
            id: p.id,
            kind: p.kind,
            description: redact(p.description),
          });
          daysMap.set(p.scheduledDate, list);
        }
      }

      const days = [...daysMap.entries()]
        .sort(([a], [b]) => compareDates(a, b))
        .map(([date, items]) => ({ date, items }));

      return {
        personId: person.id,
        name: query.privacy ? `Contact #${index + 1}` : person.name,
        stage: person.stage,
        rating: person.rating,
        pinnedToHome: person.pinnedToHome,
        dueFollowUpCount,
        unscheduled,
        days,
      };
    });

    return {
      from: query.from,
      to: query.to,
      privacy: Boolean(query.privacy),
      people: timelines,
    };
  }

  async getHomeSummary(privacy: boolean = false) {
    const [pinned] = await this.database.db
      .select()
      .from(people)
      .where(and(eq(people.pinnedToHome, true), isNull(people.archivedAt)))
      .limit(1);

    const openPlans = await this.database.db
      .select()
      .from(socialPlans)
      .where(eq(socialPlans.state, 'open'))
      .orderBy(asc(socialPlans.scheduledDate));

    const nextConfirmed = openPlans.find((p) => p.kind === 'confirmed') ?? null;

    return {
      privacy,
      pinnedPerson: pinned
        ? {
            id: pinned.id,
            name: privacy ? 'Pinned Contact' : pinned.name,
            stage: pinned.stage,
            rating: pinned.rating,
          }
        : null,
      openFollowUpCount: openPlans.filter((p) => p.kind === 'promise').length,
      nextConfirmedPlan: nextConfirmed
        ? {
            id: nextConfirmed.id,
            scheduledDate: nextConfirmed.scheduledDate,
            description: privacy ? '[Redacted]' : nextConfirmed.description,
          }
        : null,
    };
  }

  private hashObject(value: unknown): string {
    return crypto
      .createHash('sha256')
      .update(JSON.stringify(value))
      .digest('hex');
  }
}
