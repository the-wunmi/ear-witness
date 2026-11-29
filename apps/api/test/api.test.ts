import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ApiError,
  CaseDetail,
  HealthResponse,
  ListCasesResponse,
  PublicConfig,
  ReferencesResponse,
} from '@ear-witness/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { AppConfig } from '../src/config/config';
import { CasesRepository } from '../src/cases/cases.repository';
import { JobsService } from '../src/jobs/jobs.service';
import { PipelineService } from '../src/pipeline/pipeline.service';
import { multipartBody, synthHumWav, tempDir, testConfig } from './helpers';

const ADMIN = 'test-admin-token-123';
let app: NestFastifyApplication;
let config: AppConfig;
let wav: Buffer;

type InjectOpts = {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string | Buffer | object;
};

async function req(o: InjectOpts) {
  const res = await app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method: (o.method ?? 'GET') as 'GET',
      url: o.url,
      headers: o.headers,
      payload: o.payload as string,
    });
  return res;
}

async function upload(
  fields: Record<string, string>,
  file: { name: string; mime: string; data: Buffer } | null,
) {
  const { body, contentType } = multipartBody(fields, file);
  return req({
    method: 'POST',
    url: '/api/cases/upload',
    headers: { 'content-type': contentType },
    payload: body,
  });
}

const drain = () => app.get(JobsService).drain(30_000);

beforeAll(async () => {
  config = testConfig({
    ADMIN_TOKEN: ADMIN,
    MAX_UPLOAD_BYTES: String(2_000_000),
    WEB_DIST: path.join(tempDir(), 'none'),
  });
  app = await createApp(config);
  wav = readFileSync(
    synthHumWav(path.join(tempDir(), 'hum.wav'), { durationSec: 20, nominalHz: 50 }),
  );
});

afterAll(async () => {
  await app.close();
});

afterEach(() => {
  delete process.env.FAKE_ENF_FAIL;
});

describe('service endpoints', () => {
  it('GET /api/health', async () => {
    const res = await req({ url: '/api/health' });
    expect(res.statusCode).toBe(200);
    const body = HealthResponse.parse(res.json());
    expect(body.checks).toMatchObject({ db: true, engine: true, ffmpeg: true });
    expect(body.sprite).toBe(false);
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
  });

  it('GET /api/config reports no connectors', async () => {
    const body = PublicConfig.parse((await req({ url: '/api/config' })).json());
    expect(body.connectors).toEqual({
      apify: false,
      llm: null,
      box: false,
      pushover: false,
      boxIntake: false,
      pinecone: false,
    });
    expect(body.limits.maxUploadBytes).toBe(2_000_000);
  });

  it('GET /api/references', async () => {
    const body = ReferencesResponse.parse((await req({ url: '/api/references' })).json());
    expect(body).toEqual({ sources: [], nextSyncAt: null });
  });

  it('GET /api/references/:source/series answers 404 for unknown archives', async () => {
    const q = 'from=2026-10-15T13:00:00Z&to=2026-10-15T13:10:00Z';
    expect((await req({ url: `/api/references/gb_neso/series?${q}` })).statusCode).toBe(404);
    expect((await req({ url: `/api/references/..%2Fx/series?${q}` })).statusCode).toBe(404);
    const long = 'from=2026-10-15T10:00:00Z&to=2026-10-15T14:00:00Z';
    expect((await req({ url: `/api/references/gb_neso/series?${long}` })).statusCode).toBe(400);
  });

  it('unknown API routes give an ApiError 404', async () => {
    const res = await req({ url: '/api/nope' });
    expect(res.statusCode).toBe(404);
    expect(ApiError.parse(res.json()).error.code).toBe('not_found');
  });
});

