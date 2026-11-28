import dns from 'node:dns';
import type { LookupFunction } from 'node:net';
import ipaddr from 'ipaddr.js';
import { AppError } from '../common/errors';

/** True only for globally routable unicast addresses (no loopback, private, link-local, CGNAT, …). */
export function isPublicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  let ip = ipaddr.parse(address);
  if (ip.kind() === 'ipv6') {
    const v6 = ip as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) ip = v6.toIPv4Address();
  }
  return ip.range() === 'unicast';
}

export function blockedUrl(reason: string): AppError {
  return new AppError('url_blocked', reason, 400);
}

/** Syntax and literal-address checks. DNS names are checked at connect time by `guardedLookup`. */
export function assertFetchableUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw blockedUrl('Not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw blockedUrl('Only http and https URLs are accepted');
  }
  if (url.username || url.password) throw blockedUrl('URLs with credentials are not accepted');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (
    host === '' ||
    host.toLowerCase() === 'localhost' ||
    host.toLowerCase().endsWith('.localhost')
  ) {
    throw blockedUrl('Local addresses are not allowed');
  }
  if (ipaddr.isValid(host) && !isPublicAddress(host)) {
    throw blockedUrl('Private, loopback and reserved addresses are not allowed');
  }
  return url;
}

/** Resolves every address for a host and rejects the host if any of them is not public. */
export async function assertPublicHost(hostname: string): Promise<string[]> {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (ipaddr.isValid(host)) {
    if (!isPublicAddress(host))
      throw blockedUrl('Private, loopback and reserved addresses are not allowed');
    return [host];
  }
  let records: dns.LookupAddress[];
  try {
    records = await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new AppError('fetch_failed', `Could not resolve ${host}`, 400);
  }
  if (records.length === 0) throw new AppError('fetch_failed', `Could not resolve ${host}`, 400);
  for (const r of records) {
    if (!isPublicAddress(r.address)) {
      throw blockedUrl(`${host} resolves to a private or reserved address`);
    }
  }
  return records.map((r) => r.address);
}

/**
 * `lookup` for http(s).request: validates the addresses actually used for the connection,
 * which also defeats DNS rebinding between a check and the connect.
 */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  assertPublicHost(hostname).then(
    (addresses) => {
      const first = addresses[0]!;
      const family = ipaddr.parse(first).kind() === 'ipv6' ? 6 : 4;
      if (options.all) {
        callback(
          null,
          addresses.map((address) => ({
            address,
            family: ipaddr.parse(address).kind() === 'ipv6' ? 6 : 4,
          })),
        );
      } else {
        callback(null, first, family);
      }
    },
    (err: Error) => callback(err as NodeJS.ErrnoException, '', 4),
  );
};
