import { Module } from '@nestjs/common';
import { PlanningModule } from '../planning/planning.module';
import { CeController } from './ce.controller';
import { CeRepository } from './ce.repository';
import { CeService } from './ce.service';

@Module({
  imports: [PlanningModule],
  controllers: [CeController],
  providers: [CeRepository, CeService],
  exports: [CeService, CeRepository],
})
export class CeModule {}
