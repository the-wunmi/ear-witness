#!/usr/bin/env node
// Stand-in for the Python `enf` CLI in API unit tests: honours the CLI contract
// (JSON on stdout, files in --out) with fixed numbers. FAKE_ENF_DELAY_MS slows analyze,
// FAKE_ENF_FAIL=analyze|analyze_bad|match makes that command fail with an EngineError.
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';

const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const [cmd, ...rest] = process.argv.slice(2);
const opt = (name) => {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : undefined;
};
const out = (obj, code = 0) => {
  process.stdout.write(JSON.stringify(obj));
  process.exit(code);
};
const fail = (code, message, exit) =>
  out({ schemaVersion: 1, kind: 'error', error: { code, message } }, exit);

const notApplicable = (reason, nominalHz) => ({
  status: 'not_applicable',
  reason,
  nominalHz,
  searched: [],
  candidates: [],
  overlay: null,
  segments: [],
});

if (cmd === 'version') out({ version: '0.0.0-fake' });

if (cmd === 'analyze') {
  const wav = rest[0];
  const dir = opt('--out');
  const grid = opt('--grid') ?? 'auto';
  if (process.env.FAKE_ENF_FAIL === 'analyze') fail('internal', 'fake analyze failure', 1);
  if (process.env.FAKE_ENF_FAIL === 'analyze_bad') fail('bad_input', 'fake unreadable audio', 2);
  const delay = Number(process.env.FAKE_ENF_DELAY_MS ?? 0);
  if (delay > 0) await new Promise((r) => setTimeout(r, delay));
  const bytes = readFileSync(wav).length;
  const sampleRate = 1000;
  const samples = Math.max(0, (bytes - 44) / 2);
  const durationSec = samples / sampleRate;
  const n = Math.max(1, Math.floor(durationSec) - 7);
  const times = Array.from({ length: n }, (_, i) => 4 + i);
  const freq = times.map((t) => 50 + 0.01 * Math.sin(t / 10));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'spectrogram.png'), PNG_1x1);
  writeFileSync(path.join(dir, 'enf_curve.png'), PNG_1x1);
  const harmonics = (f0, snr) =>
    [1, 2, 3, 4].map((k) => ({ harmonic: k, freqHz: f0 * k, snrDb: snr - k }));
  const result = {
    schemaVersion: 1,
    kind: 'analyze',
    engineVersion: '0.0.0-fake',
    input: { file: path.basename(wav), sampleRate, durationSec, samples },
    params: { frameSec: 8, hopSec: 1, gridRequested: grid, harmonics: [1, 2, 3, 4] },
    grid: {
      nominalHz: 50,
      requested: grid,
      confidence: 0.97,
      candidates: [
        { nominalHz: 50, combinedSnrDb: 24.5, harmonics: harmonics(50, 25) },
        { nominalHz: 60, combinedSnrDb: 1.2, harmonics: harmonics(60, 2) },
      ],
      dominantHarmonic: 1,
    },
    enf: {
      detected: true,
      noEnfReason: null,
      nominalHz: 50,
      harmonicsUsed: [1, 2],
      frameSec: 8,
      hopSec: 1,
      timesSec: times,
      freqHz: freq,
      snrDb: times.map(() => 20),
      stats: {
        meanHz: 50,
        stdHz: 0.007,
        minHz: 49.99,
        maxHz: 50.01,
        medianSnrDb: 20,
        validFrameRatio: 1,
      },
    },
    quality: {
      rating: 'good',
      score: 0.9,
      medianSnrDb: 20,
      validFrameRatio: 1,
      durationSec,
      frameErrorHz: 0.001,
      warnings: [],
    },
    edits: {
      status: 'suspected_edits',
      discontinuities: [
        {
          timeSec: 5,
          kind: 'frequency_jump',
          magnitudeHz: 0.03,
          phaseJumpRad: null,
          gapSec: null,
          zScore: 9.1,
          confidence: 0.86,
        },
      ],
      segments: [
        { startSec: 0, endSec: 5, meanHz: 50 },
        { startSec: 5, endSec: durationSec, meanHz: 50.02 },
      ],
    },
    match: notApplicable('not_requested', 50),
    artifacts: [
      { kind: 'spectrogram', file: 'spectrogram.png', mime: 'image/png', width: 1, height: 1 },
      { kind: 'enf_curve', file: 'enf_curve.png', mime: 'image/png', width: 1, height: 1 },
    ],
    timingMs: 12,
  };
  writeFileSync(path.join(dir, 'analysis.json'), JSON.stringify(result));
  out(result);
}

if (cmd === 'match') {
  const dir = opt('--out');
  if (process.env.FAKE_ENF_FAIL === 'match') fail('refs_invalid', 'fake match failure', 1);
  const result = {
    schemaVersion: 1,
    kind: 'match',
    engineVersion: '0.0.0-fake',
    match: {
      status: 'no_reference',
      reason: 'no_reference_for_grid',
      nominalHz: 50,
      searched: [],
      candidates: [],
      overlay: null,
      segments: [],
    },
    artifacts: [],
    timingMs: 3,
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'match.json'), JSON.stringify(result));
  out(result);
}

fail('bad_input', `unknown command ${cmd}`, 2);
