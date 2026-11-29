import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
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

@Injectable()
export class CasesService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly repo: CasesRepository,
    private readonly pipeline: PipelineService,
    private readonly ffmpeg: FfmpegService,
  ) {}

  /** Path of a WAV excerpt of the stored recording, cut once and kept beside the case. */
  async excerpt(slug: string, q: ExcerptQuery): Promise<string> {
    if (!this.repo.find(slug)) throw notFound('Case');
    const m = this.repo.findMedia(slug);
    if (!m || m.durationSec === null)
      throw new AppError('not_found', 'This case has no stored recording', 404);
    const from = Math.round(q.from * 10) / 10;
    const to = Math.min(Math.round(q.to * 10) / 10, m.durationSec);
    if (to <= from) throw new AppError('validation_failed', 'That stretch is past the end', 400);
    const dir = path.join(this.repo.caseDir(slug), 'excerpts');
    const out = path.join(dir, `${from.toFixed(1)}-${to.toFixed(1)}.wav`);
    const cached = await stat(out).catch(() => null);
    if (cached?.isFile()) return out;
    await mkdir(dir, { recursive: true });
    const tmp = `${out}.${randomBase62(8)}.tmp.wav`;
    try {
      await this.ffmpeg.excerpt(this.repo.artifactPath(m.storedPath), tmp, from, to - from);
      await rename(tmp, out);
    } finally {
      await rm(tmp, { force: true });
    }
    return out;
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
            `File exceeds the ${Math.round(this.config.maxUploadBytes / 1e6)} MB limit`,
            413,
          );
        }
        file.sha256 = hash.digest('hex');
      }
      if (!file) throw new AppError('validation_failed', 'Missing "file" part', 400);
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
        fetchedVia: 'upload',
        storedPath: path.relative(this.config.dataDir, stored),
      });
      this.pipeline.enqueue(slug);
      return this.get(slug);
    } catch (err) {
      if (file) await rm(file.tmp, { force: true });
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
