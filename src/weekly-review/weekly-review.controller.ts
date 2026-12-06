import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { localDateSchema } from '../planning/planning.schemas';
import { WeeklyReviewService } from './weekly-review.service';

const weeklyReviewQuerySchema = z.object({
  asOf: localDateSchema.optional(),
  privacy: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

@Controller('weekly-review')
export class WeeklyReviewController {
  constructor(private readonly weeklyReviewService: WeeklyReviewService) {}

  @Get()
  getWeeklyBriefing(@Query() query: unknown) {
    const parsed = weeklyReviewQuerySchema.safeParse(query);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues.map((i) => i.message).join('; '),
      );
    }
    return this.weeklyReviewService.getWeeklyBriefing({
      asOfDate: parsed.data.asOf,
      privacy: parsed.data.privacy,
    });
  }
}
