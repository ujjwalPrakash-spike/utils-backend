import { z } from 'zod';
import { localDateSchema } from '../planning/planning.schemas';

export const socialPlanKindSchema = z.enum([
  'idea',
  'promise',
  'waiting_reply',
  'tentative',
  'confirmed',
]);

export const createPersonSchema = z.object({
  name: z.string().min(1),
  stage: z.string().min(1).optional(),
  rating: z.number().int().min(1).max(5).optional(),
  pinnedToHome: z.boolean().default(false),
});

export type CreatePersonInput = z.infer<typeof createPersonSchema>;

export const updatePersonSchema = z.object({
  name: z.string().min(1).optional(),
  stage: z.string().min(1).nullable().optional(),
  rating: z.number().int().min(1).max(5).nullable().optional(),
  pinnedToHome: z.boolean().optional(),
  archived: z.boolean().optional(),
});

export type UpdatePersonInput = z.infer<typeof updatePersonSchema>;

export const createSocialPlanSchema = z.object({
  personId: z.string().uuid(),
  kind: socialPlanKindSchema,
  scheduledDate: localDateSchema.optional(),
  description: z.string().min(1),
});

export type CreateSocialPlanInput = z.infer<typeof createSocialPlanSchema>;

export const updateSocialPlanSchema = z.object({
  kind: socialPlanKindSchema.optional(),
  state: z.enum(['open', 'completed', 'cancelled']).optional(),
  scheduledDate: localDateSchema.nullable().optional(),
  description: z.string().min(1).optional(),
});

export type UpdateSocialPlanInput = z.infer<typeof updateSocialPlanSchema>;

export const logSocialInteractionSchema = z.object({
  personId: z.string().uuid(),
  actualDate: localDateSchema,
  experience: z.string().min(1),
  privateReflection: z.string().optional(),
  completePlanId: z.string().uuid().optional(),
  newPlan: z
    .object({
      kind: socialPlanKindSchema,
      scheduledDate: localDateSchema.optional(),
      description: z.string().min(1),
    })
    .optional(),
  clientRequestId: z.string().min(1),
});

export type LogSocialInteractionInput = z.infer<
  typeof logSocialInteractionSchema
>;

export const peopleByWeekQuerySchema = z.object({
  from: localDateSchema,
  to: localDateSchema,
  privacy: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

export type PeopleByWeekQuery = z.infer<typeof peopleByWeekQuerySchema>;
