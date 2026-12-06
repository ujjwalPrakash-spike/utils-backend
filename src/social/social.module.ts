import { Module } from '@nestjs/common';
import { PlanningModule } from '../planning/planning.module';
import { SocialController } from './social.controller';
import { SocialService } from './social.service';

@Module({
  imports: [PlanningModule],
  controllers: [SocialController],
  providers: [SocialService],
  exports: [SocialService],
})
export class SocialModule {}
