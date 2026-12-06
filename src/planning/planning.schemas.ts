import { z } from 'zod';
import { parseLocalDate, toHalfUnits } from './date-utils';

export const localDateSchema = z.string().refine(
  (val) => {
    try {
      parseLocalDate(val);
      return true;
    } catch {
      return false;
    }
  },
  { message: 'Must be a valid YYYY-MM-DD calendar date' },
);

export const halfDayUnitsSchema = z.number().refine(
  (val) => {
    try {
      toHalfUnits(val);
      return true;
    } catch {
      return false;
    }
  },
  { message: 'Must be a non-negative whole or half study day (0.5 increment)' },
);

export const createBasePlanSchema = z.object({
  approvalReason: z.string().min(1).default('Initial Base Plan'),
  goals: z
    .array(
      z.object({
        workspace: z.enum(['ce', 'placement', 'social']),
        title: z.string().min(1),
        outcome: z.string().min(1),
        targetDate: localDateSchema,
        isProtected: z.boolean().default(false),
        successCriteria: z.string().optional(),
      }),
    )
    .min(1),
  milestones: z
    .array(
      z.object({
        code: z.string().min(1),
        title: z.string().min(1),
        goalIndex: z.number().int().min(0),
        kind: z
          .enum(['study', 'dsa_batch', 'revision', 'assessment', 'social'])
          .default('study'),
        completionRule: z.string().min(1).default('full_estimate'),
        startDate: localDateSchema,
        dueDate: localDateSchema,
        estimateDays: halfDayUnitsSchema.refine((v) => v > 0, {
          message: 'estimateDays must be > 0',
        }),
        policy: z.enum(['fixed', 'movable']).default('movable'),
      }),
    )
    .min(1),
  dependencies: z
    .array(
      z.object({
        predecessorCode: z.string().min(1),
        successorCode: z.string().min(1),
      }),
    )
    .default([]),
  capacities: z
    .array(
      z.object({
        date: localDateSchema,
        capacityUnits: halfDayUnitsSchema,
        purpose: z
          .enum(['study', 'contingency', 'protected_revision', 'unavailable'])
          .default('study'),
      }),
    )
    .min(1),
});

export type CreateBasePlanInput = z.infer<typeof createBasePlanSchema>;

export const logProgressSchema = z.object({
  milestoneCode: z.string().min(1),
  kind: z.enum(['work', 'completion', 'correction']).default('work'),
  actualDate: localDateSchema,
  unitsDelta: halfDayUnitsSchema.default(0),
  remainingEstimateOverride: halfDayUnitsSchema.optional(),
  completed: z.boolean().default(false),
  note: z.string().max(1000).optional(),
  clientRequestId: z.string().min(1),
});

export type LogProgressInput = z.infer<typeof logProgressSchema>;

export const correctProgressSchema = z.object({
  unitsDelta: halfDayUnitsSchema,
  actualDate: localDateSchema.optional(),
  completed: z.boolean().optional(),
  note: z.string().max(1000).optional(),
  clientRequestId: z.string().min(1),
});

export type CorrectProgressInput = z.infer<typeof correctProgressSchema>;

export const updateCapacitySchema = z.object({
  date: localDateSchema,
  capacityUnits: halfDayUnitsSchema,
  purpose: z.enum([
    'study',
    'contingency',
    'protected_revision',
    'unavailable',
  ]),
  reason: z.string().max(500).optional(),
});

export type UpdateCapacityInput = z.infer<typeof updateCapacitySchema>;

export const approveProposalSchema = z.object({
  idempotencyKey: z.string().min(1),
  approvalReason: z.string().min(1).default('Approved schedule update'),
});

export type ApproveProposalInput = z.infer<typeof approveProposalSchema>;

export const calendarQuerySchema = z.object({
  from: localDateSchema,
  to: localDateSchema,
  workspace: z.enum(['ce', 'placement', 'social']).optional(),
  privacy: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

export type CalendarQueryInput = z.infer<typeof calendarQuerySchema>;
