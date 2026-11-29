import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Inject, Injectable } from '@nestjs/common';
import {
  type CaseDetail,
  type CreateCaseFromUrlRequest,
  CreateCaseUploadFields,
  type ExcerptQuery,
  type ListCasesQuery,
  type ListCasesResponse,
} from '@ear-witness/contracts';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { AppError, notFound } from '../common/errors';
import { hasMediaExtension, isMediaMime, sanitizeFilename } from '../common/files';
import { newCaseSlug, randomBase62 } from '../common/ids';
import { parseOrThrow } from '../common/zod';
import { FfmpegService } from '../media/ffmpeg.service';
import { assertFetchableUrl, assertPublicHost } from '../media/url-guard';
import { PipelineService } from '../pipeline/pipeline.service';
import { CasesRepository } from './cases.repository';

export interface UploadPart {
  type: 'file' | 'field';
  fieldname: string;
  filename?: string;
  mimetype?: string;
  value?: unknown;
  file?: Readable & { truncated?: boolean };
}

/** A received file in the temp directory, hashed as it was written. */
export interface ReceivedFile {
  tmp: string;
  /** Already sanitized. */
  filename: string;
  sizeBytes: number;
  sha256: string;
  via: 'upload' | 'box';
}

@Injectable()
export class CasesService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly repo: CasesRepository,
    private readonly pipeline: PipelineService,
    private readonly ffmpeg: FfmpegService,
  ) {}

  /**
   * Path of a WAV excerpt of the stored recording, cut once and kept beside the case.
   * Bounds snap outward to whole seconds so the set of cacheable files stays small, each
   * case's cache is capped by size with least-recently-used eviction, and only a few
   * ffmpeg cuts run at once across the process.
   */
  async excerpt(slug: string, q: ExcerptQuery): Promise<string> {
    if (!this.repo.find(slug)) throw notFound('Case');
    const m = this.repo.findMedia(slug);
    if (!m || m.durationSec === null)
      throw new AppError('not_found', 'This case has no stored recording', 404);
    const { from, to } = snapExcerpt(q.from, q.to, m.durationSec);
    if (to <= from) throw new AppError('validation_failed', 'That stretch is past the end', 400);
    const dir = path.join(this.repo.caseDir(slug), 'excerpts');
    const out = path.join(dir, `${from}-${to}.wav`);
    const cached = await stat(out).catch(() => null);
    if (cached?.isFile()) {
      const now = new Date();
      await utimes(out, now, now).catch(() => undefined);
      return out;
    }
    const pending = this.excerptsInFlight.get(out);
    if (pending) return pending;
    const job = this.cutExcerpt(this.repo.artifactPath(m.storedPath), dir, out, from, to).finally(
      () => this.excerptsInFlight.delete(out),
    );
    this.excerptsInFlight.set(out, job);
    return job;
  }

  /** Path of the whole recording as AAC for the report's player, encoded once per case. */
  async listenable(slug: string): Promise<string> {
    if (!this.repo.find(slug)) throw notFound('Case');
    const m = this.repo.findMedia(slug);
    if (!m) throw new AppError('not_found', 'This case has no stored recording', 404);
    const out = path.join(this.repo.caseDir(slug), 'listen.m4a');
    const cached = await stat(out).catch(() => null);
    if (cached?.isFile()) return out;
    const pending = this.excerptsInFlight.get(out);
    if (pending) return pending;
    const input = this.repo.artifactPath(m.storedPath);
    const job = (async () => {
      const release = await this.excerptSlots.acquire();
      const tmp = `${out}.${randomBase62(8)}.tmp.m4a`;
      try {
        await this.ffmpeg.listenable(input, tmp);
        await rename(tmp, out);
        return out;
      } finally {
        await rm(tmp, { force: true });
        release();
      }
    })().finally(() => this.excerptsInFlight.delete(out));
    this.excerptsInFlight.set(out, job);
    return job;
  }

  private readonly excerptsInFlight = new Map<string, Promise<string>>();
  private readonly excerptSlots = new Semaphore(EXCERPT_CONCURRENCY, EXCERPT_QUEUE);

  private async cutExcerpt(
    input: string,
    dir: string,
    out: string,
    from: number,
    to: number,
  ): Promise<string> {
    const release = await this.excerptSlots.acquire();
    try {
      await mkdir(dir, { recursive: true });
      const tmp = `${out}.${randomBase62(8)}.tmp.wav`;
      try {
        await this.ffmpeg.excerpt(input, tmp, from, to - from);
        await rename(tmp, out);
      } finally {
        await rm(tmp, { force: true });
      }
      await evictExcerpts(dir, EXCERPT_CACHE_BYTES, out);
      return out;
    } finally {
      release();
    }
  }

  async createFromUrl(req: CreateCaseFromUrlRequest): Promise<CaseDetail> {
    const url = assertFetchableUrl(req.url);
    await assertPublicHost(url.hostname);
    const slug = newCaseSlug();
    this.repo.insert({
      id: slug,
      sourceType: 'url',
      sourceUrl: url.toString(),
      title: req.title ?? titleFromUrl(url),
      gridRequested: req.grid,
      timeHint: req.timeHint ?? null,
      claimPlace: req.claimPlace ?? null,
      claimUnedited: req.claimUnedited,
      notify: req.notify,
    });
    this.pipeline.enqueue(slug);
    return this.get(slug);
  }

  /**
   * Streams the multipart file to a temp file (hashing as it goes), validates the text
   * fields, then moves the file into the case directory.
   */
  async createFromUpload(parts: AsyncIterable<UploadPart>): Promise<CaseDetail> {
    const fields: Record<string, string> = {};
    let file: { tmp: string; filename: string; sizeBytes: number; sha256: string } | null = null;
    await mkdir(this.config.tmpDir, { recursive: true });
    try {
      for await (const part of parts) {
        if (part.type === 'field') {
          if (typeof part.value === 'string') fields[part.fieldname] = part.value;
          continue;
        }
        if (part.fieldname !== 'file' || file || !part.file) {
          part.file?.resume();
          continue;
        }
        const filename = sanitizeFilename(part.filename, 'upload');
        if (!isMediaMime(part.mimetype) && !hasMediaExtension(filename)) {
          part.file.resume();
          throw new AppError('unsupported_media', 'Upload an audio or video file', 415);
        }
        file = {
          tmp: path.join(this.config.tmpDir, `upload-${randomBase62(12)}`),
          filename,
          sizeBytes: 0,
          sha256: '',
        };
        const hash = createHash('sha256');
        const target = file;
        await pipeline(
          part.file,
          new Transform({
            transform(chunk: Buffer, _enc, cb) {
              target.sizeBytes += chunk.length;
              hash.update(chunk);
              cb(null, chunk);
            },
          }),
          createWriteStream(file.tmp),
        );
        if (part.file.truncated) {
          throw new AppError(
            'payload_too_large',
            `The file is larger than the ${Math.round(this.config.maxUploadBytes / 1e6)} MB limit`,
            413,
          );
        }
        file.sha256 = hash.digest('hex');
      }
      if (!file) throw new AppError('validation_failed', 'Missing "file" part', 400);
      const received = file;
      file = null;
      return await this.createFromFile({ ...received, via: 'upload' }, fields);
    } catch (err) {
      if (file) await rm(file.tmp, { force: true });
      throw err;
    }
  }

  /**
   * Opens a case for a file already written to a temp path: validates the fields as an upload's,
   * moves the file into the case directory and queues the pipeline. Uploads and Box intake both
   * come through here. The temp file is removed if the case is not created.
   */
  async createFromFile(file: ReceivedFile, fields: Record<string, string>): Promise<CaseDetail> {
    try {
      if (file.sizeBytes === 0)
        throw new AppError('validation_failed', 'The uploaded file is empty', 400);
      const f = parseOrThrow(CreateCaseUploadFields, fields);

      const slug = newCaseSlug();
      const inputDir = path.join(this.repo.caseDir(slug), 'input');
      await mkdir(inputDir, { recursive: true });
      const stored = path.join(inputDir, file.filename);
      await rename(file.tmp, stored);
      this.repo.insert({
        id: slug,
        sourceType: 'upload',
        sourceUrl: null,
        title: f.title ?? file.filename,
        gridRequested: f.grid,
        timeHint:
          f.timeHintFrom && f.timeHintTo ? { from: f.timeHintFrom, to: f.timeHintTo } : null,
        claimPlace: f.claimPlace ?? null,
        claimUnedited: f.claimUnedited,
        notify: f.notify,
      });
      this.repo.upsertMedia(slug, {
        originalFilename: file.filename,
        format: null,
        durationSec: null,
        originalSampleRate: null,
        analysisSampleRate: null,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
        fetchedVia: file.via,
        storedPath: path.relative(this.config.dataDir, stored),
      });
      this.pipeline.enqueue(slug);
      return this.get(slug);
    } catch (err) {
      await rm(file.tmp, { force: true });
      throw err;
    }
  }

  get(slug: string): CaseDetail {
    const detail = this.repo.detail(slug);
    if (!detail) throw notFound('Case');
    return detail;
  }

  list(q: ListCasesQuery): ListCasesResponse {
    if (q.slugs) return { items: this.repo.listBySlugs(q.slugs), nextCursor: null };
    const cursor = q.cursor ? decodeCursor(q.cursor) : null;
    const { items, next } = this.repo.list(q.limit, cursor);
    return { items, nextCursor: next ? encodeCursor(next.createdAt, next.id) : null };
  }

  retry(slug: string): CaseDetail {
    const row = this.repo.find(slug);
    if (!row) throw notFound('Case');
    if (row.status !== 'failed')
      throw new AppError('conflict', 'Only failed cases can be retried', 409);
    this.repo.resetUnfinishedSteps(slug);
    this.repo.update(slug, {
      status: 'queued',
      errorStep: null,
      errorCode: null,
      errorMessage: null,
    });
    this.pipeline.enqueue(slug);
    return this.get(slug);
  }

  async remove(slug: string): Promise<void> {
    if (!this.repo.delete(slug)) throw notFound('Case');
    this.pipeline.cancel(slug);
    await rm(this.repo.caseDir(slug), { recursive: true, force: true });
  }
}

