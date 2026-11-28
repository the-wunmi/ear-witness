import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CaseDetail, ReferencesResponse } from '@ear-witness/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config/config';
import { runProcess } from '../src/common/process';
import { JobsService } from '../src/jobs/jobs.service';
import { ReferencesService } from '../src/references/references.service';
import { multipartBody, synthHumWav, tempDir, testConfig } from './helpers';

const REAL_ENF = loadConfig({}).enfBin;
const REAL_GRIDREFS = loadConfig({}).gridrefsBin;
const haveEngine = existsSync(REAL_ENF);
const haveRefs = haveEngine && existsSync(REAL_GRIDREFS);

describe.skipIf(!haveEngine)(`end to end with the real engine (${REAL_ENF})`, () => {
  let app: NestFastifyApplication;
  const dir = tempDir('ew-e2e-');
  const config = testConfig({ ENF_BIN: REAL_ENF, GRIDREFS_BIN: REAL_GRIDREFS });

  beforeAll(async () => {
    app = await createApp(config);
  });

  afterAll(async () => {
    await app.close();
  });

  async function runUpload(
    file: string,
    mime: string,
    fields: Record<string, string> = {},
  ): Promise<CaseDetail> {
    const { body, contentType } = multipartBody(
      { title: path.basename(file), ...fields },
      { name: path.basename(file), mime, data: readFileSync(file) },
    );
    const http = app.getHttpAdapter().getInstance();
    const res = await http.inject({
      method: 'POST',
      url: '/api/cases/upload',
      headers: { 'content-type': contentType },
      payload: body,
    });
    expect(res.statusCode).toBe(201);
    const slug = CaseDetail.parse(res.json()).slug;
    await app.get(JobsService).drain(300_000);
    return CaseDetail.parse((await http.inject({ url: `/api/cases/${slug}` })).json());
  }

  it('finds a 50 Hz grid and an ENF trace in a hum recording', async () => {
    const d = await runUpload(
      synthHumWav(path.join(dir, 'hum50.wav'), { durationSec: 90, nominalHz: 50 }),
      'audio/wav',
    );
    expect(d.status).toBe('completed');
    expect(d.gridHz).toBe(50);
    expect(d.enfDetected).toBe(true);
    expect(d.analysis!.enf.stats!.meanHz).toBeCloseTo(50, 1);
    expect(d.analysis!.edits.status).toBe('no_edits_found');
    expect(d.artifacts.map((a) => a.kind)).toEqual(
      expect.arrayContaining(['spectrogram', 'enf_curve', 'analysis_json', 'evidence_json']),
    );
    expect(d.verdict!.source).toBe('template');
  });

  it('finds a 60 Hz grid inside an MP4 container', async () => {
    const wav = synthHumWav(path.join(dir, 'hum60.wav'), {
      durationSec: 60,
      nominalHz: 60,
      seed: 3,
    });
    const mp4 = path.join(dir, 'hum60.mp4');
    const enc = await runProcess(
      'ffmpeg',
      [
        '-nostdin',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=64x64:d=60',
        '-i',
        wav,
        '-shortest',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        mp4,
      ],
      { timeoutMs: 120_000 },
    );
    expect(enc.code).toBe(0);
    const d = await runUpload(mp4, 'video/mp4');
    expect(d.status).toBe('completed');
    expect(d.gridHz).toBe(60);
    expect(d.media!.format).toMatch(/mp4/);
  });

  it('reports "No ENF detected" for pure noise', async () => {
    const d = await runUpload(
      synthHumWav(path.join(dir, 'noise.wav'), {
        durationSec: 60,
        nominalHz: null,
        noiseAmplitude: 0.1,
      }),
      'audio/wav',
    );
    expect(d.status).toBe('completed');
    expect(d.enfDetected).toBe(false);
    expect(d.analysis!.edits.status).toBe('not_assessed');
    expect(d.analysis!.match.status).toBe('not_applicable');
    expect(d.steps.find((s) => s.step === 'match')!.status).toBe('skipped');
    expect(d.headline).toMatch(/No ENF detected/);
  });

  it('marks a splice within 2 s', async () => {
    const d = await runUpload(
      synthHumWav(path.join(dir, 'spliced.wav'), {
        durationSec: 90,
        nominalHz: 50,
        splice: { atSec: 45, offsetHz: 0.06, phaseRad: 2 },
      }),
      'audio/wav',
    );
    expect(d.status).toBe('completed');
    expect(d.analysis!.edits.status).toBe('suspected_edits');
    const near = d.analysis!.edits.discontinuities.filter((x) => Math.abs(x.timeSec - 45) <= 2);
    expect(near.length).toBeGreaterThan(0);
  });

  it.skipIf(!haveRefs)(
    'ranks the true UTC second first for a clip cut from the sample reference',
    async () => {
      const refsDir = config.refsDir;
      const install = await runProcess(REAL_GRIDREFS, ['--refs-dir', refsDir, 'install-sample'], {
        timeoutMs: 60_000,
      });
      expect(install.code).toBe(0);
      await app.get(ReferencesService).refresh();
      const refs = ReferencesResponse.parse(app.get(ReferencesService).response());
      const sample = refs.sources.find((s) => s.days > 0)!;
      expect(sample).toBeDefined();

      const indexJson = JSON.parse(
        readFileSync(path.join(refsDir, sample.source, 'index.json'), 'utf8'),
      ) as {
        days: Array<{ date: string; file: string }>;
      };
      const day = indexJson.days[0]!;
      const raw = readFileSync(path.join(refsDir, sample.source, day.file));
      const ref = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
      const startSec = 13 * 3600 + 20 * 60;
      const durationSec = 300;
      const clip = Array.from(ref.subarray(startSec, startSec + durationSec + 1));
      expect(clip.every((v) => Number.isFinite(v))).toBe(true);

      const sr = 2000;
      const n = durationSec * sr;
      const pcm = Buffer.alloc(n * 2);
      let phase = 0;
      let seed = 11;
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        const k = Math.floor(t);
        const f = clip[k]! + (clip[k + 1]! - clip[k]!) * (t - k);
        phase += (2 * Math.PI * f) / sr;
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const v =
          0.05 * (Math.sin(phase) + 0.4 * Math.sin(2 * phase)) + 0.01 * (seed / 2 ** 31 - 1);
        pcm.writeInt16LE(Math.round(v * 32767), i * 2);
      }
      const header = Buffer.alloc(44);
      header.write('RIFF', 0);
      header.writeUInt32LE(36 + pcm.length, 4);
      header.write('WAVEfmt ', 8);
      header.writeUInt32LE(16, 16);
      header.writeUInt16LE(1, 20);
      header.writeUInt16LE(1, 22);
      header.writeUInt32LE(sr, 24);
      header.writeUInt32LE(sr * 2, 28);
      header.writeUInt16LE(2, 32);
      header.writeUInt16LE(16, 34);
      header.write('data', 36);
      header.writeUInt32LE(pcm.length, 40);
      const file = path.join(dir, 'from-reference.wav');
      writeFileSync(file, Buffer.concat([header, pcm]));

      const d = await runUpload(file, 'audio/wav', {
        timeHintFrom: `${day.date}T00:00:00Z`,
        timeHintTo: `${day.date}T23:59:59Z`,
      });
      expect(d.status).toBe('completed');
      const match = d.analysis!.match;
      expect(['matched', 'inconclusive']).toContain(match.status);
      expect(match.searched.map((x) => x.source)).toContain(sample.source);
      const best = match.candidates[0]!;
      const expected =
        Date.parse(`${day.date}T00:00:00Z`) + (startSec + d.analysis!.enf.timesSec[0]!) * 1000;
      expect(Math.abs(Date.parse(best.startUtc) - expected)).toBeLessThanOrEqual(1000);
      expect(d.artifacts.map((a) => a.kind)).toContain('match_overlay');
      expect(d.verdict!.findings.find((f) => f.topic === 'time')!.confidence).not.toBe('none');
    },
  );
});
