import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import {
  completeRevisionSchema,
  confirmChapterCompletionSchema,
  correctCeSessionSchema,
  createAssignmentSchema,
  createChapterSchema,
  logCeSessionSchema,
  recordAssessmentSchema,
  updateAssignmentSchema,
  updateCeConfidenceSchema,
} from './ce.schemas';
import { CeService } from './ce.service';

function parseOrThrow<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const message = result.error.issues
      .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
      .join('; ');
    throw new BadRequestException(message);
  }
  return result.data;
}

@Controller('ce')
export class CeController {
  constructor(private readonly ceService: CeService) {}

  @Post('chapters')
  createChapter(@Body() body: unknown) {
    return this.ceService.createChapter(
      parseOrThrow(createChapterSchema, body),
    );
  }

  @Get('chapters')
  listChapters(@Query('subject') subject?: string) {
    return this.ceService.listChapters(subject);
  }

  @Get('chapters/:id')
  getChapterDetail(@Param('id', new ParseUUIDPipe()) chapterId: string) {
    return this.ceService.getChapterDetail(chapterId);
  }

  @Patch('chapters/:id/confidence')
  async updateConfidence(
    @Param('id', new ParseUUIDPipe()) chapterId: string,
    @Body() body: unknown,
  ) {
    const { confidence } = parseOrThrow(updateCeConfidenceSchema, body);
    const { updated } = await this.ceService.setChapterConfidence(
      chapterId,
      confidence,
    );
    return { manualConfidence: updated.manualConfidence };
  }

  @Post('chapters/:id/assignments')
  addAssignment(
    @Param('id', new ParseUUIDPipe()) chapterId: string,
    @Body() body: unknown,
  ) {
    return this.ceService.addAssignment(
      chapterId,
      parseOrThrow(createAssignmentSchema, body),
    );
  }

  @Patch('assignments/:id')
  updateAssignment(
    @Param('id', new ParseUUIDPipe()) assignmentId: string,
    @Body() body: unknown,
  ) {
    return this.ceService.updateAssignment(
      assignmentId,
      parseOrThrow(updateAssignmentSchema, body),
    );
  }

  @Post('assessments')
  @HttpCode(HttpStatus.CREATED)
  recordAssessment(@Body() body: unknown) {
    return this.ceService.recordAssessment(
      parseOrThrow(recordAssessmentSchema, body),
    );
  }

  @Get('readiness')
  getReadinessLevels() {
    return this.ceService.getReadinessLevels();
  }

  @Get('home')
  getHomeReadModel() {
    return this.ceService.getHomeReadModel();
  }

  @Post('sessions')
  @HttpCode(HttpStatus.OK)
  logStudyBurst(@Body() body: unknown) {
    return this.ceService.logStudyBurst(parseOrThrow(logCeSessionSchema, body));
  }

  @Patch('sessions/:id')
  correctStudySession(
    @Param('id', new ParseUUIDPipe()) sessionId: string,
    @Body() body: unknown,
  ) {
    return this.ceService.correctStudySession(
      sessionId,
      parseOrThrow(correctCeSessionSchema, body),
    );
  }

  @Post('chapters/:id/complete')
  @HttpCode(HttpStatus.OK)
  confirmFirstPassCompletion(
    @Param('id', new ParseUUIDPipe()) chapterId: string,
    @Body() body: unknown,
  ) {
    return this.ceService.confirmFirstPassCompletion(
      chapterId,
      parseOrThrow(confirmChapterCompletionSchema, body),
    );
  }

  @Post('revisions/:id/complete')
  @HttpCode(HttpStatus.OK)
  completeRevision(
    @Param('id', new ParseUUIDPipe()) revisionId: string,
    @Body() body: unknown,
  ) {
    return this.ceService.completeRevision(
      revisionId,
      parseOrThrow(completeRevisionSchema, body),
    );
  }
}
