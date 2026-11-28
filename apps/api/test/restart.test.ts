import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { CaseDetail } from '@ear-witness/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { FAKE_ENF, synthHumWav, tempDir } from './helpers';

const MAIN = path.resolve(__dirname, '..', 'dist', 'main.js');
const children: ChildProcess[] = [];

afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
});

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

async function until<T>(fn: () => Promise<T | undefined>, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 100));
  }
}

function startServer(env: Record<string, string>): ChildProcess {
  const child = spawn(process.execPath, [MAIN], {
    env: { ...process.env, NODE_ENV: 'production', LOG_LEVEL: 'warn', ...env },
    stdio: 'ignore',
  });
  children.push(child);
  return child;
}

describe.skipIf(!existsSync(MAIN))('crash recovery (built server)', () => {
  it('resumes a case after the process is killed mid-analysis', async () => {
    const dataDir = tempDir('ew-restart-');
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const env = {
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      ENF_BIN: FAKE_ENF,
      REF_SYNC_INTERVAL_MIN: '0',
      GATEWAY_MODE: 'off',
      WEB_DIST: path.join(dataDir, 'no-web'),
    };
    const first = startServer({ ...env, FAKE_ENF_DELAY_MS: '20000' });
    await until(async () => ((await fetch(`${base}/api/health`)).ok ? true : undefined), 20_000);

    const wav = readFileSync(
      synthHumWav(path.join(dataDir, 'in.wav'), { durationSec: 10, nominalHz: 50 }),
    );
    const form = new FormData();
    form.append('file', new Blob([wav], { type: 'audio/wav' }), 'in.wav');
    const created = CaseDetail.parse(
      await (await fetch(`${base}/api/cases/upload`, { method: 'POST', body: form })).json(),
    );
    const getCase = async () =>
      CaseDetail.parse(await (await fetch(`${base}/api/cases/${created.slug}`)).json());

    const running = await until(async () => {
      const d = await getCase();
      return d.steps.find((s) => s.step === 'analyze')!.status === 'running' ? d : undefined;
    }, 20_000);
    const extractStartedAt = running.steps.find((s) => s.step === 'extract')!.startedAt;
    first.kill('SIGKILL');
    await new Promise((r) => first.once('exit', r));

    startServer(env);
    const done = await until(async () => {
      const d = await getCase();
      return d.status === 'completed' || d.status === 'failed' ? d : undefined;
    }, 30_000);
    expect(done.status).toBe('completed');
    expect(done.steps.find((s) => s.step === 'extract')!.startedAt).toBe(extractStartedAt);
    expect(done.steps.find((s) => s.step === 'analyze')!.status).toBe('succeeded');
  });
});
