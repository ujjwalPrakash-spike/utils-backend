import { z } from 'zod';
import { localDateSchema } from '../planning/planning.schemas';

export const createSheetSchema = z.object({
  code: z.string().min(1),
  title: z.string().min(1),
  sourceLabel: z.string().min(1).default('Striver Sheet (Test Fixture)'),
  isFixture: z.boolean().default(false),
  startDate: localDateSchema,
  targetDate: localDateSchema,
  timedSetTargetPct: z.number().int().min(1).max(100).default(70),
  problems: z
    .array(
      z.object({
        problemCode: z.string().min(1),
        section: z.string().min(1),
        position: z.number().int().min(1),
        title: z.string().min(1),
        sourceUrl: z.string().url(),
        milestoneCode: z.string().min(1).optional(),
        flaggedForRevisit: z.boolean().default(false),
      }),
    )
    .min(1),
});

export type CreateSheetInput = z.infer<typeof createSheetSchema>;

export const logDsaSessionSchema = z.object({
  sheetId: z.string().uuid(),
  actualDate: localDateSchema,
  isTimedSet: z.boolean().default(false),
  timedScorePct: z.number().int().min(0).max(100).optional(),
  note: z.string().max(1000).optional(),
  clientRequestId: z.string().min(1),
  attempts: z
    .array(
      z.object({
        problemCode: z.string().min(1),
        outcome: z.enum([
          'attempted',
          'solved_with_help',
          'solved_independently',
        ]),
        isRevisit: z.boolean().default(false),
        flagForRevisit: z.boolean().optional(),
      }),
    )
    .min(1),
});

export type LogDsaSessionInput = z.infer<typeof logDsaSessionSchema>;

export const correctDsaAttemptSchema = z.object({
  outcome: z.enum(['attempted', 'solved_with_help', 'solved_independently']),
  actualDate: localDateSchema.optional(),
  isRevisit: z.boolean().optional(),
  note: z.string().max(500).optional(),
});

export type CorrectDsaAttemptInput = z.infer<typeof correctDsaAttemptSchema>;

export const importDsaAttemptsSchema = z.object({
  sheetId: z.string().uuid(),
  items: z
    .array(
      z.object({
        problemCode: z.string().min(1),
        actualDate: localDateSchema,
        outcome: z.enum([
          'attempted',
          'solved_with_help',
          'solved_independently',
        ]),
        importSource: z.string().min(1),
        externalRef: z.string().min(1),
        matchExistingAttemptId: z.string().uuid().optional(),
      }),
    )
    .min(1),
});

export type ImportDsaAttemptsInput = z.infer<typeof importDsaAttemptsSchema>;
