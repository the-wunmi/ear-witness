import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { AppError } from '../common/errors';
import { GatewayClient } from '../gateway/gateway.client';

@Injectable()
export class PushoverService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly gateway: GatewayClient,
  ) {}

  get enabled(): boolean {
    return (
      this.config.pushover.enabled &&
      this.config.pushover.userKey !== undefined &&
      this.gateway.canServe('pushover')
    );
  }

  async send(title: string, message: string, url: string): Promise<void> {
    const form = new URLSearchParams({
      user: this.config.pushover.userKey ?? '',
      title: title.slice(0, 250),
      message: message.slice(0, 1024),
      url,
      url_title: 'Open evidence card',
    });
    const res = await this.gateway.request('pushover', '/1/messages.json', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form,
      timeoutMs: 15_000,
    });
    if (!res.ok) throw new AppError('pushover_failed', `Pushover returned HTTP ${res.status}`, 502);
  }
}
