import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { AppError } from '../common/errors';
import { GatewayClient } from '../gateway/gateway.client';

const PREFERRED_KEYS = [
  'downloadUrl',
  'download_url',
  'mediaUrl',
  'media_url',
  'videoUrl',
  'video_url',
  'audioUrl',
  'audio_url',
  'fileUrl',
  'file_url',
  'url',
];
const KEY_HINT = /download|media|video|audio|file|url|mp4|mp3|link|src/i;

/** Resolves social/video page URLs to downloadable media URLs with an Apify actor. */
@Injectable()
export class ApifyService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly gateway: GatewayClient,
  ) {}

  get enabled(): boolean {
    return this.config.apify.enabled && this.gateway.canServe('apify');
  }

  async resolveMediaUrl(pageUrl: string): Promise<string> {
    const { actorId, inputTemplate, timeoutMs } = this.config.apify;
    const input = inputTemplate.replaceAll('{{url}}', JSON.stringify(pageUrl).slice(1, -1));
    const timeoutSec = Math.floor(timeoutMs / 1000);
    const res = await this.gateway.request(
      'apify',
      `/v2/acts/${encodeURIComponent(actorId)}/run-sync-get-dataset-items?timeout=${timeoutSec}&clean=true&format=json`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: input,
        timeoutMs: timeoutMs + 15_000,
      },
    );
    if (!res.ok) {
      const text = (await res.text().catch(() => '')).slice(0, 200);
      throw new AppError(
        'apify_failed',
        `Apify actor ${actorId} returned HTTP ${res.status} ${text}`,
        502,
      );
    }
    const items: unknown = await res.json().catch(() => null);
    const url = findMediaUrl(items, pageUrl);
    if (!url) {
      throw new AppError(
        'apify_no_media',
        'No downloadable audio or video was found at that link',
        422,
      );
    }
    return url;
  }
}

/** First http(s) URL in the dataset that is not the page itself, preferring well-known keys. */
export function findMediaUrl(items: unknown, pageUrl: string): string | null {
  const list = Array.isArray(items) ? items : [items];
  const isCandidate = (v: unknown): v is string =>
    typeof v === 'string' && /^https?:\/\//i.test(v) && v !== pageUrl;

  for (const item of list) {
    if (item && typeof item === 'object') {
      for (const key of PREFERRED_KEYS) {
        const v = (item as Record<string, unknown>)[key];
        if (isCandidate(v)) return v;
      }
    }
  }
  const stack: Array<{ value: unknown; hinted: boolean; depth: number }> = list.map((value) => ({
    value,
    hinted: false,
    depth: 0,
  }));
  while (stack.length > 0) {
    const { value, hinted, depth } = stack.shift()!;
    if (hinted && isCandidate(value)) return value;
    if (depth > 6 || value === null || typeof value !== 'object') continue;
    const entries = Array.isArray(value)
      ? value.map((v) => ['', v] as const)
      : Object.entries(value as Record<string, unknown>);
    for (const [key, v] of entries) {
      stack.push({ value: v, hinted: hinted || KEY_HINT.test(key), depth: depth + 1 });
    }
  }
  return null;
}
