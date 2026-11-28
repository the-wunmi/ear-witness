import dns from 'node:dns';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { tempDir } from './helpers';
import type * as Guard from '../src/media/url-guard';
import { download, looksLikeMedia } from '../src/media/downloader';

// The guard rightly blocks 127.0.0.1; these tests exercise the download mechanics against a
// local server, so the guard's address checks are replaced while URL syntax checks remain.
vi.mock('../src/media/url-guard', async (importOriginal) => {
  const orig = await importOriginal<typeof Guard>();
  return {
    ...orig,
    assertFetchableUrl: (raw: string) => {
      const url = new URL(raw);
      if (url.protocol !== 'http:' && url.protocol !== 'https:')
        throw orig.blockedUrl('bad protocol');
      if (url.hostname === 'blocked.test') throw orig.blockedUrl('blocked');
      return url;
    },
    guardedLookup: dns.lookup,
  };
});

let server: http.Server;
let base: string;
const dir = tempDir();
const AUDIO = Buffer.alloc(4096, 7);

beforeAll(async () => {
  server = http.createServer((req, res) => {
    switch (req.url) {
      case '/a.mp3':
        res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(AUDIO);
        break;
      case '/file.bin?x=1':
        res
          .writeHead(200, {
            'content-type': 'application/octet-stream',
            'content-disposition': 'attachment; filename="clip one.m4a"',
          })
          .end(AUDIO);
        break;
      case '/page':
        res.writeHead(200, { 'content-type': 'text/html' }).end('<html></html>');
        break;
      case '/redirect':
        res.writeHead(302, { location: '/a.mp3' }).end();
        break;
      case '/loop':
        res.writeHead(302, { location: '/loop' }).end();
        break;
      case '/to-blocked':
        res.writeHead(302, { location: 'http://blocked.test/x.wav' }).end();
        break;
      case '/big.wav':
        res.writeHead(200, { 'content-type': 'audio/wav' }).end(Buffer.alloc(10_000));
        break;
      case '/slow.wav':
        res.writeHead(200, { 'content-type': 'audio/wav' });
        res.write(Buffer.alloc(10));
        break;
      default:
        res.writeHead(404).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const opts = (name: string, extra: Partial<Parameters<typeof download>[1]> = {}) => ({
  dest: path.join(dir, name),
  maxBytes: 1_000_000,
  timeoutMs: 5000,
  requireMedia: true,
  ...extra,
});

describe('download', () => {
  it('downloads media and hashes it', async () => {
    const res = await download(`${base}/a.mp3`, opts('a'));
    expect(res).toMatchObject({
      kind: 'downloaded',
      filename: 'a.mp3',
      sizeBytes: 4096,
      contentType: 'audio/mpeg',
    });
    expect(readFileSync(path.join(dir, 'a'))).toEqual(AUDIO);
    if (res.kind === 'downloaded') expect(res.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('uses the content-disposition filename for octet-stream media', async () => {
    const res = await download(`${base}/file.bin?x=1`, opts('b'));
    expect(res).toMatchObject({ kind: 'downloaded', filename: 'clip_one.m4a' });
  });

  it('reports web pages as not media without reading them', async () => {
    const res = await download(`${base}/page`, opts('c'));
    expect(res).toMatchObject({ kind: 'not_media', contentType: 'text/html' });
    expect(existsSync(path.join(dir, 'c'))).toBe(false);
  });

  it('refuses html even when media is not required', async () => {
    await expect(
      download(`${base}/page`, opts('c2', { requireMedia: false })),
    ).rejects.toMatchObject({ code: 'fetch_failed' });
  });

  it('follows redirects', async () => {
    const res = await download(`${base}/redirect`, opts('d'));
    expect(res).toMatchObject({ kind: 'downloaded', sizeBytes: 4096 });
  });

  it('re-checks every redirect target', async () => {
    await expect(download(`${base}/to-blocked`, opts('e'))).rejects.toMatchObject({
      code: 'url_blocked',
    });
  });

  it('stops redirect loops', async () => {
    await expect(download(`${base}/loop`, opts('f'))).rejects.toMatchObject({
      code: 'fetch_failed',
    });
  });

  it('enforces the size cap', async () => {
    await expect(download(`${base}/big.wav`, opts('g', { maxBytes: 1000 }))).rejects.toMatchObject({
      code: 'payload_too_large',
    });
    expect(existsSync(path.join(dir, 'g'))).toBe(false);
  });

  it('enforces the timeout', async () => {
    await expect(download(`${base}/slow.wav`, opts('h', { timeoutMs: 300 }))).rejects.toMatchObject(
      { code: 'fetch_timeout' },
    );
  });

  it('reports HTTP errors', async () => {
    await expect(download(`${base}/missing.wav`, opts('i'))).rejects.toMatchObject({
      code: 'fetch_failed',
    });
  });
});

describe('looksLikeMedia', () => {
  it('trusts audio/video types and media extensions on generic types', () => {
    expect(looksLikeMedia('video/mp4', 'x')).toBe(true);
    expect(looksLikeMedia('application/octet-stream', 'x.wav')).toBe(true);
    expect(looksLikeMedia(null, 'x.MP3')).toBe(true);
    expect(looksLikeMedia('application/octet-stream', 'x.exe')).toBe(false);
    expect(looksLikeMedia('text/html', 'x.mp4')).toBe(false);
  });
});
