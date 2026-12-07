import { Module } from '@nestjs/common';
import { PlanningModule } from '../planning/planning.module';
import { GEMINI_ADAPTER, SdkGeminiAdapter } from './gemini.adapter';
import { HagenContextService } from './hagen-context.service';
import { HagenMemoryService } from './hagen-memory.service';
import { HagenController } from './hagen.controller';
import { HagenService } from './hagen.service';

@Module({
  imports: [PlanningModule],
  controllers: [HagenController],
  providers: [
    HagenMemoryService,
    HagenContextService,
    HagenService,
    {
      provide: GEMINI_ADAPTER,
      useClass: SdkGeminiAdapter,
    },
  ],
  exports: [HagenService, HagenMemoryService, HagenContextService],
})
export class HagenModule {}
