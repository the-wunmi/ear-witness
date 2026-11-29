import { Controller, Get, Inject } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { HealthResponse, PublicConfig } from '@ear-witness/contracts';
import { sql } from 'drizzle-orm';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { APP_VERSION } from '../config/version';
import { ApifyService } from '../connectors/apify.service';
import { BoxService } from '../connectors/box.service';
import { LlmService } from '../connectors/llm.service';
import { PineconeService } from '../connectors/pinecone.service';
import { PushoverService } from '../connectors/pushover.service';
import { SpriteTasksService } from '../core/sprite-tasks.service';
import { DATABASE, type DatabaseHandle } from '../db/database';
import { EngineService } from '../engine/engine.service';
import { JobsService } from '../jobs/jobs.service';
import { BoxIntakeService } from '../intake/box-intake.service';
import { FfmpegService } from '../media/ffmpeg.service';
import { ReferencesService } from '../references/references.service';

const TOOL_CHECK_TTL_MS = 60_000;
const startedAt = Date.now();

@Controller('api')
export class HealthController {
  private toolCheck: { at: number; engine: boolean; ffmpeg: boolean } | null = null;
  private toolCheckInFlight: Promise<{ engine: boolean; ffmpeg: boolean }> | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    private readonly engine: EngineService,
    private readonly ffmpeg: FfmpegService,
    private readonly jobs: JobsService,
    private readonly refs: ReferencesService,
    private readonly sprite: SpriteTasksService,
    private readonly apify: ApifyService,
    private readonly llm: LlmService,
    private readonly box: BoxService,
    private readonly pushover: PushoverService,
    private readonly boxIntake: BoxIntakeService,
    private readonly pinecone: PineconeService,
  ) {}

  @Get('health')
  @SkipThrottle()
  async health(): Promise<HealthResponse> {
    let db = false;
    try {
      this.database.db.get(sql`select 1`);
      db = true;
    } catch {
      db = false;
    }
    const [tools] = await Promise.all([this.tools(), this.refs.ready()]);
    return {
      status: db && tools.engine && tools.ffmpeg ? 'ok' : 'degraded',
      version: APP_VERSION,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      sprite: this.sprite.available,
      checks: {
        db,
        engine: tools.engine,
        ffmpeg: tools.ffmpeg,
        referenceSources: db ? this.refs.sourcesWithData() : 0,
      },
      queue: db ? this.jobs.counts() : { queued: 0, running: 0 },
    };
  }

  @Get('config')
  publicConfig(): PublicConfig {
    return {
      version: APP_VERSION,
      connectors: {
        apify: this.apify.enabled,
        llm: this.llm.provider,
        box: this.box.enabled,
        pushover: this.pushover.enabled,
        boxIntake: this.boxIntake.enabled,
        pinecone: this.pinecone.enabled,
      },
      limits: {
        maxUploadBytes: this.config.maxUploadBytes,
        maxDurationSec: this.config.maxDurationSec,
      },
      exampleCase: this.config.exampleCase,
    };
  }

  private async tools(): Promise<{ engine: boolean; ffmpeg: boolean }> {
    if (this.toolCheck && Date.now() - this.toolCheck.at < TOOL_CHECK_TTL_MS) return this.toolCheck;
    // Concurrent health probes share one check instead of each spawning the engine and ffmpeg.
    this.toolCheckInFlight ??= Promise.all([this.engine.version(), this.ffmpeg.available()])
      .then(([version, ffmpeg]) => {
        this.toolCheck = { at: Date.now(), engine: version !== null, ffmpeg };
        return this.toolCheck;
      })
      .finally(() => {
        this.toolCheckInFlight = null;
      });
    return this.toolCheckInFlight;
  }
}
