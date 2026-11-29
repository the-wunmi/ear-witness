import { randomBytes } from 'node:crypto';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  clipAlignSec,
  type AnalyzeResult,
  type EngineArtifact,
  PIPELINE_STEPS,
  type StepName,
  TERMINAL_CASE_STATUSES,
  utcAtOffset,
} from '@ear-witness/contracts';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { CasesRepository } from '../cases/cases.repository';
import { AppError, errorMessage } from '../common/errors';
import { fileInfo } from '../common/files';
import { ApifyService } from '../connectors/apify.service';
import { BoxService } from '../connectors/box.service';
import { PushoverService } from '../connectors/pushover.service';
import { CaseEvents } from '../core/case-events';
import { SpriteTasksService } from '../core/sprite-tasks.service';
import type { CaseRow } from '../db/schema';
import { EngineService } from '../engine/engine.service';
import { JobsService, type JobContext } from '../jobs/jobs.service';
import { download } from '../media/downloader';
import { FfmpegService } from '../media/ffmpeg.service';
import { RelateService } from '../relate/relate.service';
import { VerdictService } from '../verdict/verdict.service';

export const CasePayload = z.object({ slug: z.string() });

interface StepOutcome {
  status: 'succeeded' | 'skipped';
  detail: string;
}

type StepFn = (c: CaseRow, signal: AbortSignal) => Promise<StepOutcome>;

const NON_FATAL: ReadonlySet<StepName> = new Set([
  'match',
  'relate',
  'verdict',
  'archive',
  'notify',
]);

const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

/** True for failures worth retrying (infrastructure trouble), false for bad input. */
export function isRetryable(err: unknown): boolean {
  if (err instanceof AppError) return err.statusCode >= 500 && err.statusCode !== 504;
  return true;
}

/**
 * The text a failure may show on the public case page. Only client-side AppErrors (status below
 * 500) carry a message written for users; anything else may hold paths, hosts or stderr.
 */
/** Each step in the words the report uses for it, for messages a reader may see. */
const STEP_WORDS: Record<StepName, string> = {
  fetch: 'receiving the file',
  extract: 'decoding the audio',
  analyze: 'tracing the hum',
  match: 'timing against grid records',
  relate: 'comparing with earlier recordings',
  verdict: 'writing the summary',
  render: 'writing the report files',
  archive: 'archiving the report',
  notify: 'sending the notification',
};

export function publicError(err: unknown, step: StepName): { message: string; ref: string | null } {
  if (err instanceof AppError && err.statusCode < 500) return { message: err.message, ref: null };
  const ref = randomBytes(4).toString('hex');
  return {
    message: `Ear Witness hit an internal error while ${STEP_WORDS[step]}. Reference ${ref}.`,
    ref,
  };
}

/**
 * Runs a case through fetch → extract → analyze → match → relate → verdict → render → archive →
 * notify.
 */
