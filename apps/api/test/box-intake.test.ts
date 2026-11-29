import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { CasesRepository } from '../src/cases/cases.repository';
import { BoxService } from '../src/connectors/box.service';
import { GatewayClient } from '../src/gateway/gateway.client';
import { BoxIntakeRepository } from '../src/intake/box-intake.repository';
import { BoxIntakeService } from '../src/intake/box-intake.service';
import { JobsService } from '../src/jobs/jobs.service';
import { synthHumWav, tempDir, testConfig } from './helpers';

const INBOX = '777';
const BASE = 'https://ew.example';
const BOX = 'https://api.box.com';

interface FakeFile {
  id: string;
  name: string;
  version: string;
  size?: number;
  description?: string;
  data?: Buffer;
}

interface Call {
  method: string;
  url: string;
  body: string | null;
}

/** A stand-in for the Box API as the gateway serves it, in direct mode. */
class FakeBox {
  files: FakeFile[] = [];
  calls: Call[] = [];
  webhooks: Array<{ id: string; target: { id: string; type: string }; address?: string }> = [];
  refuseWebhooks = false;
  /** Called while a folder listing is in flight; lets a test hold it open. */
  onList: () => Promise<void> = async () => {};
  listing = 0;
  maxConcurrentListings = 0;
  notes = 0;
  noteVersions = 0;

  comments(): Array<{ id: string; message: string }> {
    return this.calls
      .filter((c) => c.method === 'POST' && c.url === `${BOX}/2.0/comments`)
      .map((c) => {
        const b = JSON.parse(c.body!) as { item: { id: string }; message: string };
        return { id: b.item.id, message: b.message };
      });
  }

  handle = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = String(input);
    const method = init.method ?? 'GET';
    this.calls.push({ method, url, body: typeof init.body === 'string' ? init.body : null });
    const u = new URL(url);
    if (u.hostname === 'dl.boxcloud.com') {
      const f = this.files.find((x) => u.pathname === `/d/${x.id}`);
      return f?.data ? new Response(new Uint8Array(f.data)) : new Response('gone', { status: 404 });
    }
    if (method === 'GET' && u.pathname === `/2.0/folders/${INBOX}/items`) {
      this.listing++;
      this.maxConcurrentListings = Math.max(this.maxConcurrentListings, this.listing);
      try {
        await this.onList();
      } finally {
        this.listing--;
      }
      const offset = Number(u.searchParams.get('offset') ?? 0);
      const entries = this.files.slice(offset).map((f) => ({
        type: 'file',
        id: f.id,
        name: f.name,
        size: f.size ?? f.data?.length ?? 0,
        sha1: `sha-${f.version}`,
        description: f.description ?? '',
        file_version: { type: 'file_version', id: f.version },
      }));
      return Response.json({
        total_count: this.files.length + 1,
        offset,
        entries: offset === 0 ? [{ type: 'folder', id: '9', name: 'sub' }, ...entries] : [],
      });
    }
    const content = /^\/2\.0\/files\/(\w+)\/content$/.exec(u.pathname);
    if (method === 'GET' && content) {
      expect(init.redirect).toBe('manual');
      return new Response(null, {
        status: 302,
        headers: { location: `https://dl.boxcloud.com/d/${content[1]}` },
      });
    }
    if (method === 'POST' && u.hostname === 'upload.box.com') {
      if (u.pathname === '/api/2.0/files/content') {
        if (this.notes > 0)
          return Response.json(
            {
              type: 'error',
              status: 409,
              context_info: { conflicts: { type: 'file', id: '900' } },
            },
            { status: 409 },
          );
        this.notes++;
        return Response.json({ entries: [{ id: '900' }] }, { status: 201 });
      }
      if (u.pathname === '/api/2.0/files/900/content') {
        this.noteVersions++;
        return Response.json({ entries: [{ id: '900' }] }, { status: 201 });
      }
    }
    if (method === 'POST' && u.pathname === '/2.0/comments') {
      return Response.json({ type: 'comment', id: String(this.calls.length) }, { status: 201 });
    }
    if (method === 'GET' && u.pathname === '/2.0/webhooks') {
      return this.refuseWebhooks
        ? new Response('forbidden', { status: 403 })
        : Response.json({ entries: this.webhooks.map(({ id, target }) => ({ id, target })) });
    }
    const hook = /^\/2\.0\/webhooks\/(\w+)$/.exec(u.pathname);
    if (method === 'GET' && hook) {
      const h = this.webhooks.find((w) => w.id === hook[1]);
      return h ? Response.json(h) : new Response('', { status: 404 });
    }
    if (method === 'POST' && u.pathname === '/2.0/webhooks') {
      if (this.refuseWebhooks) return new Response('forbidden', { status: 403 });
      const b = JSON.parse(String(init.body)) as {
        target: { id: string; type: string };
        address: string;
      };
      this.webhooks.push({ id: `w${this.webhooks.length + 1}`, ...b });
      return Response.json({ id: 'w' }, { status: 201 });
    }
    return new Response(`unexpected ${method} ${url}`, { status: 500 });
  };
}

