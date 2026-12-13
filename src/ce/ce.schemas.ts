import { z } from 'zod';
import {
  halfDayUnitsSchema,
  localDateSchema,
} from '../planning/planning.schemas';

export const createChapterSchema = z.object({
  subject: z.string().min(1),
  subjectCategory: z
    .enum(['technical', 'static_gs', 'current_affairs'])
    .default('technical'),
  chapterOrder: z.number().int().min(1),
  code: z.string().min(1),
  title: z.string().min(1),
  syllabusScope: z.string().min(1),
  sourceReference: z
    .string()
    .min(1)
    .default('Development fixture (not official curriculum)'),
  isVerifiedCurriculum: z.boolean().default(false),
  milestoneCode: z.string().min(1).optional(),
  manualConfidence: z.number().int().min(1).max(5).optional(),
});

export type CreateChapterInput = z.infer<typeof createChapterSchema>;

const assignmentTarget = z.number().int().min(1).max(2_147_483_647);
const revisionCount = z.number().int().min(0).max(2_147_483_647);

export const createAssignmentSchema = z.object({
  milestoneCode: z.string().min(1).optional(),
  passNumber: z.number().int().min(1).default(1),
  kind: z.enum(['lectures', 'workbook', 'pyq', 'revision', 'notes']),
  resourceName: z.string().min(1),
  itemRange: z.string().optional(),
  targetCount: assignmentTarget.optional(),
  completedCount: z.number().int().min(0).default(0),
  bookmark: z.string().optional(),
  flaggedItems: z.array(z.string()).default([]),
});

export type CreateAssignmentInput = z.infer<typeof createAssignmentSchema>;

export const updateAssignmentSchema = z.object({
  milestoneCode: z.string().min(1).nullable().optional(),
  resourceName: z.string().min(1).optional(),
  itemRange: z.string().nullable().optional(),
  targetCount: assignmentTarget.optional(),
  bookmark: z.string().nullable().optional(),
  flaggedItems: z.array(z.string()).optional(),
});

export type UpdateAssignmentInput = z.infer<typeof updateAssignmentSchema>;

export const recordAssessmentSchema = z
  .object({
    goalId: z.string().uuid().optional(),
    exam: z.enum(['ssc_je', 'gate_psu', 'ese']),
    paper: z.string().min(1),
    actualDate: localDateSchema,
    timed: z.boolean().default(true),
    score: z.number().min(0),
    maximum: z.number().positive(),
    notes: z.string().max(1000).optional(),
  })
  .refine((d) => d.score <= d.maximum, {
    message: 'score must be <= maximum',
    path: ['score'],
  });

export type RecordAssessmentInput = z.infer<typeof recordAssessmentSchema>;

export const ceSessionItemInputSchema = z.object({
  assignmentId: z.string().uuid(),
  inputMode: z.enum(['delta', 'cumulative']),
  value: z.number().int().min(0),
  bookmark: z.string().optional(),
  flaggedItems: z.array(z.string()).optional(),
  milestoneUnitsDelta: halfDayUnitsSchema.optional(),
});

export const logCeSessionSchema = z.object({
  chapterId: z.string().uuid(),
  actualDate: localDateSchema,
  manualConfidence: z.number().int().min(1).max(5).optional(),
  note: z.string().max(1000).optional(),
  clientRequestId: z.string().min(1),
  revisionCount: revisionCount.optional(),
  items: z.array(ceSessionItemInputSchema),
});

export type LogCeSessionInput = z.infer<typeof logCeSessionSchema>;

export const correctCeSessionSchema = z.object({
  clientRequestId: z.string().min(1),
  note: z.string().max(1000).nullable().optional(),
  revisionCount: revisionCount.optional(),
  items: z.array(
    z.object({
      assignmentId: z.string().uuid(),
      inputMode: z.enum(['delta', 'cumulative']),
      value: z.number().int().min(0),
      bookmark: z.string().optional(),
      flaggedItems: z.array(z.string()).optional(),
    }),
  ),
});

export type CorrectCeSessionInput = z.infer<typeof correctCeSessionSchema>;

export const confirmChapterCompletionSchema = z.object({
  actualDate: localDateSchema,
  intervalDays: z.number().int().min(1).max(90).default(3),
  revisionEstimateDays: halfDayUnitsSchema
    .refine((v) => v > 0, { message: 'revisionEstimateDays must be > 0' })
    .default(0.5),
  note: z.string().max(500).optional(),
});

export type ConfirmChapterCompletionInput = z.infer<
  typeof confirmChapterCompletionSchema
>;

export const completeRevisionSchema = z.object({
  actualDate: localDateSchema,
  note: z.string().max(500).optional(),
});

export type CompleteRevisionInput = z.infer<typeof completeRevisionSchema>;
export const updateCeConfidenceSchema = z
  .object({ confidence: z.number().int().min(1).max(5) })
  .strict();
