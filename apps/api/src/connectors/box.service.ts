import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { AppError } from '../common/errors';
import { GatewayClient } from '../gateway/gateway.client';

const TIMEOUT_MS = 60_000;

const BoxItem = z.object({ id: z.string() });
const BoxConflict = z.object({
  context_info: z.object({ conflicts: z.union([BoxItem, z.array(BoxItem)]) }),
});
const BoxUpload = z.object({ entries: z.array(BoxItem).min(1) });

const BoxEntry = z.looseObject({
  id: z.string(),
  type: z.string(),
  name: z.string().default(''),
  size: z.number().nullish(),
  sha1: z.string().nullish(),
  description: z.string().nullish(),
  file_version: z.looseObject({ id: z.string() }).nullish(),
});
export type BoxEntry = z.infer<typeof BoxEntry>;
const BoxItems = z.looseObject({
  entries: z.array(BoxEntry),
  total_count: z.number().optional(),
});
const BoxWebhook = z.looseObject({
  id: z.string(),
  target: z.looseObject({ id: z.string(), type: z.string() }).nullish(),
  address: z.string().nullish(),
});
const BoxWebhooks = z.looseObject({ entries: z.array(BoxWebhook) });

const ITEM_FIELDS = 'id,type,name,size,sha1,file_version,description';
const PAGE = 1000;
const MAX_PAGES = 20;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** A download that may work on a later try (Box still processing the file, or a 5xx). */
export class BoxTransientError extends AppError {
  constructor(message: string) {
    super('box_unavailable', message, 503);
  }
}

/** Hosts a Box content redirect may point at: Box's download CDN or Box itself. */
function isBoxDownloadHost(host: string): boolean {
  return /(^|\.)boxcloud\.com$/i.test(host) || /(^|\.)box\.com$/i.test(host);
}

export interface BoxArchiveFile {
  path: string;
  name: string;
  mime: string;
}

