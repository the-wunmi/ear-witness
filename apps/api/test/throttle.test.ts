import { ApiError } from '@ear-witness/contracts';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { testConfig } from './helpers';

describe('rate limits', () => {
  it('applies the hourly case-creation limit only to create endpoints', async () => {
    const app = await createApp(testConfig({ CASE_CREATE_RATE_PER_HOUR: '2' }));
    try {
      const http = app.getHttpAdapter().getInstance();
      const create = () =>
        http.inject({
          method: 'POST',
          url: '/api/cases',
          payload: { url: 'http://127.0.0.1/a.wav' },
        });
      expect((await create()).statusCode).toBe(400);
      expect((await create()).statusCode).toBe(400);
      const limited = await create();
      expect(limited.statusCode).toBe(429);
      expect(ApiError.parse(limited.json()).error.code).toBe('rate_limited');
      expect(
        (await http.inject({ url: '/api/cases?slugs=AAAAAAAAAAAAAAAAAAAAAA' })).statusCode,
      ).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('keys limits on the address the trusted proxy saw, not a client-chosen one', async () => {
    const app = await createApp(testConfig({ CASE_CREATE_RATE_PER_HOUR: '1', TRUST_PROXY: '1' }));
    try {
      const http = app.getHttpAdapter().getInstance();
      const create = (spoofed: string) =>
        http.inject({
          method: 'POST',
          url: '/api/cases',
          remoteAddress: '10.0.0.1',
          headers: { 'x-forwarded-for': `${spoofed}, 203.0.113.7` },
          payload: { url: 'http://127.0.0.1/a.wav' },
        });
      expect((await create('198.51.100.1')).statusCode).toBe(400);
      expect((await create('198.51.100.2')).statusCode).toBe(429);
    } finally {
      await app.close();
    }
  });
});
