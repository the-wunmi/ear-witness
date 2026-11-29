import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  AnalyzeResult,
  CaseDetail,
  checkClaim,
  HealthResponse,
  ListCasesResponse,
  ReferenceSeries,
  ReferencesResponse,
  SseEndEvent,
} from '@ear-witness/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/config';
import { runProcess } from '../src/common/process';
import { readRefDay, tempDir, wavFromReference } from './helpers';
import { freePort, killServers, MAIN, startServer, waitHealthy } from './server';

const defaults = loadConfig({});
const ready = existsSync(MAIN) && existsSync(defaults.enfBin) && existsSync(defaults.gridrefsBin);
const haveWeb = existsSync(path.join(defaults.webDist, 'index.html'));

interface SseMessage {
  event: string;
  data: string;
}

/** Reads a server-sent event stream until the server closes it. */
async function readSse(url: string, timeoutMs: number): Promise<SseMessage[]> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
  const decoder = new TextDecoder();
  const messages: SseMessage[] = [];
  let buf = '';
  for await (const chunk of res.body!) {
    buf += decoder.decode(chunk as Uint8Array, { stream: true });
    let cut: number;
    while ((cut = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, cut);
      buf = buf.slice(cut + 2);
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (event && data !== undefined) messages.push({ event, data });
    }
  }
  return messages;
}

/**
 * The demo case, run over real HTTP against the built server, the real ENF engine and the real
 * GB reference day: 7 minutes of audio recorded from 13:20:00 UTC, then 5 minutes from 13:29:00,
 * joined so that two minutes are missing at 7:00.
 */
