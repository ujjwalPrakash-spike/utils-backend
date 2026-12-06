import { z } from 'zod';
import { localDateSchema } from '../planning/planning.schemas';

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

export const createAssignmentSchema = z.object({
  milestoneCode: z.string().min(1).optional(),
  passNumber: z.number().int().min(1).default(1),
  kind: z.enum(['lectures', 'workbook', 'pyq', 'revision', 'notes']),
  resourceName: z.string().min(1),
  itemRange: z.string().optional(),
  targetCount: z.number().int().min(1),
  completedCount: z.number().int().min(0).default(0),
  bookmark: z.string().optional(),
  flaggedItems: z.array(z.string()).default([]),
});

export type CreateAssignmentInput = z.infer<typeof createAssignmentSchema>;

export const updateAssignmentSchema = z.object({
  milestoneCode: z.string().min(1).nullable().optional(),
  resourceName: z.string().min(1).optional(),
  itemRange: z.string().nullable().optional(),
  targetCount: z.number().int().min(1).optional(),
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
