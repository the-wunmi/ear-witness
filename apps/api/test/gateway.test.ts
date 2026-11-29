import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PushoverService } from '../src/connectors/pushover.service';
import { SpriteTasksService, taskName } from '../src/core/sprite-tasks.service';
import { GatewayClient } from '../src/gateway/gateway.client';
import { tempDir, testConfig } from './helpers';

afterEach(() => vi.unstubAllGlobals());

function stubFetch(handler: (url: string, init: RequestInit) => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return handler(url, init);
    }),
  );
  return calls;
}

describe('GatewayClient', () => {
  it('sprite mode: uses the connection id and sends no Authorization header', async () => {
    const cfg = testConfig({
      GATEWAY_MODE: 'sprite',
      APIFY_CONNECTION_ID: 'conn_1',
      APIFY_TOKEN: 'secret',
    });
    const calls = stubFetch(() => new Response('[]'));
    await new GatewayClient(cfg).request('apify', '/v2/acts/a~b/runs', {
      method: 'POST',
      timeoutMs: 1000,
    });
    expect(calls[0]!.url).toBe('https://api.sprites.dev/v1/gateway/apify/conn_1/v2/acts/a~b/runs');
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain('authorization');
  });

  it('sprite mode: a pinned gateway base URL (e.g. a Custom API connection) is used verbatim', async () => {
    const cfg = testConfig({
      GATEWAY_MODE: 'sprite',
      PUSHOVER_GATEWAY_BASE_URL: 'https://api.sprites.dev/v1/gateway/custom_api/conn_9/',
      PUSHOVER_CONNECTION_ID: 'ignored',
    });
    const calls = stubFetch(() => new Response('{}'));
    await new GatewayClient(cfg).request('pushover', '/1/messages.json', {
      method: 'POST',
      timeoutMs: 1000,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(
      'https://api.sprites.dev/v1/gateway/custom_api/conn_9/1/messages.json',
    );
  });

  it('sprite mode: discovers connections once', async () => {
    const cfg = testConfig({ GATEWAY_MODE: 'sprite' });
    const calls = stubFetch((url) =>
      url.endsWith('/list')
        ? Response.json({
            connected: [
              {
                provider: 'ollama',
                gateway_base_url: 'https://api.sprites.dev/v1/gateway/ollama/c9',
              },
            ],
          })
        : Response.json({ ok: true }),
    );
    const gw = new GatewayClient(cfg);
    await gw.request('ollama', '/api/chat', { timeoutMs: 1000 });
    await gw.request('ollama', '/api/chat', { timeoutMs: 1000 });
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.sprites.dev/v1/gateway/list',
      'https://api.sprites.dev/v1/gateway/ollama/c9/api/chat',
      'https://api.sprites.dev/v1/gateway/ollama/c9/api/chat',
    ]);
    await expect(gw.request('box', '/2.0/folders', { timeoutMs: 1000 })).rejects.toMatchObject({
      code: 'connector_unconfigured',
    });
  });

  it('sprite mode: discovers a live-shaped connection that has no gateway_base_url', async () => {
    const cfg = testConfig({ GATEWAY_MODE: 'sprite' });
    const calls = stubFetch((url) =>
      url.endsWith('/list')
        ? Response.json({
            available: [
              { provider: 'box', display_name: 'Box', description: 'Box', default_scopes: [] },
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
          })
        : Response.json({ entries: [] }),
    );
    await new GatewayClient(cfg).request('box', '/2.0/folders/0/items', { timeoutMs: 1000 });
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.sprites.dev/v1/gateway/list',
      'https://api.sprites.dev/v1/gateway/box/-IRhY7eL_NYkmaf4M60aeA/2.0/folders/0/items',
    ]);
  });

  it('direct mode: native auth per provider', async () => {
    const cfg = testConfig({ GATEWAY_MODE: 'direct', ANTHROPIC_TOKEN: 'sk-a', BOX_TOKEN: 'bx' });
    const calls = stubFetch(() => Response.json({}));
    const gw = new GatewayClient(cfg);
    await gw.request('anthropic', '/v1/messages', { timeoutMs: 1000 });
    await gw.request('box', '/api/2.0/files/content', {
      timeoutMs: 1000,
      directBaseUrl: 'https://upload.box.com',
    });
    expect(calls[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(calls[0]!.init.headers).toMatchObject({
      'x-api-key': 'sk-a',
      'anthropic-version': '2023-06-01',
    });
    expect(calls[1]!.url).toBe('https://upload.box.com/api/2.0/files/content');
    expect(calls[1]!.init.headers).toMatchObject({ authorization: 'Bearer bx' });
    expect(gw.canServe('apify')).toBe(false);
  });

  it('direct mode: Pushover token goes in the form body', async () => {
    const cfg = testConfig({
      GATEWAY_MODE: 'direct',
      PUSHOVER_ENABLED: 'true',
      PUSHOVER_USER_KEY: 'u1',
      PUSHOVER_TOKEN: 'app1',
    });
    const calls = stubFetch(() => Response.json({ status: 1 }));
    const svc = new PushoverService(cfg, new GatewayClient(cfg));
    expect(svc.enabled).toBe(true);
    await svc.send('Title', 'Message', 'https://x/cases/1');
    const body = calls[0]!.init.body as URLSearchParams;
    expect(body.get('token')).toBe('app1');
    expect(body.get('user')).toBe('u1');
  });

  it('off mode disables everything', async () => {
    const gw = new GatewayClient(testConfig({ GATEWAY_MODE: 'off', APIFY_TOKEN: 't' }));
    expect(gw.canServe('apify')).toBe(false);
    await expect(gw.request('apify', '/x', { timeoutMs: 100 })).rejects.toMatchObject({
      code: 'connector_disabled',
    });
  });
});

describe('SpriteTasksService', () => {
  it('is a no-op without the socket', async () => {
    const svc = new SpriteTasksService(testConfig());
    expect(svc.available).toBe(false);
    await (
      await svc.hold('case-x')
    )();
  });

  it('registers and releases tasks over the unix socket', async () => {
    const socket = path.join(tempDir('ew-sock-'), 'api.sock');
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        seen.push(`${req.method} ${req.url} ${body}`);
        res.writeHead(200).end('{}');
      });
    });
    await new Promise<void>((r) => server.listen(socket, r));
    try {
      const svc = new SpriteTasksService(testConfig({ SPRITE_API_SOCKET: socket }));
      expect(svc.available).toBe(true);
      const release = await svc.hold('case-AbC');
      await release();
      const name = taskName('case-AbC');
      expect(name).toMatch(/^case-abc-[0-9a-f]{8}$/);
      expect(seen).toEqual([
        `POST /v1/tasks {"name":"${name}","expire":"10m"}`,
        `DELETE /v1/tasks/${name} `,
      ]);
    } finally {
      server.close();
    }
  });
});
