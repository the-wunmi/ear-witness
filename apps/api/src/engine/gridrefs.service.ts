import { Inject, Injectable } from '@nestjs/common';
import {
  type RefsListResult,
  RefsListResult as RefsListResultSchema,
  type RefsSyncResult,
  RefsSyncResult as RefsSyncResultSchema,
} from '@ear-witness/contracts';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { runJsonCli } from './engine.service';

const SYNC_TIMEOUT_MS = 60 * 60 * 1000;

@Injectable()
export class GridRefsService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  list(): Promise<RefsListResult> {
    return runJsonCli(
      this.config.gridrefsBin,
      ['--refs-dir', this.config.refsDir, 'list'],
      RefsListResultSchema,
      { timeoutMs: 60_000, label: 'gridrefs' },
    );
  }

  sync(sources: string[], signal?: AbortSignal): Promise<RefsSyncResult> {
    const args = ['--refs-dir', this.config.refsDir, 'sync'];
    if (sources.length > 0) args.push('--sources', sources.join(','));
    return runJsonCli(this.config.gridrefsBin, args, RefsSyncResultSchema, {
      timeoutMs: SYNC_TIMEOUT_MS,
      label: 'gridrefs',
      signal,
    });
  }
}
