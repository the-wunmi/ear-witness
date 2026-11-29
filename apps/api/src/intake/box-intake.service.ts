import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { checkClaim } from '@ear-witness/contracts';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { CasesRepository } from '../cases/cases.repository';
import { CasesService } from '../cases/cases.service';
import { AppError, errorMessage } from '../common/errors';
import { hasMediaExtension, sanitizeFilename } from '../common/files';
import { randomBase62 } from '../common/ids';
import { BoxService, BoxTransientError, type BoxEntry } from '../connectors/box.service';
import { CaseEvents } from '../core/case-events';
import { SpriteTasksService } from '../core/sprite-tasks.service';
import { GatewayClient } from '../gateway/gateway.client';
import { parseBoxClaim } from './box-claim';
import { BoxIntakeRepository } from './box-intake.repository';

/** The Box connector serves at most 64 MiB per response; larger files would need Range reads. */
export const BOX_DOWNLOAD_LIMIT = 64 * 1024 * 1024;
/** Cases opened per scan at most; the rest wait for the next scan. */
export const MAX_CASES_PER_SCAN = 10;
/** Hook-triggered scans start at most this often. */
export const HOOK_DEBOUNCE_MS = 10_000;

export interface ScanResult {
  listed: number;
  created: number;
  skipped: number;
  failed: number;
  /** Files left for a later scan (download not ready, or the per-scan cap reached). */
  deferred: number;
}

/**
 * Watches the Box inbox folder: each new audio or video file (or new version of one) becomes a
 * case, with a claim read from the file's description. Ear Witness comments on the file when the
 * case opens and again when the report is finished.
 */
