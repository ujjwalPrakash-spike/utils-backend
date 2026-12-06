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
import { localDateSchema } from '../planning/planning.schemas';
import {
  correctDsaAttemptSchema,
  createSheetSchema,
  importDsaAttemptsSchema,
  logDsaSessionSchema,
} from './placement.schemas';
import { PlacementService } from './placement.service';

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

@Controller('placement')
export class PlacementController {
  constructor(private readonly placementService: PlacementService) {}

  @Post('sheets')
  createSheet(@Body() body: unknown) {
    return this.placementService.createSheet(
      parseOrThrow(createSheetSchema, body),
    );
  }

  @Get('sheets')
  listSheets() {
    return this.placementService.listSheets();
  }

  @Get('sheets/:id')
  getSheet(@Param('id', new ParseUUIDPipe()) sheetId: string) {
    return this.placementService.getSheet(sheetId);
  }

  @Post('sessions')
  @HttpCode(HttpStatus.OK)
  logSession(@Body() body: unknown) {
    return this.placementService.logSession(
      parseOrThrow(logDsaSessionSchema, body),
    );
  }

  @Patch('attempts/:id')
  correctAttempt(
    @Param('id', new ParseUUIDPipe()) attemptId: string,
    @Body() body: unknown,
  ) {
    return this.placementService.correctAttempt(
      attemptId,
      parseOrThrow(correctDsaAttemptSchema, body),
    );
  }

  @Post('imports')
  @HttpCode(HttpStatus.OK)
  importAttempts(@Body() body: unknown) {
    return this.placementService.importAttempts(
      parseOrThrow(importDsaAttemptsSchema, body),
    );
  }

  @Get('summary')
  getSummary(
    @Query('sheetId', new ParseUUIDPipe()) sheetId: string,
    @Query('asOf') asOf?: string,
  ) {
    const validatedAsOf = asOf
      ? parseOrThrow(localDateSchema, asOf)
      : undefined;
    return this.placementService.getSummary(sheetId, validatedAsOf);
  }
}
