import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  type CaseDetail,
  CaseSlug,
  CreateCaseFromUrlRequest,
  ExcerptQuery,
  type ListCasesResponse,
  ListCasesQuery,
  TERMINAL_CASE_STATUSES,
} from '@ear-witness/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { AdminGuard, assertAdmin } from '../common/admin.guard';
import { CaseCreateRoute } from '../common/throttle';
import { AppError, notFound } from '../common/errors';
import { ZodPipe } from '../common/zod';
import { CaseEvents } from '../core/case-events';
import { CasesRepository } from './cases.repository';
import { CasesService, type UploadPart } from './cases.service';

const SlugPipe = new ZodPipe(CaseSlug);
const PING_MS = 15_000;

@Controller('api/cases')
export class CasesController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly cases: CasesService,
    private readonly repo: CasesRepository,
    private readonly events: CaseEvents,
  ) {}

  @Post()
  @CaseCreateRoute()
  createFromUrl(
    @Body(new ZodPipe(CreateCaseFromUrlRequest)) body: CreateCaseFromUrlRequest,
  ): Promise<CaseDetail> {
    return this.cases.createFromUrl(body);
  }

  @Post('upload')
  @CaseCreateRoute()
  createFromUpload(@Req() req: FastifyRequest): Promise<CaseDetail> {
    if (!req.isMultipart()) {
      throw new AppError(
        'unsupported_media',
        'Expected multipart/form-data with a "file" part',
        415,
      );
    }
    return this.cases.createFromUpload(
      req.parts({ limits: { fileSize: this.config.maxUploadBytes } }) as AsyncIterable<UploadPart>,
    );
  }

  /** Reports are reachable by link only: listing every case needs the admin token. */
  @Get()
  list(
    @Query(new ZodPipe(ListCasesQuery)) q: ListCasesQuery,
    @Req() req: FastifyRequest,
  ): ListCasesResponse {
    if (!q.slugs) assertAdmin(this.config, req);
    return this.cases.list(q);
  }

  @Get(':slug')
  get(@Param('slug', SlugPipe) slug: string): CaseDetail {
    return this.cases.get(slug);
  }

  @Get(':slug/events')
  events$(
    @Param('slug', SlugPipe) slug: string,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): void {
    const first = this.repo.detail(slug);
    if (!first) throw notFound('Case');
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });

    let closed = false;
    let pending = false;
    const close = () => {
      if (closed) return;
      closed = true;
      unsubscribe();
      clearInterval(ping);
      raw.end();
    };
    const send = (detail: CaseDetail | null) => {
      if (closed) return;
      if (!detail) {
        raw.write(`event: end\ndata: ${JSON.stringify({ status: 'failed' })}\n\n`);
        close();
        return;
      }
      raw.write(`event: case\ndata: ${JSON.stringify(detail)}\n\n`);
      if (TERMINAL_CASE_STATUSES.includes(detail.status)) {
        raw.write(`event: end\ndata: ${JSON.stringify({ status: detail.status })}\n\n`);
        close();
      }
    };
    // Coalesce bursts of step updates into one snapshot per tick.
    const unsubscribe = this.events.subscribe(slug, () => {
      if (pending) return;
      pending = true;
      setTimeout(() => {
        pending = false;
        send(this.repo.detail(slug));
      }, 50);
    });
    const ping = setInterval(() => !closed && raw.write(': ping\n\n'), PING_MS);
    req.raw.on('close', close);
    send(first);
  }

  @Get(':slug/artifacts/:id')
  artifact(
    @Param('slug', SlugPipe) slug: string,
    @Param('id') id: string,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): FastifyReply {
    const art = /^art_[A-Za-z0-9]{16}$/.test(id) ? this.repo.findArtifact(slug, id) : undefined;
    if (!art) throw notFound('Artifact');
    const etag = `"${art.sha256}"`;
    reply
      .header('cache-control', 'public, max-age=31536000, immutable')
      .header('etag', etag)
      .header('x-content-type-options', 'nosniff');
    if (req.headers['if-none-match'] === etag) return reply.status(304).send();
    return reply
      .type(art.mime)
      .header('content-length', String(art.sizeBytes))
      .send(createReadStream(this.repo.artifactPath(art.path)));
  }

  @Get(':slug/excerpt')
  async excerpt(
    @Param('slug', SlugPipe) slug: string,
    @Query(new ZodPipe(ExcerptQuery)) q: ExcerptQuery,
    @Res() reply: FastifyReply,
  ): Promise<FastifyReply> {
    const file = await this.cases.excerpt(slug, q);
    const { size } = await stat(file);
    return reply
      .type('audio/wav')
      .header('content-length', String(size))
      .header('cache-control', 'public, max-age=86400')
      .header('x-content-type-options', 'nosniff')
      .send(createReadStream(file));
  }

  /** The whole recording as AAC, with byte ranges so the player can seek. */
  @Get(':slug/audio')
  async audio(
    @Param('slug', SlugPipe) slug: string,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<FastifyReply> {
    const file = await this.cases.listenable(slug);
    const { size } = await stat(file);
    reply
      .type('audio/mp4')
      .header('accept-ranges', 'bytes')
      .header('cache-control', 'public, max-age=86400')
      .header('x-content-type-options', 'nosniff');
    const range = parseRange(req.headers.range, size);
    if (range === 'invalid') {
      return reply.status(416).header('content-range', `bytes */${size}`).send();
    }
    if (range) {
      return reply
        .status(206)
        .header('content-range', `bytes ${range.start}-${range.end}/${size}`)
        .header('content-length', String(range.end - range.start + 1))
        .send(createReadStream(file, range));
    }
    return reply.header('content-length', String(size)).send(createReadStream(file));
  }

  @Get(':slug/analysis.json')
  analysis(@Param('slug', SlugPipe) slug: string, @Res() reply: FastifyReply): FastifyReply {
    if (!this.repo.find(slug)) throw notFound('Case');
    const analysis = this.repo.findAnalysis(slug);
    if (!analysis) throw new AppError('not_found', 'This case has no analysis yet', 404);
    return reply
      .type('application/json')
      .header('content-disposition', `attachment; filename="ear-witness-${slug}-analysis.json"`)
      .send(JSON.stringify(analysis, null, 2));
  }

  @Post(':slug/retry')
  @HttpCode(202)
  @UseGuards(AdminGuard)
  retry(@Param('slug', SlugPipe) slug: string): CaseDetail {
    return this.cases.retry(slug);
  }

  @Delete(':slug')
  @HttpCode(204)
  @UseGuards(AdminGuard)
  async remove(@Param('slug', SlugPipe) slug: string): Promise<void> {
    await this.cases.remove(slug);
  }
}

/** One "bytes=a-b", "bytes=a-" or "bytes=-n" range; anything else is served whole. */
export function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | 'invalid' | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start: number;
  let end: number;
  if (m[1] === '') {
    const n = Number(m[2]);
    if (n === 0) return 'invalid';
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return 'invalid';
  return { start, end };
}
