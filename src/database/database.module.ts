import { Global, Module } from '@nestjs/common';
import { ClockService } from '../common/clock.service';
import { AppConfigService } from '../config/app-config.service';
import { DatabaseService } from './database.service';

@Global()
@Module({
  providers: [AppConfigService, DatabaseService, ClockService],
  exports: [AppConfigService, DatabaseService, ClockService],
})
export class DatabaseModule {}