let wav: Buffer;

beforeAll(() => {
  wav = readFileSync(
    synthHumWav(path.join(tempDir(), 'hum.wav'), { durationSec: 20, nominalHz: 50 }),
  );
});

afterEach(() => vi.unstubAllGlobals());

async function boot(box: FakeBox, env: Record<string, string> = {}) {
  vi.stubGlobal('fetch', vi.fn(box.handle));
  const config = testConfig({
    GATEWAY_MODE: 'direct',
    BOX_TOKEN: 'bx',
    BOX_INBOX_FOLDER_ID: INBOX,
    BOX_POLL_SEC: '0',
    PUBLIC_BASE_URL: BASE,
    ADMIN_TOKEN: 'admin-token-123',
    WEB_DIST: path.join(tempDir(), 'none'),
    ...env,
  });
  const app = await createApp(config);
  const intake = app.get(BoxIntakeService);
  const settle = async () => {
    await intake.idle();
    await app.get(JobsService).drain(30_000);
    await intake.idle();
  };
  return { app, intake, settle, repo: app.get(BoxIntakeRepository) };
}

const inject = (app: NestFastifyApplication, method: 'GET' | 'POST', url: string, headers = {}) =>
  app.getHttpAdapter().getInstance().inject({ method, url, headers });

describe('Box intake', () => {
  it('opens a case for a new media file once, skips the rest, and reports back twice', async () => {
    const box = new FakeBox();
    box.files = [
      {
        id: '11',
        name: 'kitchen.wav',
        version: 'v1',
        data: wav,
        description: 'Recorded in the United States, unedited',
      },
      { id: '12', name: 'notes.pdf', version: 'v1', data: Buffer.from('%PDF') },
      { id: '13', name: 'huge.mov', version: 'v1', size: 65 * 1024 * 1024 },
    ];
    const { app, intake, settle, repo } = await boot(box);
    try {
      await settle();
      const rows = repo.all();
      expect(rows.map((r) => [r.fileId, r.status])).toEqual([
        ['11', 'created'],
        ['12', 'skipped'],
        ['13', 'skipped'],
      ]);
      expect(rows[1]!.reason).toBe('Not an audio or video file');
      expect(rows[2]!.reason).toMatch(/Larger than 64 MiB/);

      const slug = rows[0]!.caseId!;
      const detail = app.get(CasesRepository).detail(slug)!;
      expect(detail).toMatchObject({
        title: 'kitchen.wav',
        status: 'completed',
        claim: { place: 'US', unedited: true, time: null },
        received: { filename: 'kitchen.wav', via: 'box', sizeBytes: wav.length },
      });
      expect(detail.steps.find((s) => s.step === 'fetch')!.detail).toMatch(/from Box$/);
      // The download followed Box's redirect to its download host.
      expect(box.calls.some((c) => c.url === 'https://dl.boxcloud.com/d/11')).toBe(true);
      expect(box.calls.some((c) => c.url.includes('/files/13/content'))).toBe(false);

      const comments = box.comments();
      expect(comments).toHaveLength(2);
      expect(comments[0]).toEqual({
        id: '11',
        message: `Ear Witness received this recording and is checking its mains hum. The report will be at ${BASE}/cases/${slug}`,
      });
      // The fake engine finds 50 Hz hum; the United States runs at 60 Hz.
      expect(comments[1]!.message.startsWith('Contradicts the claim: ')).toBe(true);
      expect(comments[1]!.message).toContain(detail.headline!);
      expect(comments[1]!.message.endsWith(`${BASE}/cases/${slug}`)).toBe(true);

      // A repeat scan opens nothing new.
      expect(await intake.scan()).toMatchObject({ listed: 3, created: 0 });
      await settle();
      expect(repo.all()).toHaveLength(3);
      expect(box.comments()).toHaveLength(2);

      // A new version of the same file is a new case.
      box.files[0]!.version = 'v2';
      box.files[0]!.description = '';
      expect(await intake.scan()).toMatchObject({ created: 1 });
      await settle();
      const again = repo.all().filter((r) => r.fileId === '11');
      expect(again.map((r) => r.versionId)).toEqual(['v1', 'v2']);
      expect(again[1]!.caseId).not.toBe(slug);
      const second = box.comments().slice(2);
      expect(second).toHaveLength(2);
      expect(second[1]!.message.startsWith('Contradicts')).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('registers a webhook on boot, or finds the one already there', async () => {
    const box = new FakeBox();
    const first = await boot(box);
    await first.settle();
    await first.app.close();
    expect(box.webhooks).toEqual([
      {
        id: 'w1',
        target: { id: INBOX, type: 'folder' },
        address: `${BASE}/api/box/hook`,
        triggers: ['FILE.UPLOADED', 'FILE.COPIED'],
      },
    ]);
    const second = await boot(box);
    await second.settle();
    await second.app.close();
    expect(box.webhooks).toHaveLength(1);
  });

  it('keeps working on polling when Box refuses the webhook', async () => {
    const box = new FakeBox();
    box.refuseWebhooks = true;
    box.files = [{ id: '21', name: 'a.m4a', version: 'v1', data: wav }];
    const { app, settle, repo } = await boot(box);
    try {
      await settle();
      expect(box.calls.some((c) => c.url.endsWith('/2.0/webhooks?limit=200'))).toBe(true);
      expect(repo.all().map((r) => r.status)).toEqual(['created']);
    } finally {
      await app.close();
    }
  });

  it('does not register a webhook without an https base URL', async () => {
    const box = new FakeBox();
    const { app, settle } = await boot(box, { PUBLIC_BASE_URL: 'http://localhost:8080' });
    await settle();
    await app.close();
    expect(box.calls.some((c) => c.url.includes('/webhooks'))).toBe(false);
  });

  it('runs one scan at a time; a call during a scan joins it and asks for one more', async () => {
    const box = new FakeBox();
    const { app, intake, settle } = await boot(box);
    try {
      await settle();
      let open!: () => void;
      const gate = new Promise<void>((r) => (open = r));
      box.onList = () => gate;
      const before = box.calls.filter((c) => c.url.includes('/items')).length;
      const a = intake.scan();
      const b = intake.scan();
      const c = intake.scan();
      expect(b).toBe(a);
      expect(c).toBe(a);
      open();
      await a;
      box.onList = async () => {};
      await settle();
      expect(box.maxConcurrentListings).toBe(1);
      // The joined calls asked for one follow-up scan, not two.
      expect(box.calls.filter((c) => c.url.includes('/items')).length - before).toBe(2);
    } finally {
      await app.close();
    }
  });

  it('POST /api/box/hook ignores its body and debounces rescans; /scan needs the admin token', async () => {
    const box = new FakeBox();
    const { app, settle } = await boot(box);
    try {
      await settle();
      const listings = () => box.calls.filter((c) => c.url.includes('/items')).length;
      const before = listings();
      const res = await app
        .getHttpAdapter()
        .getInstance()
        .inject({
          method: 'POST',
          url: '/api/box/hook',
          headers: { 'content-type': 'application/json' },
          payload: JSON.stringify({ trigger: 'FILE.UPLOADED', anything: 'goes' }),
        });
      expect(res.statusCode).toBe(202);
      expect((await inject(app, 'POST', '/api/box/hook')).statusCode).toBe(202);
      await settle();
      expect(listings() - before).toBe(1);

      expect((await inject(app, 'POST', '/api/box/scan')).statusCode).toBe(401);
      const scan = await inject(app, 'POST', '/api/box/scan', {
        authorization: 'Bearer admin-token-123',
      });
      expect(scan.statusCode).toBe(201);
      expect(scan.json()).toMatchObject({ listed: 0, created: 0 });

      const cfg = await inject(app, 'GET', '/api/config');
      expect(cfg.json()).toMatchObject({ connectors: { boxIntake: true } });
    } finally {
      await app.close();
    }
  });

  it('is off without an inbox folder: no scans, and the hook answers 404', async () => {
    const box = new FakeBox();
    const { app } = await boot(box, { BOX_INBOX_FOLDER_ID: '' });
    try {
      expect(box.calls).toEqual([]);
      expect((await inject(app, 'POST', '/api/box/hook')).statusCode).toBe(404);
      expect((await inject(app, 'GET', '/api/config')).json()).toMatchObject({
        connectors: { boxIntake: false },
      });
    } finally {
      await app.close();
    }
  });

  it('a refused comment does not stop the case; the answer goes in a note file instead', async () => {
    const box = new FakeBox();
    box.files = [{ id: '31', name: 'b.wav', version: 'v1', data: wav }];
    const handle = box.handle;
    box.handle = async (input, init) =>
      String(input).endsWith('/2.0/comments')
        ? new Response('no', { status: 403 })
        : handle(input, init);
    const { app, settle, repo } = await boot(box);
    try {
      await settle();
      const row = repo.all()[0]!;
      expect(row.status).toBe('created');
      expect(app.get(CasesRepository).find(row.caseId!)!.status).toBe('completed');
      // Comments refused: the answer goes in a note beside the recording, updated when done.
      expect(box.notes).toBe(1);
      expect(box.noteVersions).toBe(1);
    } finally {
      await app.close();
    }
  });
});

describe('Box uploads through the gateway', () => {
  const stub = () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url);
        if (url.endsWith('/2.0/folders')) return Response.json({ id: '500' }, { status: 201 });
        return Response.json({ entries: [{ id: '1' }] }, { status: 201 });
      }),
    );
    return urls;
  };

  it('sprite mode posts to <gateway>/upload/files/content', async () => {
    const urls = stub();
    const file = synthHumWav(path.join(tempDir(), 'u.wav'), { durationSec: 1, nominalHz: 50 });
    const cfg = testConfig({
      GATEWAY_MODE: 'sprite',
      BOX_ENABLED: 'true',
      BOX_CONNECTION_ID: 'c1',
    });
    await new BoxService(cfg, new GatewayClient(cfg)).archive('slug', [
      { path: file, name: 'u.wav', mime: 'audio/wav' },
    ]);
    expect(urls).toEqual([
      'https://api.sprites.dev/v1/gateway/box/c1/2.0/folders',
      'https://api.sprites.dev/v1/gateway/box/c1/upload/files/content',
    ]);
  });

  it('direct mode posts to upload.box.com/api/2.0/files/content', async () => {
    const urls = stub();
    const file = synthHumWav(path.join(tempDir(), 'u.wav'), { durationSec: 1, nominalHz: 50 });
    const cfg = testConfig({ GATEWAY_MODE: 'direct', BOX_ENABLED: 'true', BOX_TOKEN: 'bx' });
    await new BoxService(cfg, new GatewayClient(cfg)).archive('slug', [
      { path: file, name: 'u.wav', mime: 'audio/wav' },
    ]);
    expect(urls).toEqual([
      'https://api.box.com/2.0/folders',
      'https://upload.box.com/api/2.0/files/content',
    ]);
  });
});
