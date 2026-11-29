import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { CaseDetail } from '@ear-witness/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config/config';
import { PineconeService } from '../src/connectors/pinecone.service';
import { JobsService } from '../src/jobs/jobs.service';
import { multipartBody, tempDir, testConfig, wavFromReference } from './helpers';
import { fakePinecone, gbDay } from './pinecone-fake';

const REAL_ENF = loadConfig({}).enfBin;
const H13_20 = 13 * 3600 + 20 * 60;

describe.skipIf(!existsSync(REAL_ENF))('heard before, with the real engine', () => {
  let app: NestFastifyApplication;
  const dir = tempDir('ew-relate-');

  beforeAll(async () => {
    app = await createApp(
      testConfig({
        ENF_BIN: REAL_ENF,
        PINECONE_ENABLED: 'true',
        GATEWAY_MODE: 'direct',
        PINECONE_TOKEN: 'pc-key',
      }),
    );
    app.get(PineconeService).pollMs = 0;
    fakePinecone();
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllGlobals();
  });

  async function run(name: string, startSec: number, durationSec: number, seed: number) {
    const file = wavFromReference(
      path.join(dir, `${name}.wav`),
      gbDay(),
      [{ startSec, durationSec }],
      seed,
    );
    const { body, contentType } = multipartBody(
      { title: name },
      { name: `${name}.wav`, mime: 'audio/wav', data: readFileSync(file) },
    );
    const http = app.getHttpAdapter().getInstance();
    const res = await http.inject({
      method: 'POST',
      url: '/api/cases/upload',
      headers: { 'content-type': contentType },
      payload: body,
    });
    const slug = CaseDetail.parse(res.json()).slug;
    await app.get(JobsService).drain(300_000);
    return CaseDetail.parse((await http.inject({ url: `/api/cases/${slug}` })).json());
  }

  it('links two recordings of the same afternoon and leaves another hour alone', async () => {
    const a = await run('phone-a', H13_20, 600, 21);
    const elsewhere = await run('other-hour', 9 * 3600, 600, 23);
    const b = await run('phone-b', H13_20 + 190, 420, 22);
    expect(a.related).toEqual([]);
    expect(elsewhere.related).toEqual([]);
    expect(b.related).toHaveLength(1);
    const r = b.related![0]!;
    expect(r.createdAt).toBe(a.createdAt);
    expect(Math.abs(r.offsetSec - 190)).toBeLessThanOrEqual(2);
    expect(r.similarity).toBeGreaterThan(0.9);
  });
});
