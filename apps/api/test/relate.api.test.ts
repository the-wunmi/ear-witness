import { readFileSync } from 'node:fs';
import path from 'node:path';
import { CaseDetail, PublicConfig } from '@ear-witness/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { CasesRepository } from '../src/cases/cases.repository';
import { PineconeService } from '../src/connectors/pinecone.service';
import { JobsService } from '../src/jobs/jobs.service';
import { multipartBody, synthHumWav, tempDir, testConfig } from './helpers';
import { fakePinecone } from './pinecone-fake';

/** Five minutes of hum; the fake engine turns it into a five-minute trace. */
const wav = readFileSync(
  synthHumWav(path.join(tempDir(), 'five-minutes.wav'), {
    durationSec: 320,
    nominalHz: 50,
    sampleRate: 1000,
  }),
);

let app: NestFastifyApplication;

beforeEach(async () => {
  app = await createApp(
    testConfig({ PINECONE_ENABLED: 'true', GATEWAY_MODE: 'direct', PINECONE_TOKEN: 'pc-key' }),
  );
  app.get(PineconeService).pollMs = 0;
});

afterEach(async () => {
  await app.close();
  vi.unstubAllGlobals();
});

async function uploadAndRun(title: string): Promise<CaseDetail> {
  const http = app.getHttpAdapter().getInstance();
  const { body, contentType } = multipartBody(
    { title },
    { name: `${title}.wav`, mime: 'audio/wav', data: wav },
  );
  const res = await http.inject({
    method: 'POST',
    url: '/api/cases/upload',
    headers: { 'content-type': contentType },
    payload: body,
  });
  expect(res.statusCode).toBe(201);
  const slug = CaseDetail.parse(res.json()).slug;
  await app.get(JobsService).drain(60_000);
  return CaseDetail.parse((await http.inject({ url: `/api/cases/${slug}` })).json());
}

describe('relate step in the pipeline', () => {
  it('stores the second upload of a recording as related to the first and shows it in the case', async () => {
    fakePinecone();
    const config = PublicConfig.parse(
      (await app.getHttpAdapter().getInstance().inject({ url: '/api/config' })).json(),
    );
    expect(config.connectors.pinecone).toBe(true);

    const first = await uploadAndRun('first');
    expect(first.status).toBe('completed');
    expect(first.related).toEqual([]);
    expect(first.steps.find((s) => s.step === 'relate')).toMatchObject({
      status: 'succeeded',
      detail: expect.stringMatching(/no earlier case shares this hum/),
    });

    const second = await uploadAndRun('second');
    expect(second.status).toBe('completed');
    expect(second.related).toHaveLength(1);
    expect(second.related![0]).toMatchObject({
      createdAt: first.createdAt,
      offsetSec: 0,
      windows: expect.any(Number),
    });
    expect(second.related![0]!.similarity).toBeGreaterThan(0.99);
    // The relation names no report: links are the only access control.
    expect(JSON.stringify(second.related)).not.toContain(first.slug);
    expect(second.related![0]).not.toHaveProperty('title');
    expect(second.steps.find((s) => s.step === 'relate')!.detail).toMatch(
      /1 earlier case shares hum with this one/,
    );
    const evidence = second.artifacts.find((a) => a.kind === 'evidence_json')!;
    const stored = (await app.getHttpAdapter().getInstance().inject({ url: evidence.url })).json();
    expect(CaseDetail.parse(stored).related).toEqual(second.related);
  });

  it('removes the relation when the earlier case is deleted', async () => {
    fakePinecone();
    const first = await uploadAndRun('first');
    const second = await uploadAndRun('second');
    expect(second.related).toHaveLength(1);
    const http = app.getHttpAdapter().getInstance();
    app.get(CasesRepository).delete(first.slug);
    const after = CaseDetail.parse(
      (await http.inject({ url: `/api/cases/${second.slug}` })).json(),
    );
    expect(after.related).toEqual([]);
  });

  it('carries on without the comparison when Pinecone fails', async () => {
    fakePinecone({
      override: (c) =>
        c.path === '/query' ? new Response('upstream trouble', { status: 500 }) : null,
    });
    const d = await uploadAndRun('unlucky');
    expect(d.status).toBe('completed');
    expect(d.steps.find((s) => s.step === 'relate')).toMatchObject({
      status: 'failed',
      detail: 'Continued without this step',
    });
    expect(d.steps.find((s) => s.step === 'verdict')!.status).toBe('succeeded');
    expect(d.related).toEqual([]);
  });
});
