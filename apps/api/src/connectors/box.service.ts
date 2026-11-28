import { readFile } from 'node:fs/promises';
import path from 'node:path';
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
