import { type DynamicModule, Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { CasesController } from './cases/cases.controller';
import { CasesRepository } from './cases/cases.repository';
import { CasesService } from './cases/cases.service';
import { AdminGuard } from './common/admin.guard';
import { AllExceptionsFilter } from './common/http-exception.filter';
import { throttlerOptions } from './common/throttle';
import { APP_CONFIG, type AppConfig } from './config/config';
import { loggerOptions } from './config/logger';
import { ApifyService } from './connectors/apify.service';
import { BoxService } from './connectors/box.service';
import { LlmService } from './connectors/llm.service';
import { PineconeService } from './connectors/pinecone.service';
import { PushoverService } from './connectors/pushover.service';
import { CaseEvents } from './core/case-events';
import { SpriteTasksService } from './core/sprite-tasks.service';
import { DATABASE, type DatabaseHandle } from './db/database';
import { EngineService } from './engine/engine.service';
import { GridRefsService } from './engine/gridrefs.service';
import { GatewayClient } from './gateway/gateway.client';
import { HealthController } from './health/health.controller';
import { BoxController } from './intake/box.controller';
import { BoxIntakeRepository } from './intake/box-intake.repository';
import { BoxIntakeService } from './intake/box-intake.service';
import { JobsService } from './jobs/jobs.service';
import { FfmpegService } from './media/ffmpeg.service';
import { PipelineService } from './pipeline/pipeline.service';
import { ReferencesController } from './references/references.controller';
import { ReferencesService } from './references/references.service';
import { RelateService } from './relate/relate.service';
import { VerdictService } from './verdict/verdict.service';

@Global()
@Module({})
class CoreModule {
  static forRoot(config: AppConfig, database: DatabaseHandle): DynamicModule {
    const providers = [
      { provide: APP_CONFIG, useValue: config },
      { provide: DATABASE, useValue: database },
      CaseEvents,
      SpriteTasksService,
      GatewayClient,
      JobsService,
    ];
    return { module: CoreModule, providers, exports: providers };
  }
}

@Module({
  providers: [ApifyService, LlmService, BoxService, PushoverService, PineconeService],
  exports: [ApifyService, LlmService, BoxService, PushoverService, PineconeService],
})
class ConnectorsModule {}

@Module({
  providers: [FfmpegService, EngineService, GridRefsService],
  exports: [FfmpegService, EngineService, GridRefsService],
})
class ToolsModule {}

@Module({
  imports: [ToolsModule],
  controllers: [ReferencesController],
  providers: [ReferencesService, AdminGuard],
  exports: [ReferencesService],
})
class ReferencesModule {}

@Module({
  imports: [ToolsModule, ConnectorsModule],
  controllers: [CasesController, BoxController],
  providers: [
    CasesRepository,
    CasesService,
    PipelineService,
    RelateService,
    VerdictService,
    AdminGuard,
    BoxIntakeRepository,
    BoxIntakeService,
  ],
  exports: [BoxIntakeService],
})
class CasesModule {}

@Module({
  imports: [ToolsModule, ConnectorsModule, ReferencesModule, CasesModule],
  controllers: [HealthController],
})
class HealthModule {}

export class AppModule {
  static forRoot(config: AppConfig, database: DatabaseHandle): DynamicModule {
    return {
      module: AppModule,
      imports: [
        CoreModule.forRoot(config, database),
        LoggerModule.forRoot({ useExisting: true, pinoHttp: loggerOptions(config) }),
        ThrottlerModule.forRoot(throttlerOptions(config)),
        ConnectorsModule,
        ToolsModule,
        ReferencesModule,
        CasesModule,
        HealthModule,
      ],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
      ],
    };
  }
}
