import dns from 'node:dns';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { CaseDetail } from '@ear-witness/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { synthHumWav, tempDir, testConfig } from './helpers';
import type * as Guard from '../src/media/url-guard';
import { createApp } from '../src/app';
import { JobsService } from '../src/jobs/jobs.service';

// Local servers live on 127.0.0.1, which the SSRF guard blocks by design; the address checks
// are lifted for this file only so the fetch paths (direct, web page, Apify) can be exercised.
vi.mock('../src/media/url-guard', async (importOriginal) => {
  const orig = await importOriginal<typeof Guard>();
  return {
    ...orig,
    assertFetchableUrl: (raw: string) => new URL(raw),
    assertPublicHost: async () => ['127.0.0.1'],
    guardedLookup: dns.lookup,
  };
});

let media: http.Server;
let base: string;
const apifyCalls: Array<{ url: string; auth: string | undefined; body: string }> = [];
const wav = readFileSync(
  synthHumWav(path.join(tempDir(), 'hum.wav'), { durationSec: 12, nominalHz: 50 }),
);

const apps: NestFastifyApplication[] = [];

async function makeApp(overrides: Record<string, string>) {
  const app = await createApp(testConfig(overrides));
  apps.push(app);
  const inject = (o: { method?: 'GET' | 'POST'; url: string; payload?: object }) =>
    app
      .getHttpAdapter()
      .getInstance()
      .inject({ method: o.method ?? 'GET', url: o.url, payload: o.payload });
  const run = async (url: string) => {
    const created = CaseDetail.parse(
      (await inject({ method: 'POST', url: '/api/cases', payload: { url } })).json(),
    );
    await app.get(JobsService).drain(30_000);
    return CaseDetail.parse((await inject({ url: `/api/cases/${created.slug}` })).json());
  };
  return { app, run };
}

beforeAll(async () => {
  media = http.createServer((req, res) => {
    if (req.url === '/clip.wav') {
      res.writeHead(200, { 'content-type': 'audio/wav' }).end(wav);
    } else if (req.url === '/watch?v=1') {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<html>video page</html>');
    } else if (req.url?.startsWith('/v2/acts/')) {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        apifyCalls.push({ url: req.url!, auth: req.headers.authorization, body });
        res
          .writeHead(201, { 'content-type': 'application/json' })
          .end(JSON.stringify([{ title: 'x', downloadUrl: `${base}/clip.wav` }]));
      });
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((r) => media.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(media.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await Promise.all(apps.map((a) => a.close()));
  media.closeAllConnections();
  media.close();
});

describe('URL cases', () => {
  it('downloads a direct media URL and completes', async () => {
    const d = await (await makeApp({})).run(`${base}/clip.wav`);
    expect(d.status).toBe('completed');
    expect(d.media).toMatchObject({ fetchedVia: 'direct', originalFilename: 'clip.wav' });
    expect(d.steps[0]!.detail).toMatch(/from the link/);
    expect(d.title).toBe('127.0.0.1 · clip.wav');
  });

  it('explains web pages when Apify is not enabled', async () => {
    const d = await (await makeApp({})).run(`${base}/watch?v=1`);
    expect(d.status).toBe('failed');
    expect(d.error).toMatchObject({ step: 'fetch', code: 'unsupported_url' });
    expect(d.error!.message).toMatch(/opens a web page/);
    expect(d.error!.message).toMatch(/Download the recording and upload it/);
    expect(d.error!.message).not.toMatch(/Apify/);
  });

  it('resolves web pages through Apify when enabled', async () => {
    const made = await makeApp({
      GATEWAY_MODE: 'direct',
      APIFY_ENABLED: 'true',
      APIFY_TOKEN: 'apify-test-token',
      APIFY_BASE_URL: base,
      APIFY_ACTOR_ID: 'someone~video-downloader',
    });
    const d = await made.run(`${base}/watch?v=1`);
    expect(d.status).toBe('completed');
    expect(d.media!.fetchedVia).toBe('apify');
    expect(apifyCalls).toHaveLength(1);
    expect(apifyCalls[0]!.url).toMatch(
      /^\/v2\/acts\/someone~video-downloader\/run-sync-get-dataset-items\?timeout=\d+/,
    );
    expect(apifyCalls[0]!.auth).toBe('Bearer apify-test-token');
    expect(JSON.parse(apifyCalls[0]!.body)).toEqual({ url: `${base}/watch?v=1` });
  });
});