@Injectable()
export class PipelineService implements OnModuleInit {
  private readonly logger = new Logger(PipelineService.name);
  private readonly steps: Record<StepName, StepFn>;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly repo: CasesRepository,
    private readonly jobs: JobsService,
    private readonly sprite: SpriteTasksService,
    private readonly ffmpeg: FfmpegService,
    private readonly engine: EngineService,
    private readonly verdicts: VerdictService,
    private readonly apify: ApifyService,
    private readonly box: BoxService,
    private readonly pushover: PushoverService,
    private readonly relations: RelateService,
    private readonly events: CaseEvents,
  ) {
    this.steps = {
      fetch: (c, signal) => this.fetch(c, signal),
      extract: (c, signal) => this.extract(c, signal),
      analyze: (c, signal) => this.analyze(c, signal),
      match: (c, signal) => this.match(c, signal),
      relate: (c) => this.relations.run(c, this.requireAnalysis(c.id)),
      verdict: (c) => this.verdict(c),
      render: (c) => this.render(c),
      archive: (c) => this.archive(c),
      notify: (c) => this.notify(c),
    };
  }

  onModuleInit(): void {
    this.jobs.register('case.process', {
      run: (payload, ctx) => this.process(CasePayload.parse(payload).slug, ctx),
      onGiveUp: async (payload, error) => this.giveUp(CasePayload.parse(payload).slug, error),
    });
  }

  enqueue(slug: string): void {
    this.jobs.enqueue('case.process', { slug });
  }

  /** Stops the case's job if it is running here (its subprocesses are killed). */
  cancel(slug: string): void {
    this.jobs.cancelRunning(
      'case.process',
      (payload) => CasePayload.safeParse(payload).data?.slug === slug,
    );
  }

  async process(slug: string, ctx: JobContext): Promise<void> {
    const initial = this.repo.find(slug);
    if (!initial || TERMINAL_CASE_STATUSES.includes(initial.status)) return;
    const release = await this.sprite.hold(`case-${slug}`);
    try {
      this.repo.setStatus(slug, 'running');
      const statuses = this.repo.stepStatuses(slug);
      for (const [i, step] of PIPELINE_STEPS.entries()) {
        if (statuses.get(step) === 'succeeded' || statuses.get(step) === 'skipped') continue;
        if (ctx.signal.aborted) throw new Error('Job aborted');
        const row = this.repo.find(slug);
        if (!row) return;
        this.repo.startStep(slug, step);
        try {
          const outcome = await this.steps[step](row, ctx.signal);
          this.repo.finishStep(slug, step, outcome.status, outcome.detail);
        } catch (err) {
          if (ctx.signal.aborted) throw err;
          const { message, ref } = publicError(err, step);
          if (ref) this.logger.error({ err, slug, step, ref }, `Step ${step} failed (ref ${ref})`);
          if (NON_FATAL.has(step)) {
            this.repo.finishStep(slug, step, 'failed', 'Continued without this step', message);
            continue;
          }
          if (isRetryable(err) && ctx.attempt < ctx.maxAttempts) {
            this.repo.finishStep(
              slug,
              step,
              'failed',
              `Attempt ${ctx.attempt} failed; retrying`,
              message,
            );
            throw err;
          }
          this.repo.finishStep(slug, step, 'failed', null, message);
          this.failCase(
            slug,
            step,
            err instanceof AppError ? err.code : 'internal',
            message,
            PIPELINE_STEPS.slice(i + 1),
          );
          return;
        }
      }
      this.repo.setStatus(slug, 'completed');
      this.events.emitFinished(slug);
    } finally {
      await release();
      // A case deleted while it ran may have had files written after its directory was removed.
      if (!this.repo.find(slug)) {
        await rm(this.repo.caseDir(slug), { recursive: true, force: true });
      }
    }
  }

  private giveUp(slug: string, error: string): void {
    const row = this.repo.find(slug);
    if (!row || TERMINAL_CASE_STATUSES.includes(row.status)) return;
    const statuses = this.repo.stepStatuses(slug);
    const idx = PIPELINE_STEPS.findIndex(
      (s) => statuses.get(s) !== 'succeeded' && statuses.get(s) !== 'skipped',
    );
    const step = PIPELINE_STEPS[Math.max(0, idx)]!;
    const { message, ref } = publicError(new Error(error), step);
    this.logger.error(
      { err: error, slug, step, ref },
      `Case ${slug} gave up at ${step} (ref ${ref})`,
    );
    this.failCase(slug, step, 'retries_exhausted', message, PIPELINE_STEPS.slice(idx + 1));
  }

  private failCase(
    slug: string,
    step: StepName,
    code: string,
    message: string,
    later: readonly StepName[],
  ): void {
    for (const s of later)
      this.repo.finishStep(slug, s, 'skipped', 'Not run because an earlier step failed');
    this.repo.update(slug, {
      status: 'failed',
      errorStep: step,
      errorCode: code,
      errorMessage: message.slice(0, 1000),
    });
    this.events.emitFinished(slug);
  }

  private async fetch(c: CaseRow, signal: AbortSignal): Promise<StepOutcome> {
    if (c.sourceType === 'upload') {
      const m = this.repo.findMedia(c.id);
      if (!m) throw new AppError('upload_missing', 'The uploaded file is missing', 500);
      await stat(this.repo.artifactPath(m.storedPath));
      return {
        status: 'succeeded',
        detail:
          m.fetchedVia === 'box'
            ? `Received ${mb(m.sizeBytes)} from Box`
            : `Received an upload of ${mb(m.sizeBytes)}`,
      };
    }
    if (!c.sourceUrl) throw new AppError('bad_case', 'Case has no source URL', 500);
    const inputDir = path.join(this.repo.caseDir(c.id), 'input');
    await rm(inputDir, { recursive: true, force: true });
    await mkdir(inputDir, { recursive: true });
    const part = path.join(inputDir, 'download.part');
    const opts = {
      dest: part,
      maxBytes: this.config.maxUploadBytes,
      timeoutMs: this.config.fetchTimeoutMs,
      signal,
    };

    let via: 'direct' | 'apify' = 'direct';
    let result = await download(c.sourceUrl, { ...opts, requireMedia: true });
    if (result.kind === 'not_media') {
      if (!this.apify.enabled) {
        throw new AppError(
          'unsupported_url',
          `This link opens a web page (${result.contentType ?? 'unknown type'}), not an audio or video file. Download the recording and upload it, or paste a direct link to the file.`,
          422,
        );
      }
      const mediaUrl = await this.apify.resolveMediaUrl(c.sourceUrl);
      via = 'apify';
      result = await download(mediaUrl, { ...opts, requireMedia: false });
      if (result.kind !== 'downloaded')
        throw new AppError('apify_no_media', 'No audio or video was found at that page', 422);
    }
    const finalPath = path.join(
      inputDir,
      result.filename === 'download.part' ? 'download' : result.filename,
    );
    await rename(part, finalPath);
    this.repo.upsertMedia(c.id, {
      originalFilename: result.filename,
      format: null,
      durationSec: null,
      originalSampleRate: null,
      analysisSampleRate: null,
      sizeBytes: result.sizeBytes,
      sha256: result.sha256,
      fetchedVia: via,
      storedPath: path.relative(this.config.dataDir, finalPath),
    });
    return {
      status: 'succeeded',
      detail: `Downloaded ${mb(result.sizeBytes)} ${via === 'apify' ? 'through a media extractor' : 'from the link'}`,
    };
  }

  private async extract(c: CaseRow, signal: AbortSignal): Promise<StepOutcome> {
    const m = this.repo.findMedia(c.id);
    if (!m) throw new AppError('media_missing', 'No media recorded for this case', 500);
    const input = this.repo.artifactPath(m.storedPath);
    const probe = await this.ffmpeg.probe(input, signal);
    const wav = path.join(this.repo.caseDir(c.id), 'audio.wav');
    const res = await this.ffmpeg.extract(input, wav, probe.durationSec, signal);
    this.repo.upsertMedia(c.id, {
      originalFilename: m.originalFilename,
      sizeBytes: m.sizeBytes,
      sha256: m.sha256,
      fetchedVia: m.fetchedVia,
      storedPath: m.storedPath,
      format: probe.format,
      durationSec: probe.durationSec > 0 ? probe.durationSec : res.durationSec,
      originalSampleRate: probe.originalSampleRate,
      analysisSampleRate: this.config.extractSampleRate,
    });
    const trunc = res.truncated
      ? ` (the first ${this.config.maxDurationSec} s of ${Math.round(probe.durationSec)} s)`
      : '';
    return {
      status: 'succeeded',
      detail: `Decoded ${res.durationSec.toFixed(1)} s of ${probe.format ? [...new Set(probe.format.split(' / '))].join(' / ') : 'audio'} to mono at ${this.config.extractSampleRate} Hz${trunc}`,
    };
  }

  private async analyze(c: CaseRow, signal: AbortSignal): Promise<StepOutcome> {
    const dir = this.repo.caseDir(c.id);
    const outDir = path.join(dir, 'engine');
    await mkdir(outDir, { recursive: true });
    const result = await this.engine.analyze(
      path.join(dir, 'audio.wav'),
      outDir,
      c.gridRequested,
      signal,
    );
    this.repo.saveAnalysis(c.id, result);
    await this.registerEngineArtifacts(c.id, outDir, result.artifacts);
    this.repo.update(c.id, { gridHz: result.grid.nominalHz, enfDetected: result.enf.detected });
    const n = result.edits.discontinuities.length;
    const grid = result.grid.nominalHz ? `${result.grid.nominalHz} Hz hum found` : 'No grid named';
    const enf = result.enf.detected
      ? n
        ? `${n} break${n === 1 ? '' : 's'}`
        : 'no breaks'
      : `no hum trace (${(result.enf.noEnfReason ?? 'unknown').replace(/_/g, ' ')})`;
    return { status: 'succeeded', detail: `${grid}; ${enf}` };
  }

  private async match(c: CaseRow, signal: AbortSignal): Promise<StepOutcome> {
    const analysis = this.requireAnalysis(c.id);
    if (analysis.grid.nominalHz === null || !analysis.enf.detected) {
      // Analysis ran without references, so its match says "not_requested"; record why instead.
      const reason = analysis.grid.nominalHz === null ? 'grid_unknown' : 'no_enf';
      this.repo.saveAnalysis(c.id, {
        ...analysis,
        match: { ...analysis.match, status: 'not_applicable', reason },
      });
      return {
        status: 'skipped',
        detail:
          reason === 'no_enf'
            ? 'Not timed: no hum trace to compare'
            : 'Not timed: no grid frequency named',
      };
    }
    const outDir = path.join(this.repo.caseDir(c.id), 'engine');
    await mkdir(this.config.refsDir, { recursive: true });
    const range =
      c.timeHintFrom && c.timeHintTo ? { from: c.timeHintFrom, to: c.timeHintTo } : null;
    const res = await this.engine.match(path.join(outDir, 'analysis.json'), outDir, range, signal);
    const merged: AnalyzeResult = {
      ...analysis,
      match: res.match,
      artifacts: [
        ...analysis.artifacts.filter((a) => a.kind !== 'match_overlay'),
        ...res.artifacts,
      ],
    };
    this.repo.saveAnalysis(c.id, merged);
    this.repo.deleteArtifact(c.id, 'match_overlay');
    await this.registerEngineArtifacts(c.id, outDir, res.artifacts);
    const best = res.match.candidates[0];
    const startIso = best ? utcAtOffset(best.startUtc, clipAlignSec(analysis), 0) : null;
    const searched = res.match.searched.map((s) => s.area).join(' and ');
    const detail =
      res.match.status === 'matched' && best && startIso
        ? `Timed against the ${best.area} record: best fit starts ${startIso.slice(11, 19)} UTC, ${startIso.slice(0, 10)}`
        : searched
          ? `No clear match in the ${searched} record${res.match.reason ? ` (${res.match.reason.replace(/_/g, ' ')})` : ''}`
          : `Not timed${res.match.reason ? ` (${res.match.reason.replace(/_/g, ' ')})` : ''}`;
    return { status: 'succeeded', detail };
  }

  private async verdict(c: CaseRow): Promise<StepOutcome> {
    const analysis = this.requireAnalysis(c.id);
    const m = this.repo.findMedia(c.id);
    const duration = m?.durationSec ?? 0;
    const { verdict, note } = await this.verdicts.build({
      analysis,
      analysedPrefixSec: duration > this.config.maxDurationSec ? this.config.maxDurationSec : null,
    });
    this.repo.update(c.id, { verdictJson: JSON.stringify(verdict), headline: verdict.headline });
    return { status: 'succeeded', detail: note };
  }

  private async render(c: CaseRow): Promise<StepOutcome> {
    const dir = this.repo.caseDir(c.id);
    const analysis = this.requireAnalysis(c.id);
    const analysisPath = path.join(dir, 'analysis.json');
    await writeJsonAtomic(analysisPath, analysis);
    this.repo.upsertArtifact(
      c.id,
      'analysis_json',
      analysisPath,
      'application/json',
      await fileInfo(analysisPath),
    );

    const detail = this.repo.detail(c.id);
    if (!detail) throw new AppError('not_found', 'Case disappeared during render', 500);
    const evidencePath = path.join(dir, 'evidence.json');
    await writeJsonAtomic(evidencePath, { ...detail, status: 'completed' });
    this.repo.upsertArtifact(
      c.id,
      'evidence_json',
      evidencePath,
      'application/json',
      await fileInfo(evidencePath),
    );
    return {
      status: 'succeeded',
      detail: `Report data written (${detail.artifacts.length + 1} files)`,
    };
  }

  private async archive(c: CaseRow): Promise<StepOutcome> {
    if (!this.box.enabled) return { status: 'skipped', detail: 'Not archived (archiving is off)' };
    const detail = this.repo.detail(c.id);
    const files = (detail?.artifacts ?? []).flatMap((a) => {
      const row = this.repo.findArtifact(c.id, a.id);
      if (!row) return [];
      return [
        { path: this.repo.artifactPath(row.path), name: path.basename(row.path), mime: row.mime },
      ];
    });
    const res = await this.box.archive(c.id, files);
    return {
      status: 'succeeded',
      detail: `Archived ${res.uploaded} file${res.uploaded === 1 ? '' : 's'} to Box folder ${res.folderId}`,
    };
  }

  private async notify(c: CaseRow): Promise<StepOutcome> {
    if (!c.notify) return { status: 'skipped', detail: 'No notification requested' };
    if (!this.pushover.enabled)
      return { status: 'skipped', detail: 'Not notified (notifications are off)' };
    await this.pushover.send(
      `Ear Witness: ${c.title}`,
      c.headline ?? 'The report is ready',
      `${this.config.publicBaseUrl}/cases/${c.id}`,
    );
    return { status: 'succeeded', detail: 'Notification sent' };
  }

  private requireAnalysis(slug: string): AnalyzeResult {
    const analysis = this.repo.findAnalysis(slug);
    if (!analysis) throw new AppError('analysis_missing', 'No analysis stored for this case', 500);
    return analysis;
  }

  private async registerEngineArtifacts(
    slug: string,
    outDir: string,
    list: EngineArtifact[],
  ): Promise<void> {
    for (const a of list) {
      const file = path.join(outDir, a.file);
      try {
        this.repo.upsertArtifact(slug, a.kind, file, a.mime, await fileInfo(file));
      } catch (err) {
        this.logger.warn(
          `Engine artifact ${a.file} for ${slug} could not be registered: ${errorMessage(err)}`,
        );
      }
    }
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2));
  await rename(tmp, file);
}
