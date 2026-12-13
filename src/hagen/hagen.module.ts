import { Module } from '@nestjs/common';
import { CeModule } from '../ce/ce.module';
import { PlacementModule } from '../placement/placement.module';
import { PlanningModule } from '../planning/planning.module';
import { SocialModule } from '../social/social.module';
import { WeeklyReviewModule } from '../weekly-review/weekly-review.module';
import { GEMINI_ADAPTER, SdkGeminiAdapter } from './gemini.adapter';
import { HagenTools } from './hagen-tools';
import { HagenReadDatabase } from './hagen-read-database';
import { HagenMemoryService } from './hagen-memory.service';
import { HagenController } from './hagen.controller';
import { HagenService } from './hagen.service';

@Module({
  imports: [
    PlanningModule,
    WeeklyReviewModule,
    CeModule,
    PlacementModule,
    SocialModule,
  ],
  controllers: [HagenController],
  providers: [
    HagenMemoryService,
    HagenTools,
    HagenReadDatabase,
    HagenService,
    {
      provide: GEMINI_ADAPTER,
      useClass: SdkGeminiAdapter,
    },
  ],
  exports: [HagenService, HagenMemoryService],
})
export class HagenModule {}
