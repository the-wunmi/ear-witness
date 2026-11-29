import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/config';

const EXPIRE = '10m';
const RENEW_MS = 4 * 60 * 1000;

/**
 * Holds the Sprite awake while work runs, through the Sprites tasks API on the local unix
 * socket. Outside a Sprite (no socket) every call is a no-op.
 */
@Injectable()
export class SpriteTasksService {
  private readonly logger = new Logger(SpriteTasksService.name);
  private loggedAbsent = false;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get available(): boolean {
    return existsSync(this.config.spriteApiSocket);
  }

  /** Registers a task and renews it until the returned release function is called. */
  async hold(label: string): Promise<() => Promise<void>> {
    const name = taskName(label);
    if (!this.available) {
      if (!this.loggedAbsent) {
        this.logger.debug(
          `Sprite API socket ${this.config.spriteApiSocket} absent; keep-awake disabled`,
        );
        this.loggedAbsent = true;
      }
      return async () => {};
    }
    await this.upsert(name);
    const timer = setInterval(() => void this.upsert(name), RENEW_MS);
    timer.unref();
    return async () => {
      clearInterval(timer);
      await this.call('DELETE', `/v1/tasks/${encodeURIComponent(name)}`).catch((err: unknown) =>
        this.logger.warn(`Could not release Sprite task ${name}: ${String(err)}`),
      );
    };
  }

  private async upsert(name: string): Promise<void> {
    await this.call('POST', '/v1/tasks', { name, expire: EXPIRE }).catch((err: unknown) =>
      this.logger.warn(`Could not hold Sprite task ${name}: ${String(err)}`),
    );
  }

  private call(method: string, path: string, body?: unknown): Promise<number> {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          socketPath: this.config.spriteApiSocket,
          host: 'sprite',
          path,
          method,
          timeout: 5000,
          headers: payload
            ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }
            : {},
        },
        (res) => {
          res.resume();
          const status = res.statusCode ?? 0;
          if (status >= 400) reject(new Error(`${method} ${path} → HTTP ${status}`));
          else resolve(status);
        },
      );
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      req.end(payload);
    });
  }
}

/**
 * The Sprites tasks API takes only lowercase letters, numbers and dashes. Case slugs are
 * mixed-case, so the name is lowercased and given a short hash of the original to stay unique.
 */
export function taskName(label: string): string {
  const base = label
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const hash = createHash('sha256').update(label).digest('hex').slice(0, 8);
  return `${base || 'task'}-${hash}`;
}