/** Archives case evidence into BOX_FOLDER_ID/<slug>/. */
@Injectable()
export class BoxService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly gateway: GatewayClient,
  ) {}

  get enabled(): boolean {
    return this.config.box.enabled && this.gateway.canServe('box');
  }

  async archive(
    slug: string,
    files: BoxArchiveFile[],
  ): Promise<{ folderId: string; uploaded: number }> {
    const folderId = await this.ensureFolder(slug);
    for (const file of files) await this.upload(folderId, file);
    return { folderId, uploaded: files.length };
  }

  /** Every item in a folder, paged by offset. */
  async listFolder(folderId: string): Promise<BoxEntry[]> {
    const out: BoxEntry[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const q = new URLSearchParams({
        fields: ITEM_FIELDS,
        limit: String(PAGE),
        offset: String(out.length),
      });
      const res = await this.gateway.request(
        'box',
        `/2.0/folders/${encodeURIComponent(folderId)}/items?${q}`,
        { timeoutMs: TIMEOUT_MS },
      );
      if (!res.ok)
        throw new AppError('box_failed', `Box folder listing returned HTTP ${res.status}`, 502);
      const body = BoxItems.parse(await res.json());
      out.push(...body.entries);
      const total = body.total_count ?? out.length;
      if (body.entries.length === 0 || out.length >= total) break;
    }
    return out;
  }

  /**
   * Streams a file's content to dest, at most maxBytes, hashing as it goes. Box answers with a
   * redirect to its download host; the gateway may follow it itself or hand it back, and both
   * are handled. The redirect target is a signed URL and is fetched without credentials.
   */
  async download(
    fileId: string,
    dest: string,
    maxBytes: number,
  ): Promise<{ sizeBytes: number; sha256: string }> {
    let res = await this.gateway.request(
      'box',
      `/2.0/files/${encodeURIComponent(fileId)}/content`,
      { timeoutMs: DOWNLOAD_TIMEOUT_MS, redirect: 'manual' },
    );
    if (REDIRECTS.has(res.status)) {
      const location = res.headers.get('location');
      await res.body?.cancel();
      const target = location ? new URL(location, res.url || undefined) : null;
      if (!target || target.protocol !== 'https:' || !isBoxDownloadHost(target.hostname)) {
        throw new AppError('box_failed', 'Box redirected the download somewhere unexpected', 502);
      }
      try {
        res = await fetch(target, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      } catch (err) {
        throw new BoxTransientError(
          `Box download failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (res.status === 202 || res.status === 429 || res.status >= 500) {
      await res.body?.cancel();
      throw new BoxTransientError(`Box download returned HTTP ${res.status}`);
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw new AppError('box_failed', `Box download returned HTTP ${res.status}`, 502);
    }
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body.cancel();
      throw new AppError('payload_too_large', 'The file is larger than the download limit', 413);
    }
    const hash = createHash('sha256');
    let size = 0;
    try {
      await pipeline(
        Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]),
        new Transform({
          transform(chunk: Buffer, _enc, cb) {
            size += chunk.length;
            if (size > maxBytes) {
              cb(
                new AppError(
                  'payload_too_large',
                  'The file is larger than the download limit',
                  413,
                ),
              );
              return;
            }
            hash.update(chunk);
            cb(null, chunk);
          },
        }),
        createWriteStream(dest),
      );
    } catch (err) {
      await rm(dest, { force: true });
      if (err instanceof AppError) throw err;
      throw new BoxTransientError(
        `Box download failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return { sizeBytes: size, sha256: hash.digest('hex') };
  }

  /** Adds a plain-text comment to a file. */
  async comment(fileId: string, message: string): Promise<void> {
    const res = await this.gateway.request('box', '/2.0/comments', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ item: { type: 'file', id: fileId }, message }),
      timeoutMs: TIMEOUT_MS,
    });
    await res.body?.cancel();
    if (!res.ok) throw new AppError('box_failed', `Box comment returned HTTP ${res.status}`, 502);
  }

  /**
   * Writes a small text file into a folder, or a new version of it when one with that name is
   * already there. Used to answer in Box when comments are not available.
   */
  async writeNote(folderId: string, name: string, text: string): Promise<void> {
    const body = () => {
      const form = new FormData();
      form.append('attributes', JSON.stringify({ name, parent: { id: folderId } }));
      form.append('file', new Blob([text], { type: 'text/plain' }), name);
      return form;
    };
    const res = await this.gateway.request('box', '/api/2.0/files/content', {
      method: 'POST',
      body: body(),
      timeoutMs: TIMEOUT_MS,
      directBaseUrl: this.config.box.uploadBaseUrl,
      spritePath: '/upload/files/content',
    });
    if (res.ok) {
      await res.body?.cancel();
      return;
    }
    const json: unknown = await res.json().catch(() => null);
    const conflict = res.status === 409 ? BoxConflict.safeParse(json) : null;
    if (!conflict?.success)
      throw new AppError('box_failed', `Box note upload returned HTTP ${res.status}`, 502);
    const c = conflict.data.context_info.conflicts;
    const existing = Array.isArray(c) ? c[0]!.id : c.id;
    const form = new FormData();
    form.append('attributes', JSON.stringify({ name }));
    form.append('file', new Blob([text], { type: 'text/plain' }), name);
    const again = await this.gateway.request(
      'box',
      `/api/2.0/files/${encodeURIComponent(existing)}/content`,
      {
        method: 'POST',
        body: form,
        timeoutMs: TIMEOUT_MS,
        directBaseUrl: this.config.box.uploadBaseUrl,
        spritePath: `/upload/files/${encodeURIComponent(existing)}/content`,
      },
    );
    await again.body?.cancel();
    if (!again.ok)
      throw new AppError('box_failed', `Box note update returned HTTP ${again.status}`, 502);
  }

  /**
   * Makes sure a webhook on the folder posts FILE.UPLOADED and FILE.COPIED to address.
   * Returns "exists" or "created"; throws when Box or the gateway refuses.
   */
  async ensureWebhook(folderId: string, address: string): Promise<'exists' | 'created'> {
    const list = await this.gateway.request('box', '/2.0/webhooks?limit=200', {
      timeoutMs: TIMEOUT_MS,
    });
    if (!list.ok) {
      await list.body?.cancel();
      throw new AppError('box_failed', `Box webhook listing returned HTTP ${list.status}`, 502);
    }
    const hooks = BoxWebhooks.parse(await list.json()).entries.filter(
      (h) => h.target?.type === 'folder' && h.target.id === folderId,
    );
    for (const h of hooks) {
      let addr = h.address;
      if (addr === undefined || addr === null) {
        // The list gives mini webhooks without an address on some accounts.
        const one = await this.gateway.request('box', `/2.0/webhooks/${encodeURIComponent(h.id)}`, {
          timeoutMs: TIMEOUT_MS,
        });
        addr = one.ok ? (BoxWebhook.safeParse(await one.json()).data?.address ?? null) : null;
        if (!one.ok) await one.body?.cancel();
      }
      if (addr === address) return 'exists';
    }
    const res = await this.gateway.request('box', '/2.0/webhooks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        target: { id: folderId, type: 'folder' },
        address,
        triggers: ['FILE.UPLOADED', 'FILE.COPIED'],
      }),
      timeoutMs: TIMEOUT_MS,
    });
    await res.body?.cancel();
    if (res.status === 409) return 'exists';
    if (!res.ok)
      throw new AppError('box_failed', `Box webhook creation returned HTTP ${res.status}`, 502);
    return 'created';
  }

  private async ensureFolder(name: string): Promise<string> {
    const res = await this.gateway.request('box', '/2.0/folders', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, parent: { id: this.config.box.folderId } }),
      timeoutMs: TIMEOUT_MS,
    });
    const json: unknown = await res.json().catch(() => null);
    if (res.status === 409) {
      const conflict = BoxConflict.safeParse(json);
      if (conflict.success) {
        const c = conflict.data.context_info.conflicts;
        return Array.isArray(c) ? c[0]!.id : c.id;
      }
    }
    if (!res.ok)
      throw new AppError('box_failed', `Box folder creation returned HTTP ${res.status}`, 502);
    return BoxItem.parse(json).id;
  }

  private async upload(folderId: string, file: BoxArchiveFile): Promise<void> {
    const form = new FormData();
    form.append(
      'attributes',
      JSON.stringify({ name: path.basename(file.name), parent: { id: folderId } }),
    );
    form.append('file', new Blob([await readFile(file.path)], { type: file.mime }), file.name);
    const res = await this.gateway.request('box', '/api/2.0/files/content', {
      method: 'POST',
      body: form,
      timeoutMs: TIMEOUT_MS,
      directBaseUrl: this.config.box.uploadBaseUrl,
      // The Sprites gateway serves Box's upload host under /upload.
      spritePath: '/upload/files/content',
    });
    if (res.status === 409) return;
    if (!res.ok)
      throw new AppError(
        'box_failed',
        `Box upload of ${file.name} returned HTTP ${res.status}`,
        502,
      );
    BoxUpload.parse(await res.json());
  }
}
