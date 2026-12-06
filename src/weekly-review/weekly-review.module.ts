import { Module } from '@nestjs/common';
import { CeModule } from '../ce/ce.module';
import { PlacementModule } from '../placement/placement.module';
import { PlanningModule } from '../planning/planning.module';
import { WeeklyReviewController } from './weekly-review.controller';
import { WeeklyReviewService } from './weekly-review.service';

@Module({
  imports: [PlanningModule, CeModule, PlacementModule],
  controllers: [WeeklyReviewController],
  providers: [WeeklyReviewService],
  exports: [WeeklyReviewService],
})
export class WeeklyReviewModule {}