describe('upload cases', () => {
  let slug: string;

  it('creates a case and runs the full pipeline', async () => {
    const res = await upload(
      { title: 'Kitchen recording', grid: 'auto', notify: 'true' },
      { name: 'kitchen hum.wav', mime: 'audio/wav', data: wav },
    );
    expect(res.statusCode).toBe(201);
    const created = CaseDetail.parse(res.json());
    slug = created.slug;
    expect(created).toMatchObject({
      status: 'queued',
      title: 'Kitchen recording',
      sourceType: 'upload',
    });
    expect(created.steps.map((s) => s.step)).toEqual([
      'fetch',
      'extract',
      'analyze',
      'match',
      'relate',
      'verdict',
      'render',
      'archive',
      'notify',
    ]);

    await drain();
    const detail = CaseDetail.parse((await req({ url: `/api/cases/${slug}` })).json());
    expect(detail.status).toBe('completed');
    expect(detail.gridHz).toBe(50);
    expect(detail.enfDetected).toBe(true);
    expect(detail.error).toBeNull();
    const byStep = Object.fromEntries(detail.steps.map((s) => [s.step, s.status]));
    expect(byStep).toEqual({
      fetch: 'succeeded',
      extract: 'succeeded',
      analyze: 'succeeded',
      match: 'succeeded',
      relate: 'skipped',
      verdict: 'succeeded',
      render: 'succeeded',
      archive: 'skipped',
      notify: 'skipped',
    });
    expect(detail.steps.find((s) => s.step === 'notify')!.detail).toMatch(/notifications are off/);
    expect(detail.steps.find((s) => s.step === 'relate')!.detail).toBe(
      'Not compared with earlier recordings: the Pinecone connector is off',
    );
    expect(detail.related).toEqual([]);
    expect(detail.media).toMatchObject({
      originalFilename: 'kitchen_hum.wav',
      analysisSampleRate: 1000,
      fetchedVia: 'upload',
    });
    expect(detail.media!.durationSec).toBeCloseTo(20, 0);
    expect(detail.analysis!.match.status).toBe('no_reference');
    expect(detail.verdict).toMatchObject({ source: 'template' });
    expect(detail.headline).toContain('50 Hz');
    expect(detail.artifacts.map((a) => a.kind).sort()).toEqual([
      'analysis_json',
      'enf_curve',
      'evidence_json',
      'spectrogram',
    ]);
  });

  it('serves artifacts immutably with an ETag', async () => {
    const detail = CaseDetail.parse((await req({ url: `/api/cases/${slug}` })).json());
    const png = detail.artifacts.find((a) => a.kind === 'spectrogram')!;
    const res = await req({ url: png.url });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toContain('immutable');
    expect(res.headers.etag).toBe(`"${png.sha256}"`);
    expect(res.rawPayload.subarray(1, 4).toString()).toBe('PNG');
    const again = await req({ url: png.url, headers: { 'if-none-match': `"${png.sha256}"` } });
    expect(again.statusCode).toBe(304);
    expect(
      (await req({ url: `/api/cases/${slug}/artifacts/art_0000000000000000` })).statusCode,
    ).toBe(404);

    const evidence = detail.artifacts.find((a) => a.kind === 'evidence_json')!;
    const card = CaseDetail.parse((await req({ url: evidence.url })).json());
    expect(card.status).toBe('completed');
  });

  it('gives replaced artifact content a new URL', async () => {
    const repo = app.get(CasesRepository);
    const before = CaseDetail.parse((await req({ url: `/api/cases/${slug}` })).json());
    const old = before.artifacts.find((a) => a.kind === 'evidence_json')!;
    const row = repo.findArtifact(slug, old.id)!;
    repo.upsertArtifact(slug, 'evidence_json', repo.artifactPath(row.path), row.mime, {
      sizeBytes: row.sizeBytes,
      sha256: row.sha256,
    });
    const after = CaseDetail.parse((await req({ url: `/api/cases/${slug}` })).json());
    const fresh = after.artifacts.find((a) => a.kind === 'evidence_json')!;
    expect(fresh.id).not.toBe(old.id);
    expect((await req({ url: old.url })).statusCode).toBe(404);
    expect((await req({ url: fresh.url })).statusCode).toBe(200);
  });

  it('downloads the analysis JSON as an attachment', async () => {
    const res = await req({ url: `/api/cases/${slug}/analysis.json` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.json()).toMatchObject({ kind: 'analyze', grid: { nominalHz: 50 } });
  });

  it('streams case then end over SSE for a terminal case', async () => {
    const res = await req({ url: `/api/cases/${slug}/events` });
    expect(res.headers['content-type']).toContain('text/event-stream');
    const events = res.body.trim().split('\n\n');
    expect(events[0]).toMatch(/^event: case\ndata: /);
    CaseDetail.parse(JSON.parse(events[0]!.split('\ndata: ')[1]!));
    expect(events[1]).toBe('event: end\ndata: {"status":"completed"}');
  });

  it('lists cases newest first with a cursor', async () => {
    for (let i = 0; i < 2; i++)
      await upload({}, { name: `c${i}.wav`, mime: 'audio/wav', data: wav });
    await drain();
    const auth = { authorization: `Bearer ${ADMIN}` };
    expect((await req({ url: '/api/cases?limit=2' })).statusCode).toBe(401);
    const first = ListCasesResponse.parse(
      (await req({ url: '/api/cases?limit=2', headers: auth })).json(),
    );
    expect(first.items).toHaveLength(2);
    expect(first.items[0]!.title).toBe('c1.wav');
    expect(first.nextCursor).not.toBeNull();
    const second = ListCasesResponse.parse(
      (await req({ url: `/api/cases?limit=2&cursor=${first.nextCursor}`, headers: auth })).json(),
    );
    expect(second.items.map((c) => c.slug)).toContain(slug);
    expect((await req({ url: '/api/cases?cursor=%%%', headers: auth })).statusCode).toBe(400);
    expect((await req({ url: '/api/cases?limit=1000', headers: auth })).statusCode).toBe(400);
  });

  it('lists only the cases asked for by slug, without the admin token', async () => {
    const mine = ListCasesResponse.parse(
      (await req({ url: `/api/cases?slugs=${slug},AAAAAAAAAAAAAAAAAAAAAA` })).json(),
    );
    expect(mine.items.map((c) => c.slug)).toEqual([slug]);
    expect(mine.nextCursor).toBeNull();
    expect((await req({ url: '/api/cases?slugs=not-a-slug' })).statusCode).toBe(400);
  });

  it('keeps the claim as entered and lists it with the findings', async () => {
    const res = await upload(
      { title: 'Said to be Kyiv', claimPlace: 'UA', claimUnedited: 'true' },
      { name: 'kyiv.wav', mime: 'audio/wav', data: wav },
    );
    expect(res.statusCode).toBe(201);
    const created = CaseDetail.parse(res.json());
    expect(created.claim).toEqual({ place: 'UA', unedited: true, time: null });
    await drain();
    const list = ListCasesResponse.parse(
      (await req({ url: `/api/cases?slugs=${created.slug}` })).json(),
    );
    expect(list.items[0]).toMatchObject({
      slug: created.slug,
      claim: { place: 'UA', unedited: true },
      brief: { matchStatus: 'no_reference' },
    });
    const bad = await upload(
      { claimPlace: 'Kyiv' },
      { name: 'kyiv.wav', mime: 'audio/wav', data: wav },
    );
    expect(bad.statusCode).toBe(400);
    const plain = CaseDetail.parse(
      (await upload({}, { name: 'plain.wav', mime: 'audio/wav', data: wav })).json(),
    );
    expect(plain.claim).toBeNull();
  });

  it('cuts a short WAV excerpt of the stored recording', async () => {
    const res = await req({ url: `/api/cases/${slug}/excerpt?from=5&to=8` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('audio/wav');
    expect(res.rawPayload.subarray(0, 4).toString()).toBe('RIFF');
    expect((await req({ url: `/api/cases/${slug}/excerpt?from=0&to=60` })).statusCode).toBe(400);
    expect((await req({ url: `/api/cases/${slug}/excerpt?from=50&to=55` })).statusCode).toBe(400);
  });

  it('serves the whole recording as seekable AAC', async () => {
    const res = await req({ url: `/api/cases/${slug}/audio` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('audio/mp4');
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.rawPayload.subarray(4, 8).toString()).toBe('ftyp');
    const size = res.rawPayload.length;
    const part = await req({ url: `/api/cases/${slug}/audio`, headers: { range: 'bytes=0-99' } });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe(`bytes 0-99/${size}`);
    expect(part.rawPayload.length).toBe(100);
    const past = await req({
      url: `/api/cases/${slug}/audio`,
      headers: { range: `bytes=${size}-` },
    });
    expect(past.statusCode).toBe(416);
    expect((await req({ url: '/api/cases/AAAAAAAAAAAAAAAAAAAAAA/audio' })).statusCode).toBe(404);
  });

  it('rejects non-media, missing files, bad fields and oversize uploads', async () => {
    const txt = await upload(
      {},
      { name: 'notes.txt', mime: 'text/plain', data: Buffer.from('hello') },
    );
    expect(txt.statusCode).toBe(415);
    expect(ApiError.parse(txt.json()).error.code).toBe('unsupported_media');

    const missing = await upload({ title: 'x' }, null);
    expect(missing.statusCode).toBe(400);

    const badGrid = await upload({ grid: '70' }, { name: 'a.wav', mime: 'audio/wav', data: wav });
    expect(badGrid.statusCode).toBe(400);
    expect(ApiError.parse(badGrid.json()).error.code).toBe('validation_failed');

    const halfHint = await upload(
      { timeHintFrom: '2026-01-01T00:00:00Z' },
      { name: 'a.wav', mime: 'audio/wav', data: wav },
    );
    expect(halfHint.statusCode).toBe(400);

    const big = await upload(
      {},
      { name: 'big.wav', mime: 'audio/wav', data: Buffer.alloc(2_100_000) },
    );
    expect(big.statusCode).toBe(413);
    expect(ApiError.parse(big.json()).error.code).toBe('payload_too_large');

    const json = await req({
      method: 'POST',
      url: '/api/cases/upload',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(json.statusCode).toBe(415);
  });

  it('fails the case cleanly when the engine rejects the input', async () => {
    process.env.FAKE_ENF_FAIL = 'analyze_bad';
    const created = CaseDetail.parse(
      (await upload({}, { name: 'bad.wav', mime: 'audio/wav', data: wav })).json(),
    );
    await drain();
    const d = CaseDetail.parse((await req({ url: `/api/cases/${created.slug}` })).json());
    expect(d.status).toBe('failed');
    expect(d.error).toEqual({
      step: 'analyze',
      code: 'bad_input',
      message: 'fake unreadable audio',
    });
    expect(d.steps.filter((s) => s.status === 'skipped').map((s) => s.step)).toEqual([
      'match',
      'relate',
      'verdict',
      'render',
      'archive',
      'notify',
    ]);
  });

  it('continues when matching fails (non-fatal)', async () => {
    process.env.FAKE_ENF_FAIL = 'match';
    const created = CaseDetail.parse(
      (await upload({}, { name: 'm.wav', mime: 'audio/wav', data: wav })).json(),
    );
    await drain();
    const d = CaseDetail.parse((await req({ url: `/api/cases/${created.slug}` })).json());
    expect(d.status).toBe('completed');
    const match = d.steps.find((s) => s.step === 'match')!;
    expect(match.status).toBe('failed');
    expect(match.error).toMatch(
      /^Ear Witness hit an internal error while timing against grid records\. Reference [0-9a-f]{8}\.$/,
    );
    expect(JSON.stringify(d)).not.toContain('fake match failure');
    expect(d.analysis!.match.status).toBe('not_applicable');
  });

  it('hides internal failure text on the case and its steps', async () => {
    const jobs = app.get(JobsService);
    await jobs.stop();
    try {
      process.env.FAKE_ENF_FAIL = 'analyze';
      const created = CaseDetail.parse(
        (await upload({}, { name: 'i.wav', mime: 'audio/wav', data: wav })).json(),
      );
      const ctx = { attempt: 3, maxAttempts: 3, signal: new AbortController().signal };
      await app.get(PipelineService).process(created.slug, ctx);
      const d = CaseDetail.parse((await req({ url: `/api/cases/${created.slug}` })).json());
      expect(d.status).toBe('failed');
      expect(d.error).toMatchObject({ step: 'analyze', code: 'internal' });
      expect(d.error!.message).toMatch(
        /^Ear Witness hit an internal error while tracing the hum\. Reference [0-9a-f]{8}\.$/,
      );
      expect(d.steps.find((s) => s.step === 'analyze')!.error).toBe(d.error!.message);
      expect(JSON.stringify(d)).not.toContain('fake analyze failure');
    } finally {
      delete process.env.FAKE_ENF_FAIL;
      jobs.start();
      await drain();
    }
  });

  it('hides the job error text when a case gives up', async () => {
    const jobs = app.get(JobsService);
    await jobs.stop();
    try {
      const created = CaseDetail.parse(
        (await upload({}, { name: 'g.wav', mime: 'audio/wav', data: wav })).json(),
      );
      const pipeline = app.get(PipelineService) as unknown as {
        giveUp(slug: string, error: string): void;
      };
      pipeline.giveUp(created.slug, 'ENOENT: no such file /srv/data/secret.wav');
      const d = CaseDetail.parse((await req({ url: `/api/cases/${created.slug}` })).json());
      expect(d.status).toBe('failed');
      expect(d.error).toMatchObject({ step: 'fetch', code: 'retries_exhausted' });
      expect(d.error!.message).toMatch(
        /^Ear Witness hit an internal error while receiving the file\. Reference [0-9a-f]{8}\.$/,
      );
      expect(JSON.stringify(d)).not.toContain('/srv/data');
    } finally {
      jobs.start();
      await drain();
    }
  });

  it('rejects a file without audio', async () => {
    const created = CaseDetail.parse(
      (
        await upload(
          {},
          { name: 'fake.mp4', mime: 'video/mp4', data: Buffer.from('not really a video') },
        )
      ).json(),
    );
    await drain();
    const d = CaseDetail.parse((await req({ url: `/api/cases/${created.slug}` })).json());
    expect(d.status).toBe('failed');
    expect(d.error).toMatchObject({ step: 'extract', code: 'unsupported_media' });
  });

  it('accepts a browser recording in streamed WebM, which carries no duration', async () => {
    const source = synthHumWav(path.join(tempDir(), 'mic.wav'), { durationSec: 20, nominalHz: 50 });
    // Written to a pipe, as MediaRecorder does, so the container has no duration or cues.
    const webm = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      source,
      '-c:a',
      'libopus',
      '-b:a',
      '128k',
      '-f',
      'webm',
      '-',
    ]);
    const created = CaseDetail.parse(
      (
        await upload(
          {},
          { name: 'recording-2026-11-29-1412.webm', mime: 'audio/webm;codecs=opus', data: webm },
        )
      ).json(),
    );
    await drain();
    const d = CaseDetail.parse((await req({ url: `/api/cases/${created.slug}` })).json());
    expect(d.status).toBe('completed');
    expect(d.media).toMatchObject({ originalFilename: 'recording-2026-11-29-1412.webm' });
    expect(d.media!.format).toContain('webm');
    expect(d.media!.durationSec).toBeCloseTo(20, 0);
    expect(d.gridHz).toBe(50);
  });
});

describe('playlist uploads', () => {
  it('never lets ffmpeg open other files named inside an uploaded playlist', async () => {
    const source = synthHumWav(path.join(tempDir(), 'private.wav'), {
      durationSec: 20,
      nominalHz: 50,
    });
    const elsewhere = path.join(tempDir(), 'private.ts');
    execFileSync('ffmpeg', ['-v', 'error', '-i', source, '-c:a', 'aac', '-f', 'mpegts', elsewhere]);
    const playlist = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:20',
      '#EXTINF:20,',
      elsewhere,
      '#EXT-X-ENDLIST',
      '',
    ].join('\n');
    const created = CaseDetail.parse(
      (
        await upload(
          {},
          { name: 'list.m3u8', mime: 'audio/x-mpegurl', data: Buffer.from(playlist) },
        )
      ).json(),
    );
    await drain();
    const d = CaseDetail.parse((await req({ url: `/api/cases/${created.slug}` })).json());
    expect(d.status).toBe('failed');
    expect(d.error).toMatchObject({ step: 'extract', code: 'unsupported_media' });
  });
});

describe('URL cases', () => {
  it.each([
    'http://127.0.0.1/a.wav',
    'http://169.254.169.254/latest',
    'http://[::1]/a.wav',
    'http://localhost/a.wav',
    'http://10.0.0.1/x',
  ])('blocks %s', async (url) => {
    const res = await req({ method: 'POST', url: '/api/cases', payload: { url } });
    expect(res.statusCode).toBe(400);
    expect(ApiError.parse(res.json()).error.code).toBe('url_blocked');
  });

  it('validates the body', async () => {
    const res = await req({
      method: 'POST',
      url: '/api/cases',
      payload: { url: 'javascript:alert(1)' },
    });
    expect(res.statusCode).toBe(400);
    expect(ApiError.parse(res.json()).error.code).toBe('validation_failed');
  });
});

describe('admin endpoints', () => {
  it('require the admin token', async () => {
    const list = ListCasesResponse.parse(
      (
        await req({ url: '/api/cases?limit=1', headers: { authorization: `Bearer ${ADMIN}` } })
      ).json(),
    );
    const slug = list.items[0]!.slug;
    expect((await req({ method: 'DELETE', url: `/api/cases/${slug}` })).statusCode).toBe(401);
    expect(
      (
        await req({
          method: 'DELETE',
          url: `/api/cases/${slug}`,
          headers: { authorization: 'Bearer wrong' },
        })
      ).statusCode,
    ).toBe(401);
    expect((await req({ method: 'POST', url: '/api/references/sync' })).statusCode).toBe(401);
  });

  it('retry only failed cases, then re-runs from the failed step', async () => {
    process.env.FAKE_ENF_FAIL = 'analyze_bad';
    const created = CaseDetail.parse(
      (await upload({}, { name: 'r.wav', mime: 'audio/wav', data: wav })).json(),
    );
    await drain();
    delete process.env.FAKE_ENF_FAIL;
    const auth = { authorization: `Bearer ${ADMIN}` };
    const res = await req({
      method: 'POST',
      url: `/api/cases/${created.slug}/retry`,
      headers: auth,
    });
    expect(res.statusCode).toBe(202);
    expect(CaseDetail.parse(res.json()).status).toBe('queued');
    await drain();
    const d = CaseDetail.parse((await req({ url: `/api/cases/${created.slug}` })).json());
    expect(d.status).toBe('completed');
    expect(d.error).toBeNull();
    expect(
      (await req({ method: 'POST', url: `/api/cases/${created.slug}/retry`, headers: auth }))
        .statusCode,
    ).toBe(409);
  });

  it('deletes a case and its files', async () => {
    const created = CaseDetail.parse(
      (await upload({}, { name: 'd.wav', mime: 'audio/wav', data: wav })).json(),
    );
    await drain();
    const auth = { authorization: `Bearer ${ADMIN}` };
    expect(
      (await req({ method: 'DELETE', url: `/api/cases/${created.slug}`, headers: auth }))
        .statusCode,
    ).toBe(204);
    expect((await req({ url: `/api/cases/${created.slug}` })).statusCode).toBe(404);
    expect(
      (await req({ method: 'DELETE', url: `/api/cases/${created.slug}`, headers: auth }))
        .statusCode,
    ).toBe(404);
  });

  it('deleting a running case stops its engine and leaves no files behind', async () => {
    process.env.FAKE_ENF_DELAY_MS = '20000';
    try {
      const created = CaseDetail.parse(
        (await upload({}, { name: 'busy.wav', mime: 'audio/wav', data: wav })).json(),
      );
      const deadline = Date.now() + 15_000;
      for (;;) {
        const d = CaseDetail.parse((await req({ url: `/api/cases/${created.slug}` })).json());
        if (d.steps.find((s) => s.step === 'analyze')?.status === 'running') break;
        if (Date.now() > deadline) throw new Error('analysis never started');
        await new Promise((r) => setTimeout(r, 50));
      }
      const started = Date.now();
      const auth = { authorization: `Bearer ${ADMIN}` };
      expect(
        (await req({ method: 'DELETE', url: `/api/cases/${created.slug}`, headers: auth }))
          .statusCode,
      ).toBe(204);
      await drain();
      expect(Date.now() - started).toBeLessThan(8_000);
      expect(existsSync(path.join(config.casesDir, created.slug))).toBe(false);
    } finally {
      delete process.env.FAKE_ENF_DELAY_MS;
    }
  });

  it('rejects malformed slugs', async () => {
    expect((await req({ url: '/api/cases/short' })).statusCode).toBe(400);
  });
});