describe.skipIf(!ready)('demo case over HTTP (built server, real engine, real reference)', () => {
  const dataDir = tempDir('ew-http-');
  const refsDir = path.join(dataDir, 'refs');
  let base = '';
  let day = '';
  let wav = '';

  beforeAll(async () => {
    const install = await runProcess(
      defaults.gridrefsBin,
      ['--refs-dir', refsDir, 'install-sample'],
      { timeoutMs: 60_000 },
    );
    expect(install.code).toBe(0);
    const index = JSON.parse(readFileSync(path.join(refsDir, 'gb_neso', 'index.json'), 'utf8')) as {
      days: Array<{ date: string; file: string }>;
    };
    day = index.days[0]!.date;
    const ref = readRefDay(path.join(refsDir, 'gb_neso', index.days[0]!.file));
    wav = wavFromReference(path.join(dataDir, 'demo-spliced.wav'), ref, [
      { startSec: 13 * 3600 + 20 * 60, durationSec: 420 },
      { startSec: 13 * 3600 + 29 * 60, durationSec: 300 },
    ]);

    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    startServer({
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      REF_SYNC_INTERVAL_MIN: '0',
      GATEWAY_MODE: 'off',
    });
    await waitHealthy(base);
  });

  afterAll(killServers);

  it('reports a healthy station with the sample reference loaded', async () => {
    const health = HealthResponse.parse(await (await fetch(`${base}/api/health`)).json());
    expect(health.checks).toMatchObject({ db: true, engine: true, ffmpeg: true });
    const refs = ReferencesResponse.parse(await (await fetch(`${base}/api/references`)).json());
    const gb = refs.sources.find((s) => s.source === 'gb_neso')!;
    expect(gb).toMatchObject({ nominalHz: 50, days: 1, status: 'ok' });
  });

  it.skipIf(!haveWeb)('serves the web app and its deep links from the same origin', async () => {
    for (const p of ['/', '/cases', '/cases/AAAAAAAAAAAAAAAAAAAAAA']) {
      const res = await fetch(`${base}${p}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/text\/html/);
      expect(await res.text()).toContain('<div id="root">');
    }
  });

  it('uploads the spliced demo, streams progress, and produces the right evidence card', async () => {
    const form = new FormData();
    form.append('title', 'Demo: two minutes cut at 7:00');
    form.append('claimPlace', 'GB');
    form.append('claimUnedited', 'true');
    form.append('file', new Blob([readFileSync(wav)], { type: 'audio/wav' }), 'demo.wav');
    const createdRes = await fetch(`${base}/api/cases/upload`, { method: 'POST', body: form });
    expect(createdRes.status).toBe(201);
    const created = CaseDetail.parse(await createdRes.json());
    expect(created.slug).toMatch(/^[A-Za-z0-9]{22}$/);

    const messages = await readSse(`${base}/api/cases/${created.slug}/events`, 180_000);
    const snapshots = messages
      .filter((m) => m.event === 'case')
      .map((m) => CaseDetail.parse(JSON.parse(m.data)));
    const end = messages.find((m) => m.event === 'end');
    expect(end && SseEndEvent.parse(JSON.parse(end.data)).status).toBe('completed');
    expect(snapshots.at(-1)!.status).toBe('completed');

    const d = CaseDetail.parse(await (await fetch(`${base}/api/cases/${created.slug}`)).json());
    expect(d.status).toBe('completed');
    expect(Object.fromEntries(d.steps.map((s) => [s.step, s.status]))).toEqual({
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
    expect(d.media).toMatchObject({ originalFilename: 'demo.wav' });
    expect(d.media!.durationSec).toBeCloseTo(720, 0);

    // Grid.
    const a = d.analysis!;
    expect(d.gridHz).toBe(50);
    expect(a.grid.confidence).toBeGreaterThanOrEqual(0.95);
    expect(d.enfDetected).toBe(true);

    // Edits: one splice at 7:00.
    expect(a.edits.status).toBe('suspected_edits');
    const near = a.edits.discontinuities.filter((x) => Math.abs(x.timeSec - 420) <= 2);
    expect(near.length).toBe(1);
    expect(a.edits.discontinuities.length).toBe(1);

    // Time: each piece placed to the second, and the cut measured from the reference.
    const at = (sec: number) => Date.parse(`${day}T00:00:00Z`) + sec * 1000;
    const firstFrame = a.enf.timesSec[0]!;
    const [p1, p2] = a.match.segments;
    expect(a.match.segments).toHaveLength(2);
    expect(p1!.status).toBe('matched');
    expect(
      Math.abs(Date.parse(p1!.candidate!.startUtc) - at(13 * 3600 + 20 * 60 + firstFrame)),
    ).toBeLessThanOrEqual(1000);
    expect(p2!.status).toBe('matched');
    const p2First = a.enf.timesSec.find((t) => t - a.enf.frameSec / 2 >= p2!.startSec)!;
    expect(
      Math.abs(Date.parse(p2!.candidate!.startUtc) - at(13 * 3600 + 29 * 60 + (p2First - 420))),
    ).toBeLessThanOrEqual(1000);
    expect(Math.abs(p2!.shiftSec! - 120)).toBeLessThanOrEqual(1);
    expect(a.match.candidates[0]!.source).toBe('gb_neso');

    // Verdict: template wording that states the measured cut and keeps the caveats.
    const v = d.verdict!;
    expect(v.source).toBe('template');
    expect(v.headline).toContain('50 Hz hum');
    expect(v.headline).toContain('Break at 7:00; about 2 min missing if the time match holds.');
    expect(v.summary).toContain('so about 2 min is missing, if these matches are right');
    expect(v.findings.find((f) => f.topic === 'edits')!.confidence).toBe('high');
    expect(v.caveats.some((c) => c.includes('not proof'))).toBe(true);

    // Evidence card files.
    expect(d.artifacts.map((x) => x.kind).sort()).toEqual(
      ['analysis_json', 'enf_curve', 'evidence_json', 'match_overlay', 'spectrogram'].sort(),
    );
    for (const art of d.artifacts) {
      const res = await fetch(`${base}${art.url}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain(art.mime);
      const body = Buffer.from(await res.arrayBuffer());
      expect(body.length).toBe(art.sizeBytes);
      if (art.mime === 'image/png') expect(body.subarray(1, 4).toString()).toBe('PNG');
    }
    const raw = await fetch(`${base}/api/cases/${d.slug}/analysis.json`);
    expect(raw.status).toBe(200);
    expect(AnalyzeResult.parse(await raw.json()).match.segments).toHaveLength(2);

    expect((await fetch(`${base}/api/cases`)).status).toBe(401);
    const list = ListCasesResponse.parse(
      await (await fetch(`${base}/api/cases?slugs=${d.slug}`)).json(),
    );
    expect(list.items.map((c) => c.slug)).toEqual([d.slug]);
    expect(list.items[0]!.brief!.shiftsSec).toHaveLength(1);

    // Claim: entered at intake, checked part by part against the findings.
    expect(d.claim).toEqual({ place: 'GB', unedited: true, time: null });
    expect(d.brief).toMatchObject({ editsStatus: 'suspected_edits', matchStatus: 'matched' });
    expect(
      Math.abs(Date.parse(d.brief!.recordingStartUtc!) - at(13 * 3600 + 20 * 60)),
    ).toBeLessThanOrEqual(1000);
    expect(Math.abs(d.brief!.missingSec! - 120)).toBeLessThanOrEqual(1);
    const parts = checkClaim(d.claim, d.gridHz, d.enfDetected, d.brief);
    expect(parts.map((p) => [p.part, p.verdict])).toEqual([
      ['place', 'consistent'],
      ['unedited', 'contradicts'],
    ]);

    // Listening to the join, and reading the reference around both pieces.
    const clip = await fetch(`${base}/api/cases/${d.slug}/excerpt?from=415&to=425`);
    expect(clip.status).toBe(200);
    expect(clip.headers.get('content-type')).toBe('audio/wav');
    expect(
      Buffer.from(await clip.arrayBuffer())
        .subarray(0, 4)
        .toString(),
    ).toBe('RIFF');
    const series = ReferenceSeries.parse(
      await (
        await fetch(
          `${base}/api/references/gb_neso/series?from=${day}T13:18:00Z&to=${day}T13:36:00Z`,
        )
      ).json(),
    );
    expect(series.values).toHaveLength(18 * 60);
    expect(series.values.every((v) => v === null || Math.abs(v - 50) < 0.5)).toBe(true);
    expect(series.days).toHaveLength(1);
  });
});
