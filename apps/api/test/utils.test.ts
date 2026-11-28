import { describe, expect, it } from 'vitest';
import { findMediaUrl } from '../src/connectors/apify.service';
import { hasMediaExtension, sanitizeFilename } from '../src/common/files';
import { newArtifactId, newCaseSlug } from '../src/common/ids';
import { runProcess } from '../src/common/process';
import { ConfigError, loadConfig } from '../src/config/config';
import { parseGatewayList } from '../src/gateway/gateway.client';

describe('ids', () => {
  it('makes 22-char base62 slugs and prefixed artifact ids', () => {
    const slugs = new Set(Array.from({ length: 500 }, newCaseSlug));
    expect(slugs.size).toBe(500);
    for (const s of slugs) expect(s).toMatch(/^[A-Za-z0-9]{22}$/);
    expect(newArtifactId()).toMatch(/^art_[A-Za-z0-9]{16}$/);
  });
});

describe('sanitizeFilename', () => {
  it.each([
    ['../../etc/passwd', 'passwd'],
    ['C:\\Users\\me\\clip 1.mp4', 'clip_1.mp4'],
    ['ünïcödé.wav', 'n_c_d_.wav'],
    ['.hidden', 'hidden'],
    ['...', 'input'],
    ['', 'input'],
    [null, 'input'],
  ])('%s → %s', (input, expected) => {
    expect(sanitizeFilename(input)).toBe(expected);
  });

  it('caps length at 100 and keeps the extension', () => {
    const out = sanitizeFilename(`${'a'.repeat(300)}.webm`);
    expect(out).toHaveLength(100);
    expect(out.endsWith('.webm')).toBe(true);
  });

  it('recognises media extensions', () => {
    expect(hasMediaExtension('x.MOV')).toBe(true);
    expect(hasMediaExtension('x.txt')).toBe(false);
  });
});

describe('runProcess', () => {
  it('captures output and exit code without a shell', async () => {
    const res = await runProcess(
      process.execPath,
      ['-e', 'console.log("$HOME"); process.exit(3)'],
      { timeoutMs: 5000 },
    );
    expect(res.stdout.trim()).toBe('$HOME');
    expect(res.code).toBe(3);
  });

  it('kills on timeout', async () => {
    const res = await runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], {
      timeoutMs: 200,
    });
    expect(res.timedOut).toBe(true);
  });
});

describe('loadConfig', () => {
  it('applies defaults', () => {
    const c = loadConfig({ DATA_DIR: '/tmp/ew', SPRITE_API_SOCKET: '/nonexistent.sock' });
    expect(c.port).toBe(8080);
    expect(c.databasePath).toBe('/tmp/ew/ear-witness.db');
    expect(c.refsDir).toBe('/tmp/ew/refs');
    expect(c.gatewayMode).toBe('direct');
    expect(c.refSyncSources).toEqual(['gb_neso', 'fingrid']);
    expect(c.apify.actorId).toContain('~');
  });

  it('rejects invalid values with a readable message', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(ConfigError);
    expect(() => loadConfig({ LLM_PROVIDER: 'gpt' })).toThrow(/LLM_PROVIDER/);
    expect(() => loadConfig({ PUSHOVER_ENABLED: 'true' })).toThrow(/PUSHOVER_USER_KEY/);
  });
});

describe('findMediaUrl', () => {
  const page = 'https://social.example/watch/1';

  it('prefers well-known keys', () => {
    expect(findMediaUrl([{ url: page, downloadUrl: 'https://cdn.example/v.mp4' }], page)).toBe(
      'https://cdn.example/v.mp4',
    );
  });

  it('searches nested media fields and ignores the page URL', () => {
    const items = [
      {
        title: 'x',
        url: page,
        formats: [{ note: 'hd', video: { src: 'https://cdn.example/hd.mp4' } }],
      },
    ];
    expect(findMediaUrl(items, page)).toBe('https://cdn.example/hd.mp4');
  });

  it('returns null when nothing is downloadable', () => {
    expect(
      findMediaUrl([{ url: page, title: 'https://not-a-media-key.example' }], page),
    ).toBeNull();
    expect(findMediaUrl(null, page)).toBeNull();
  });
});

describe('parseGatewayList', () => {
  it('reads connected providers in either list shape', () => {
    const flat = parseGatewayList([
      { provider: 'apify', gateway_base_url: 'https://api.sprites.dev/v1/gateway/apify/c1/' },
    ]);
    expect(flat.get('apify')).toBe('https://api.sprites.dev/v1/gateway/apify/c1');
    const nested = parseGatewayList({
      connected: [{ provider: 'box', gateway_base_url: 'https://g/box/c2' }],
      available: [{ provider: 'pushover', setup_url: 'https://x' }],
    });
    expect([...nested.keys()]).toEqual(['box']);
    expect(parseGatewayList('garbage').size).toBe(0);
  });
});