function titleFromUrl(url: URL): string {
  const last = url.pathname.split('/').filter(Boolean).pop();
  let name = last;
  if (last) {
    try {
      name = decodeURIComponent(last);
    } catch {
      name = last;
    }
  }
  return (name ? `${url.hostname} · ${name}` : url.hostname).slice(0, 200);
}

function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(`${createdAt}|${id}`).toString('base64url');
}

function decodeCursor(raw: string): { createdAt: string; id: string } {
  const [createdAt, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|');
  if (!createdAt || !id || Number.isNaN(Date.parse(createdAt))) {
    throw new AppError('validation_failed', 'Invalid cursor', 400);
  }
  return { createdAt, id };
}

/** Concurrent excerpt cuts across the process, and how many more may wait for a slot. */
const EXCERPT_CONCURRENCY = 2;
const EXCERPT_QUEUE = 8;
/** Per-case excerpt cache. A 30 s cut at 22.05 kHz mono s16 is about 1.3 MB. */
export const EXCERPT_CACHE_BYTES = 24 * 1024 * 1024;

/** Widens [from, to) outward to whole seconds, inside the recording and at most 30 s long. */
export function snapExcerpt(
  fromSec: number,
  toSec: number,
  durationSec: number,
): { from: number; to: number } {
  const end = Math.floor(durationSec);
  const from = Math.max(0, Math.floor(fromSec));
  const to = Math.min(Math.ceil(toSec), end, from + 30);
  return { from, to };
}

/** Deletes the least recently used excerpts in dir until it fits in maxBytes, sparing keep. */
export async function evictExcerpts(dir: string, maxBytes: number, keep: string): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const files: { file: string; size: number; used: number }[] = [];
  for (const name of names) {
    if (!name.endsWith('.wav') || name.includes('.tmp.')) continue;
    const file = path.join(dir, name);
    const st = await stat(file).catch(() => null);
    if (st?.isFile()) files.push({ file, size: st.size, used: st.mtimeMs });
  }
  let total = files.reduce((n, f) => n + f.size, 0);
  files.sort((a, b) => a.used - b.used);
  for (const f of files) {
    if (total <= maxBytes) break;
    if (f.file === keep) continue;
    await rm(f.file, { force: true });
    total -= f.size;
  }
}

/** A counting semaphore that refuses new waiters once its queue is full. */
export class Semaphore {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly limit: number,
    private readonly maxQueue: number,
  ) {}

  async acquire(): Promise<() => void> {
    if (this.active >= this.limit) {
      if (this.waiting.length >= this.maxQueue)
        throw new AppError(
          'busy',
          'Too many excerpts are being cut right now; try again shortly',
          503,
        );
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.active++;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    };
  }
}
