import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiRequestError, describeError, errorFromBody } from '../src/api/client';
import { caseFixture } from './fixtures';

afterEach(() => vi.unstubAllGlobals());

function stubFetch(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
    ),
  );
}

describe('api client', () => {
  it('parses a valid case through the shared contract', async () => {
    const c = caseFixture();
    stubFetch(200, c);
    await expect(api.getCase(c.slug)).resolves.toEqual(c);
  });

  it('rejects a response that does not satisfy the contract', async () => {
    stubFetch(200, { slug: 'nope' });
    await expect(api.getCase('AbCdEfGhIjKlMnOpQrStUv')).rejects.toMatchObject({
      code: 'contract_mismatch',
    });
  });

  it('surfaces the server error shape', async () => {
    stubFetch(404, {
      statusCode: 404,
      error: { code: 'not_found', message: 'Case not found' },
      requestId: 'r1',
    });
    const err = await api.getCase('AbCdEfGhIjKlMnOpQrStUv').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err).toMatchObject({ status: 404, code: 'not_found', requestId: 'r1' });
  });

  it('never shows validation internals to the user', () => {
    const err = errorFromBody(400, {
      statusCode: 400,
      error: {
        code: 'validation_failed',
        message: 'Invalid',
        details: [{ path: ['url'], message: 'Invalid URL' }],
      },
      requestId: null,
    });
    expect(describeError(err)).toBe(
      'Some of the details were not accepted. Check the link, the claim and the time window.',
    );
    expect(describeError(err)).not.toMatch(/Invalid|pattern|url:/);
  });

  it('falls back gracefully for non-contract error bodies', () => {
    expect(errorFromBody(502, '<html>').code).toBe('http_error');
  });
});
