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
  createPersonSchema,
  createSocialPlanSchema,
  logSocialInteractionSchema,
  peopleByWeekQuerySchema,
  updatePersonSchema,
  updateSocialPlanSchema,
} from './social.schemas';
import { SocialService } from './social.service';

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

@Controller('social')
export class SocialController {
  constructor(private readonly socialService: SocialService) {}

  @Post('people')
  createPerson(@Body() body: unknown) {
    return this.socialService.createPerson(
      parseOrThrow(createPersonSchema, body),
    );
  }

  @Patch('people/:id')
  updatePerson(
    @Param('id', new ParseUUIDPipe()) personId: string,
    @Body() body: unknown,
  ) {
    return this.socialService.updatePerson(
      personId,
      parseOrThrow(updatePersonSchema, body),
    );
  }

  @Get('people')
  listPeople(@Query('includeArchived') includeArchived?: string) {
    return this.socialService.listPeople(includeArchived === 'true');
  }

  @Get('people/:id')
  getPersonDetail(@Param('id', new ParseUUIDPipe()) personId: string) {
    return this.socialService.getPersonDetail(personId);
  }

  @Post('plans')
  createPlan(@Body() body: unknown) {
    return this.socialService.createPlan(
      parseOrThrow(createSocialPlanSchema, body),
    );
  }

  @Patch('plans/:id')
  updatePlan(
    @Param('id', new ParseUUIDPipe()) planId: string,
    @Body() body: unknown,
  ) {
    return this.socialService.updatePlan(
      planId,
      parseOrThrow(updateSocialPlanSchema, body),
    );
  }

  @Post('interactions')
  @HttpCode(HttpStatus.OK)
  logInteraction(@Body() body: unknown) {
    return this.socialService.logInteraction(
      parseOrThrow(logSocialInteractionSchema, body),
    );
  }

  @Get('people-by-week')
  getPeopleByWeek(@Query() query: unknown) {
    return this.socialService.getPeopleByWeek(
      parseOrThrow(peopleByWeekQuerySchema, query),
    );
  }

  @Get('home')
  getHomeSummary(@Query('privacy') privacy?: string) {
    return this.socialService.getHomeSummary(privacy === 'true');
  }
}
