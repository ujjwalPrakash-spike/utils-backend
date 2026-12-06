import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { CeModule } from './ce/ce.module';
import { HagenModule } from './hagen/hagen.module';
import { PlacementModule } from './placement/placement.module';
import { SocialModule } from './social/social.module';
import { WeeklyReviewModule } from './weekly-review/weekly-review.module';
import { AuthGuard } from './auth/guards/auth.guard';
import { CsrfMiddleware } from './auth/middleware/csrf.middleware';
import { AppConfigService } from './config/app-config.service';
import { validateEnv } from './config/env.schema';
import { DatabaseModule } from './database/database.module';
import { PlanningModule } from './planning/planning.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
    ThrottlerModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => [
        {
          ttl: config.loginThrottleTtlMs,
          limit: config.loginThrottleLimit,
        },
      ],
    }),
    DatabaseModule,
    AuthModule,
    PlanningModule,
    CeModule,
    PlacementModule,
    SocialModule,
    WeeklyReviewModule,
    HagenModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CsrfMiddleware).forRoutes('*');
  }
}
