import dns from 'node:dns';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/common/errors';
import { assertFetchableUrl, assertPublicHost, isPublicAddress } from '../src/media/url-guard';

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '192.0.2.1',
    '198.18.0.1',
  ])('rejects %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])('accepts %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });
});

describe('assertFetchableUrl', () => {
  it.each([
    'http://127.0.0.1/a.wav',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]/x',
    'http://localhost:8080/x',
    'http://foo.localhost/x',
    'ftp://example.com/a.wav',
    'file:///etc/passwd',
    'http://user:pw@example.com/a.wav',
    'not a url',
  ])('blocks %s', (url) => {
    expect(() => assertFetchableUrl(url)).toThrow(AppError);
  });

  it('allows public https URLs', () => {
    expect(assertFetchableUrl('https://example.com/a.mp3').hostname).toBe('example.com');
  });
});

describe('assertPublicHost', () => {
  afterEach(() => vi.restoreAllMocks());

  it('rejects names that resolve to a private address', async () => {
    vi.spyOn(dns.promises, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ] as never);
    await expect(assertPublicHost('rebind.example')).rejects.toMatchObject({ code: 'url_blocked' });
  });

  it('rejects names that resolve to loopback v6', async () => {
    vi.spyOn(dns.promises, 'lookup').mockResolvedValue([{ address: '::1', family: 6 }] as never);
    await expect(assertPublicHost('six.example')).rejects.toMatchObject({ code: 'url_blocked' });
  });

  it('returns the addresses of public names', async () => {
    vi.spyOn(dns.promises, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ] as never);
    await expect(assertPublicHost('example.com')).resolves.toEqual(['93.184.216.34']);
  });
});
