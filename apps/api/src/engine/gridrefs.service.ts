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
      ['list', '--refs-dir', this.config.refsDir],
      RefsListResultSchema,
      { timeoutMs: 60_000, label: 'gridrefs' },
    );
  }

  sync(sources: string[]): Promise<RefsSyncResult> {
    const args = ['sync', '--refs-dir', this.config.refsDir];
    if (sources.length > 0) args.push('--sources', sources.join(','));
    return runJsonCli(this.config.gridrefsBin, args, RefsSyncResultSchema, {
      timeoutMs: SYNC_TIMEOUT_MS,
      label: 'gridrefs',
    });
  }
}
