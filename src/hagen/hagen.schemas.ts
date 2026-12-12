import { z } from 'zod';
import { localDateSchema } from '../planning/planning.schemas';

export const createHagenRunSchema = z.object({
  trigger: z
    .enum(['free_text', 'chapter_completed', 'weekly_briefing', 'follow_up'])
    .default('free_text'),
  originalRequest: z.string().trim().min(1).max(6000),
  targetDates: z.array(localDateSchema).max(30).optional(),
  parentRunId: z.string().uuid().optional(),
  chapterId: z.string().uuid().optional(),
  clientRequestId: z.string().min(1).max(160).optional(),
  runInline: z.boolean().default(false),
});

export type CreateHagenRunInput = z.infer<typeof createHagenRunSchema>;

export const approveHagenProposalSchema = z.object({
  optionId: z.string().min(1),
  idempotencyKey: z.string().min(1),
  approvalReason: z.string().min(1).default('Approved Hagen schedule option'),
});

export type ApproveHagenProposalInput = z.infer<
  typeof approveHagenProposalSchema
>;

export const createHagenMemorySchema = z.object({
  kind: z.enum(['preference', 'observation']),
  scope: z.enum(['global', 'ce', 'placement', 'social']).default('global'),
  key: z.string().min(1),
  content: z.string().min(1),
  evidenceRefs: z
    .array(
      z.object({
        type: z.string().min(1),
        id: z.string().min(1),
        detail: z.string().optional(),
      }),
    )
    .default([]),
  confirmationStatus: z.enum(['confirmed', 'tentative', 'retired']).optional(),
});

export const updateHagenMemorySchema = z.object({
  content: z.string().min(1).optional(),
  confirmationStatus: z.enum(['confirmed', 'tentative', 'retired']).optional(),
});
