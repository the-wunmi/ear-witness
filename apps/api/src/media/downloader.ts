import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AppError } from '../common/errors';
import { hasMediaExtension, isMediaMime, sanitizeFilename } from '../common/files';
import { assertFetchableUrl, guardedLookup } from './url-guard';

export interface DownloadOptions {
  dest: string;
  maxBytes: number;
  timeoutMs: number;
  /**
   * When true, a response that does not look like a media file is abandoned without reading
   * the body, and `{ kind: 'not_media' }` is returned.
   */
  requireMedia: boolean;
  signal?: AbortSignal;
}

export type DownloadResult =
  | {
      kind: 'downloaded';
      finalUrl: string;
      contentType: string | null;
      filename: string;
      sizeBytes: number;
      sha256: string;
    }
  | { kind: 'not_media'; finalUrl: string; contentType: string | null };

const MAX_REDIRECTS = 5;
const USER_AGENT = 'EarWitness/0.1 (+mains-hum forensics)';

interface OpenedResponse {
  res: http.IncomingMessage;
  url: URL;
}

/** HTTP(S) download with an SSRF guard on every hop, a byte cap and an overall timeout. */
export async function download(rawUrl: string, opts: DownloadOptions): Promise<DownloadResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  const onCancel = () => controller.abort();
  opts.signal?.addEventListener('abort', onCancel, { once: true });
  if (opts.signal?.aborted) controller.abort();
  try {
    const { res, url } = await openFollowingRedirects(rawUrl, controller.signal);
    const contentType = headerValue(res.headers['content-type']);
    const filename = filenameFor(url, headerValue(res.headers['content-disposition']));

    if (opts.requireMedia && !looksLikeMedia(contentType, filename)) {
      res.destroy();
      return { kind: 'not_media', finalUrl: url.toString(), contentType };
    }
    if ((contentType ?? '').toLowerCase().startsWith('text/html')) {
      res.destroy();
      throw new AppError('fetch_failed', 'The link returned a web page, not a media file', 400);
    }
    const declared = Number(res.headers['content-length']);
    if (Number.isFinite(declared) && declared > opts.maxBytes) {
      res.destroy();
      throw tooLarge(opts.maxBytes);
    }

    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > opts.maxBytes) {
          cb(tooLarge(opts.maxBytes));
          return;
        }
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(res, meter, createWriteStream(opts.dest), { signal: controller.signal });
    } catch (err) {
      await rm(opts.dest, { force: true });
      if (err instanceof AppError) throw err;
      if (controller.signal.aborted) throw abortError(opts);
      throw new AppError('fetch_failed', `Download interrupted: ${(err as Error).message}`, 502);
    }
    if (size === 0) {
      await rm(opts.dest, { force: true });
      throw new AppError('fetch_failed', 'The link returned an empty file', 400);
    }
    return {
      kind: 'downloaded',
      finalUrl: url.toString(),
      contentType,
      filename,
      sizeBytes: size,
      sha256: hash.digest('hex'),
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (controller.signal.aborted) throw abortError(opts);
    throw new AppError('fetch_failed', `Download failed: ${(err as Error).message}`, 502);
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onCancel);
  }
}

async function openFollowingRedirects(
  rawUrl: string,
  signal: AbortSignal,
): Promise<OpenedResponse> {
  let url = assertFetchableUrl(rawUrl);
  for (let hop = 0; ; hop++) {
    const res = await openOnce(url, signal);
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.destroy();
      if (hop >= MAX_REDIRECTS) throw new AppError('fetch_failed', 'Too many redirects', 400);
      url = assertFetchableUrl(new URL(res.headers.location, url).toString());
      continue;
    }
    if (status < 200 || status >= 300) {
      res.destroy();
      throw new AppError('fetch_failed', `The server answered HTTP ${status}`, 400);
    }
    return { res, url };
  }
}

function openOnce(url: URL, signal: AbortSignal): Promise<http.IncomingMessage> {
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.get(
      url,
      {
        lookup: guardedLookup,
        signal,
        headers: { 'user-agent': USER_AGENT, accept: 'audio/*, video/*, */*;q=0.5' },
      },
      resolve,
    );
    req.on('error', reject);
  });
}

export function looksLikeMedia(contentType: string | null, filename: string): boolean {
  if (isMediaMime(contentType)) return true;
  const base = (contentType ?? '').toLowerCase().split(';')[0]!.trim();
  const generic =
    base === '' || base === 'application/octet-stream' || base === 'binary/octet-stream';
  return generic && hasMediaExtension(filename);
}

function filenameFor(url: URL, disposition: string | null): string {
  const fromHeader = disposition
    ? (/filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1] ??
      /filename="?([^";]+)"?/i.exec(disposition)?.[1])
    : undefined;
  const fromPath = url.pathname.split('/').pop();
  return sanitizeFilename(safeDecode(fromHeader) || safeDecode(fromPath), 'download');
}

function safeDecode(v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

function headerValue(v: string | string[] | undefined): string | null {
  if (Array.isArray(v)) return v[0] ?? null;
  return v ?? null;
}

const tooLarge = (max: number) =>
  new AppError(
    'payload_too_large',
    `The file is larger than the ${Math.round(max / 1e6)} MB limit`,
    413,
  );

const abortError = (opts: DownloadOptions) =>
  opts.signal?.aborted
    ? new AppError('cancelled', 'Download cancelled', 500)
    : new AppError(
        'fetch_timeout',
        `Download did not finish within ${Math.round(opts.timeoutMs / 1000)} s`,
        504,
      );
