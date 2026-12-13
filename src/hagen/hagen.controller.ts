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
import { HagenMemoryService } from './hagen-memory.service';
import {
  approveHagenProposalSchema,
  createHagenMemorySchema,
  createHagenRunSchema,
  updateHagenMemorySchema,
} from './hagen.schemas';
import { HagenService } from './hagen.service';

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

@Controller('hagen')
export class HagenController {
  constructor(
    private readonly hagenService: HagenService,
    private readonly memoryService: HagenMemoryService,
  ) {}

  @Post('runs')
  @HttpCode(HttpStatus.ACCEPTED)
  createRun(@Body() body: unknown) {
    return this.hagenService.createRun(
      parseOrThrow(createHagenRunSchema, body),
    );
  }

  @Get('conversations')
  listConversations(@Query('offset') offset: string | undefined) {
    return this.hagenService.listConversations(
      parseOrThrow(z.coerce.number().int().min(0).default(0), offset),
    );
  }

  @Get('conversations/:runId')
  getConversation(@Param('runId', new ParseUUIDPipe()) runId: string) {
    return this.hagenService.getConversation(runId);
  }

  @Get('runs/:id')
  getRunStatus(@Param('id', new ParseUUIDPipe()) runId: string) {
    return this.hagenService.getRunStatus(runId);
  }

  @Post('runs/:id/cancel')
  @HttpCode(HttpStatus.OK)
  cancelRun(@Param('id', new ParseUUIDPipe()) runId: string) {
    return this.hagenService.cancelRun(runId);
  }

  @Post('runs/:id/resume')
  @HttpCode(HttpStatus.OK)
  resumeRun(@Param('id', new ParseUUIDPipe()) runId: string) {
    return this.hagenService.resumeCredentialPausedRun(runId);
  }

  @Post('runs/:id/undo')
  @HttpCode(HttpStatus.OK)
  undoRunAction(@Param('id', new ParseUUIDPipe()) runId: string) {
    return this.hagenService.undoRunAction(runId);
  }

  @Get('proposals/:id')
  getProposal(@Param('id', new ParseUUIDPipe()) proposalId: string) {
    return this.hagenService.getProposal(proposalId);
  }

  @Post('proposals/:id/approve')
  @HttpCode(HttpStatus.OK)
  approveProposal(
    @Param('id', new ParseUUIDPipe()) proposalId: string,
    @Body() body: unknown,
  ) {
    return this.hagenService.approveProposal(
      proposalId,
      parseOrThrow(approveHagenProposalSchema, body),
    );
  }

  @Post('memory')
  createMemory(@Body() body: unknown) {
    return this.memoryService.recordMemory(
      parseOrThrow(createHagenMemorySchema, body),
    );
  }

  @Get('memory')
  listMemories(@Query('scope') scope?: string) {
    return this.memoryService.listActiveMemories(scope);
  }

  @Patch('memory/:id')
  updateMemory(
    @Param('id', new ParseUUIDPipe()) memoryId: string,
    @Body() body: unknown,
  ) {
    return this.memoryService.updateMemory(
      memoryId,
      parseOrThrow(updateHagenMemorySchema, body),
    );
  }
}
