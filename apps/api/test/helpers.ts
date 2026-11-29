import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type AppConfig, loadConfig } from '../src/config/config';

export const FAKE_ENF = path.join(__dirname, 'fixtures', 'fake-enf.mjs');

export function tempDir(prefix = 'ew-test-'): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

export function testConfig(overrides: Record<string, string> = {}): AppConfig {
  const dataDir = tempDir();
  return loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATA_DIR: dataDir,
    ENF_BIN: FAKE_ENF,
    GRIDREFS_BIN: path.join(dataDir, 'no-gridrefs'),
    REF_SYNC_INTERVAL_MIN: '0',
    GATEWAY_MODE: 'off',
    SPRITE_API_SOCKET: path.join(dataDir, 'no-sprite.sock'),
    JOB_LEASE_SEC: '30',
    ...overrides,
  });
}

/** Deterministic pseudo-random noise in [-1, 1). */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 31 - 1;
  };
}

export interface HumOptions {
  durationSec: number;
  /** Shift the ENF by this many Hz and jump the phase from this time on, like a splice. */
  splice?: { atSec: number; offsetHz: number; phaseRad: number };
  sampleRate?: number;
  nominalHz?: 50 | 60 | null;
  humAmplitude?: number;
  noiseAmplitude?: number;
  seed?: number;
}

/** Mono 16-bit PCM WAV: a mains hum (wandering ENF plus harmonics) buried in noise. */
export function synthHumWav(file: string, o: HumOptions): string {
  const sr = o.sampleRate ?? 8000;
  const n = Math.round(o.durationSec * sr);
  const rand = lcg(o.seed ?? 7);
  const out = new Float64Array(n);
  const hum = o.humAmplitude ?? 0.05;
  const noise = o.noiseAmplitude ?? 0.02;
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let v = noise * rand();
    if (o.nominalHz) {
      const spliced = o.splice !== undefined && t >= o.splice.atSec;
      const f =
        o.nominalHz +
        0.02 * Math.sin((2 * Math.PI * t) / 37) +
        0.01 * Math.sin((2 * Math.PI * t) / 11) +
        (spliced ? o.splice!.offsetHz : 0);
      phase += (2 * Math.PI * f) / sr;
      if (o.splice && i === Math.round(o.splice.atSec * sr)) phase += o.splice.phaseRad;
      v += hum * (Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.3 * Math.sin(3 * phase));
    }
    out[i] = v;
  }
  return writeWav16(file, sr, out);
}

function writeWav16(file: string, sampleRate: number, samples: Float64Array): string {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i]! * 32767))), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  writeFileSync(file, Buffer.concat([header, data]));
  return file;
}

/** Reads a grid-refs day file (float32 LE, one sample per second from 00:00:00 UTC). */
export function readRefDay(file: string): Float32Array {
  const raw = readFileSync(file);
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
}

/**
 * A recording whose hum follows the reference curve over each piece (start second, length),
 * joined back to back: one piece is an unedited clip, several pieces make a spliced one.
 */
export function wavFromReference(
  file: string,
  ref: Float32Array,
  pieces: Array<{ startSec: number; durationSec: number }>,
  seed = 11,
): string {
  const sr = 2000;
  const rand = lcg(seed);
  const total = pieces.reduce((n, p) => n + p.durationSec * sr, 0);
  const out = new Float64Array(total);
  let i = 0;
  let phase = rand() * Math.PI;
  for (const p of pieces) {
    phase += 1 + rand();
    for (let j = 0; j < p.durationSec * sr; j++, i++) {
      // Reference sample k describes [k, k + 1) s, so it sits at k + 0.5.
      const t = p.startSec + j / sr - 0.5;
      const k = Math.floor(t);
      const f = ref[k]! + (ref[k + 1]! - ref[k]!) * (t - k);
      phase += (2 * Math.PI * f) / sr;
      out[i] = 0.05 * (Math.sin(phase) + 0.4 * Math.sin(2 * phase)) + 0.01 * rand();
    }
  }
  return writeWav16(file, sr, out);
}

export function multipartBody(
  fields: Record<string, string>,
  file: { name: string; mime: string; data: Buffer } | null,
): { body: Buffer; contentType: string } {
  const boundary = `----ew${Date.now().toString(16)}`;
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`),
    );
  }
  if (file) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.mime}\r\n\r\n`,
      ),
      file.data,
      Buffer.from('\r\n'),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}