@Injectable()
export class BoxIntakeService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BoxIntakeService.name);
  private running: Promise<ScanResult> | null = null;
  private rerun = false;
  private timer: NodeJS.Timeout | null = null;
  private hookTimer: NodeJS.Timeout | null = null;
  private lastHookScan = 0;
  private commentFailureLogged = false;
  private commentsRefused = false;
  private unsubscribe: (() => void) | null = null;
  private readonly reporting = new Set<Promise<void>>();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly gateway: GatewayClient,
    private readonly box: BoxService,
    private readonly cases: CasesService,
    private readonly casesRepo: CasesRepository,
    private readonly repo: BoxIntakeRepository,
    private readonly sprite: SpriteTasksService,
    private readonly events: CaseEvents,
  ) {}

  get enabled(): boolean {
    return this.config.box.inboxFolderId !== undefined && this.gateway.canServe('box');
  }

  private get inbox(): string {
    return this.config.box.inboxFolderId!;
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) return;
    this.unsubscribe = this.events.onFinished((slug) => this.track(this.reportFinished(slug)));
    void this.registerWebhook();
    void this.scan().catch(() => undefined);
    if (this.config.box.pollSec > 0) {
      this.timer = setInterval(
        () => void this.scan().catch(() => undefined),
        this.config.box.pollSec * 1000,
      );
      this.timer.unref();
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.hookTimer) clearTimeout(this.hookTimer);
    this.unsubscribe?.();
    await this.running?.catch(() => undefined);
    await Promise.allSettled([...this.reporting]);
  }

  /** Waits for any scan and any comment being posted; for tests and shutdown. */
  async idle(): Promise<void> {
    while (this.running || this.reporting.size || this.hookTimer) {
      if (this.running) await this.running.catch(() => undefined);
      await Promise.allSettled([...this.reporting]);
      if (this.hookTimer && !this.running && !this.reporting.size) break;
    }
  }

  /**
   * Scans the inbox. Only one scan runs at a time: a call during a scan joins it, and asks for
   * one more scan afterwards so a file that arrived mid-scan is not left waiting.
   */
  scan(): Promise<ScanResult> {
    if (!this.enabled)
      return Promise.reject(new AppError('not_found', 'Box intake is off on this station', 404));
    if (this.running) {
      this.rerun = true;
      return this.running;
    }
    const run = this.runScan().finally(() => {
      this.running = null;
      if (this.rerun) {
        this.rerun = false;
        void this.scan().catch(() => undefined);
      }
    });
    this.running = run;
    return run;
  }

  /** A nudge from the webhook or anyone else: scan now, or once the debounce window ends. */
  hook(): void {
    if (!this.enabled) throw new AppError('not_found', 'Box intake is off on this station', 404);
    if (this.hookTimer) return;
    const wait = this.lastHookScan + HOOK_DEBOUNCE_MS - Date.now();
    const go = () => {
      this.hookTimer = null;
      this.lastHookScan = Date.now();
      void this.scan().catch(() => undefined);
    };
    if (wait <= 0) go();
    else {
      this.hookTimer = setTimeout(go, wait);
      this.hookTimer.unref();
    }
  }

  private async runScan(): Promise<ScanResult> {
    const result: ScanResult = { listed: 0, created: 0, skipped: 0, failed: 0, deferred: 0 };
    const release = await this.sprite.hold('box-intake');
    try {
      const entries = await this.box.listFolder(this.inbox);
      for (const e of entries) {
        if (e.type !== 'file') continue;
        result.listed++;
        const version = e.file_version?.id ?? e.sha1 ?? null;
        if (!version || this.repo.seen(e.id, version)) continue;
        if (result.created >= MAX_CASES_PER_SCAN) {
          result.deferred++;
          continue;
        }
        const outcome = await this.take(e, version);
        result[outcome]++;
      }
      if (result.created || result.failed || result.deferred) {
        this.logger.log(
          `Box inbox: ${result.created} case(s) opened, ${result.skipped} skipped, ${result.failed} failed, ${result.deferred} left for later`,
        );
      }
      return result;
    } catch (err) {
      this.logger.warn(`Box inbox scan failed: ${errorMessage(err)}`);
      throw err;
    } finally {
      await release();
    }
  }

  private async take(
    e: BoxEntry,
    version: string,
  ): Promise<'created' | 'skipped' | 'failed' | 'deferred'> {
    const base = { fileId: e.id, versionId: version, name: e.name, sizeBytes: e.size ?? null };
    const limit = Math.min(BOX_DOWNLOAD_LIMIT, this.config.maxUploadBytes);
    if (!hasMediaExtension(e.name)) {
      this.repo.claim({ ...base, status: 'skipped', reason: 'Not an audio or video file' });
      return 'skipped';
    }
    if (e.size !== null && e.size !== undefined && e.size > limit) {
      this.repo.claim({
        ...base,
        status: 'skipped',
        reason: `Larger than ${Math.floor(limit / (1024 * 1024))} MiB, the most Ear Witness takes from Box`,
      });
      return 'skipped';
    }
    const id = this.repo.claim({ ...base, status: 'queued' });
    if (id === null) return 'skipped';

    await mkdir(this.config.tmpDir, { recursive: true });
    const tmp = path.join(this.config.tmpDir, `box-${randomBase62(12)}`);
    let file: { sizeBytes: number; sha256: string };
    try {
      file = await this.box.download(e.id, tmp, limit);
    } catch (err) {
      if (err instanceof BoxTransientError) {
        this.repo.forget(id);
        this.logger.warn(`Box file ${e.id} not downloaded yet: ${err.message}`);
        return 'deferred';
      }
      this.repo.update(id, { status: 'failed', reason: reasonOf(err) });
      this.logger.warn(`Box file ${e.id} could not be downloaded: ${errorMessage(err)}`);
      return 'failed';
    }

    const claim = parseBoxClaim(e.description);
    const fields: Record<string, string> = {
      title: e.name.trim().slice(0, 200),
      claimUnedited: String(claim.unedited),
    };
    if (!fields.title) delete fields.title;
    if (claim.place) fields.claimPlace = claim.place;
    if (claim.time) {
      fields.timeHintFrom = claim.time.from;
      fields.timeHintTo = claim.time.to;
    }
    let slug: string;
    try {
      const created = await this.cases.createFromFile(
        { tmp, filename: sanitizeFilename(e.name, 'box-file'), ...file, via: 'box' },
        fields,
      );
      slug = created.slug;
    } catch (err) {
      this.repo.update(id, { status: 'failed', reason: reasonOf(err) });
      this.logger.warn(`Box file ${e.id} did not become a case: ${errorMessage(err)}`);
      return 'failed';
    }
    this.repo.update(id, { status: 'created', caseId: slug });
    await this.reply(
      { id: e.id, name: e.name },
      `Ear Witness received this recording and is checking its mains hum. The report will be at ${this.link(slug)}`,
    );
    return 'created';
  }

  private async reportFinished(slug: string): Promise<void> {
    const row = this.repo.takeUnreported(slug);
    if (!row) return;
    const detail = this.casesRepo.detail(slug);
    if (!detail) return;
    const release = await this.sprite.hold(`box-report-${slug}`);
    try {
      let message: string;
      if (detail.status === 'failed') {
        message = `Ear Witness could not finish this report. ${detail.error?.message ?? ''} ${this.link(slug)}`;
      } else {
        const parts = checkClaim(
          detail.claim,
          detail.gridHz,
          detail.enfDetected,
          detail.brief,
          detail.gridRequested !== 'auto',
        );
        const contradicts = parts.some((p) => p.verdict === 'contradicts');
        const headline = detail.headline ?? 'The report is ready.';
        message = `${contradicts ? 'Contradicts the claim: ' : ''}${headline} ${this.link(slug)}`;
      }
      await this.reply({ id: row.fileId, name: row.name }, message.replace(/\s+/g, ' ').trim());
    } finally {
      await release();
    }
  }

  private async registerWebhook(): Promise<void> {
    const base = this.config.publicBaseUrl;
    if (!base.startsWith('https://')) return;
    const address = `${base}/api/box/hook`;
    try {
      const outcome = await this.box.ensureWebhook(this.inbox, address);
      this.logger.log(
        outcome === 'created'
          ? `Registered a Box webhook for the inbox folder to ${address}`
          : `Box webhook for the inbox folder is in place`,
      );
    } catch (err) {
      this.logger.warn(
        `Box webhook not registered (${errorMessage(err)}); relying on polling${this.config.box.pollSec > 0 ? ` every ${this.config.box.pollSec} s` : ' and POST /api/box/hook'}`,
      );
    }
  }

  /**
   * Answers on the file in Box: a comment where the connection allows it, otherwise a short text
   * file beside the recording, rewritten as a new version when the report is done.
   */
  private async reply(file: { id: string; name: string }, message: string): Promise<void> {
    if (!this.commentsRefused) {
      try {
        await this.box.comment(file.id, message);
        return;
      } catch (err) {
        this.commentsRefused = true;
        this.logger.warn(
          `Could not comment on Box file ${file.id} (${errorMessage(err)}); answering with a note file instead`,
        );
      }
    }
    try {
      await this.box.writeNote(this.inbox, noteName(file.name, file.id), `${message}\n`);
    } catch (err) {
      // Logged loudly once: if the gateway does not forward comments, every file would repeat it.
      const msg = `Could not answer on Box file ${file.id}: ${errorMessage(err)}`;
      if (this.commentFailureLogged) this.logger.debug(msg);
      else this.logger.warn(msg);
      this.commentFailureLogged = true;
    }
  }

  private link(slug: string): string {
    return `${this.config.publicBaseUrl}/cases/${slug}`;
  }

  private track(p: Promise<void>): void {
    const tracked = p
      .catch((err: unknown) => this.logger.warn(`Box report failed: ${errorMessage(err)}`))
      .finally(() => this.reporting.delete(tracked));
    this.reporting.add(tracked);
  }
}

function reasonOf(err: unknown): string {
  return (err instanceof AppError && err.statusCode < 500 ? err.message : errorMessage(err)).slice(
    0,
    500,
  );
}

/**
 * "interview.flac" with Box id 42 → "interview.flac (42) - Ear Witness.txt". The id makes the
 * name belong to one recording, so updating it on a name clash can only touch this note.
 * Cut by code points to stay within Box's 255-character limit.
 */
export function noteName(fileName: string, fileId: string): string {
  const suffix = ` (${fileId}) - Ear Witness.txt`;
  return `${Array.from(fileName)
    .slice(0, 255 - suffix.length)
    .join('')}${suffix}`;
}
