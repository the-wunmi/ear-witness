import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig, type GatewayProvider } from '../config/config';
import { AppError } from '../common/errors';

export interface GatewayRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | FormData | URLSearchParams | Buffer;
  timeoutMs: number;
  /** Direct mode only: use this base instead of the provider's (e.g. Box's upload host). */
  directBaseUrl?: string;
  /** Sprite mode only: use this path under the gateway base instead (e.g. Box uploads). */
  spritePath?: string;
  /** "manual" hands a 3xx back to the caller instead of following it. Default "follow". */
  redirect?: 'follow' | 'manual';
}

const GatewayListEntry = z.looseObject({
  provider: z.string().optional(),
  slug: z.string().optional(),
  connection_id: z.string().optional(),
  gateway_base_url: z.string().optional(),
});
const GatewayList = z.union([
  z.array(GatewayListEntry),
  z.looseObject({
    connected: z.array(GatewayListEntry).optional(),
    providers: z.array(GatewayListEntry).optional(),
  }),
]);

/**
 * Calls connector providers. In "sprite" mode requests go through the Sprites gateway with no
 * Authorization header (the gateway attaches the stored credential); in "direct" mode (local
 * development) they go to the provider with a token from the environment.
 */
@Injectable()
export class GatewayClient {
  private readonly logger = new Logger(GatewayClient.name);
  private discovered: Map<string, string> | null = null;
  private discovery: Promise<Map<string, string>> | null = null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get mode(): AppConfig['gatewayMode'] {
    return this.config.gatewayMode;
  }

  /** Whether a provider can be reached at all (it may still fail at request time). */
  canServe(provider: GatewayProvider): boolean {
    const p = this.config.providers[provider];
    switch (this.config.gatewayMode) {
      case 'off':
        return false;
      case 'direct':
        return p.token !== undefined;
      case 'sprite':
        return true;
    }
  }

  async request(
    provider: GatewayProvider,
    path: string,
    init: GatewayRequestInit,
  ): Promise<Response> {
    if (!path.startsWith('/')) throw new Error(`Gateway path must start with "/": ${path}`);
    const { url, headers } = await this.resolve(provider, path, init);
    let body = init.body;
    if (this.config.gatewayMode === 'direct' && provider === 'pushover') {
      body = this.withPushoverToken(body);
    }
    try {
      return await fetch(url, {
        method: init.method ?? 'GET',
        headers: { ...headers, ...init.headers },
        body: body as RequestInit['body'],
        redirect: init.redirect ?? 'follow',
        signal: AbortSignal.timeout(init.timeoutMs),
      });
    } catch (err) {
      throw new AppError(
        'connector_unreachable',
        `${provider} request failed: ${err instanceof Error ? err.message : String(err)}`,
        502,
      );
    }
  }

  private async resolve(
    provider: GatewayProvider,
    path: string,
    init: GatewayRequestInit,
  ): Promise<{ url: string; headers: Record<string, string> }> {
    const p = this.config.providers[provider];
    if (this.config.gatewayMode === 'off') {
      throw new AppError('connector_disabled', 'Connectors are disabled (GATEWAY_MODE=off)', 503);
    }
    if (this.config.gatewayMode === 'sprite') {
      const base = p.gatewayBaseUrl
        ? p.gatewayBaseUrl.replace(/\/+$/, '')
        : p.connectionId
          ? `${this.config.spritesGatewayUrl}/${provider}/${encodeURIComponent(p.connectionId)}`
          : await this.discoveredBase(provider);
      return { url: `${base}${init.spritePath ?? path}`, headers: {} };
    }
    if (!p.token) {
      throw new AppError(
        'connector_unconfigured',
        `${provider.toUpperCase()}_TOKEN is not set`,
        503,
      );
    }
    const base = (init.directBaseUrl ?? p.baseUrl).replace(/\/+$/, '');
    return { url: `${base}${path}`, headers: directAuthHeaders(provider, p.token) };
  }

  private withPushoverToken(body: GatewayRequestInit['body']): GatewayRequestInit['body'] {
    const token = this.config.providers.pushover.token ?? '';
    if (body instanceof URLSearchParams) {
      const copy = new URLSearchParams(body);
      copy.set('token', token);
      return copy;
    }
    return body;
  }

  private async discoveredBase(provider: GatewayProvider): Promise<string> {
    const map = this.discovered ?? (await this.discover());
    const base = map.get(provider);
    if (!base) {
      throw new AppError(
        'connector_unconfigured',
        `${provider} is not connected in the Sprites dashboard (set ${provider.toUpperCase()}_CONNECTION_ID or connect it)`,
        503,
      );
    }
    return base;
  }

  private discover(): Promise<Map<string, string>> {
    this.discovery ??= (async () => {
      try {
        const res = await fetch(`${this.config.spritesGatewayUrl}/list`, {
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const map = parseGatewayList(await res.json());
        this.discovered = map;
        this.logger.log(`Gateway discovery found: ${[...map.keys()].join(', ') || 'none'}`);
        return map;
      } catch (err) {
        this.discovery = null;
        throw new AppError(
          'connector_unreachable',
          `Sprites gateway discovery failed: ${err instanceof Error ? err.message : String(err)}`,
          502,
        );
      }
    })();
    return this.discovery;
  }
}

/** Accepts the documented list shape plus close variants; keeps only connected entries. */
export function parseGatewayList(json: unknown): Map<string, string> {
  const parsed = GatewayList.safeParse(json);
  const map = new Map<string, string>();
  if (!parsed.success) return map;
  const entries = Array.isArray(parsed.data)
    ? parsed.data
    : [...(parsed.data.connected ?? []), ...(parsed.data.providers ?? [])];
  for (const e of entries) {
    const name = e.provider ?? e.slug;
    if (name && e.gateway_base_url && !map.has(name)) {
      map.set(name, e.gateway_base_url.replace(/\/+$/, ''));
    }
  }
  return map;
}

function directAuthHeaders(provider: GatewayProvider, token: string): Record<string, string> {
  switch (provider) {
    case 'anthropic':
      return { 'x-api-key': token, 'anthropic-version': '2023-06-01' };
    case 'pushover':
      return {};
    default:
      return { authorization: `Bearer ${token}` };
  }
}
