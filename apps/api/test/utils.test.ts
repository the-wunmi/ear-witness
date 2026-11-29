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
  const G = 'https://api.sprites.dev/v1/gateway';

  it('reads connected providers in older list shapes', () => {
    const flat = parseGatewayList(
      [{ provider: 'apify', gateway_base_url: 'https://api.sprites.dev/v1/gateway/apify/c1/' }],
      G,
    );
    expect(flat.get('apify')).toBe('https://api.sprites.dev/v1/gateway/apify/c1');
    const nested = parseGatewayList(
      {
        connected: [{ provider: 'box', gateway_base_url: 'https://g/box/c2' }],
        available: [{ provider: 'pushover', setup_url: 'https://x' }],
      },
      G,
    );
    expect([...nested.keys()]).toEqual(['box']);
    expect(parseGatewayList('garbage', G).size).toBe(0);
  });

  it('reads the live shape: connections[] without gateway_base_url, available[] ignored', () => {
    const live = {
      available: [
        {
          provider: 'box',
          display_name: 'Box',
          description: 'Cloud content management',
          default_scopes: ['root_readwrite'],
        },
        {
          provider: 'pinecone',
          display_name: 'Pinecone',
          description: 'Vector database',
          default_scopes: [],
        },
      ],
      connections: [
        {
          id: '-IRhY7eL_NYkmaf4M60aeA',
          provider: 'box',
          access_policy: { sprite_labels: ['ear-witness'] },
          connection_type: 'oauth',
          display_name: 'Box (someone@example.com)',
        },
      ],
    };
    const map = parseGatewayList(live, `${G}/`);
    expect([...map.entries()]).toEqual([['box', `${G}/box/-IRhY7eL_NYkmaf4M60aeA`]]);
  });

  it('keeps a connection gateway_base_url when the live shape carries one', () => {
    const map = parseGatewayList(
      {
        available: [],
        connections: [
          { id: 'abc', provider: 'custom_api', gateway_base_url: 'https://g/custom_api/abc/' },
        ],
      },
      G,
    );
    expect(map.get('custom_api')).toBe('https://g/custom_api/abc');
  });

  it('prefers a connection with a non-empty access policy, then the smallest id', () => {
    const conn = (id: string, access_policy: unknown) => ({
      id,
      provider: 'pinecone',
      connection_type: 'api_key',
      access_policy,
    });
    const scoped = parseGatewayList(
      {
        connections: [
          conn('a-open', {}),
          conn('z-scoped', { sprite_labels: ['ear-witness'] }),
          conn('b-empty', { sprite_labels: [], name_prefix: '' }),
        ],
      },
      G,
    );
    expect(scoped.get('pinecone')).toBe(`${G}/pinecone/z-scoped`);
    const forward = parseGatewayList({ connections: [conn('m', null), conn('c', null)] }, G);
    const reverse = parseGatewayList({ connections: [conn('c', null), conn('m', null)] }, G);
    expect(forward.get('pinecone')).toBe(`${G}/pinecone/c`);
    expect(reverse.get('pinecone')).toBe(`${G}/pinecone/c`);
  });
});
