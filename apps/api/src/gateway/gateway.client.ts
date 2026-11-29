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
  id: z.string().optional(),
  provider: z.string().optional(),
  slug: z.string().optional(),
  connection_id: z.string().optional(),
  gateway_base_url: z.string().optional(),
  access_policy: z.unknown().optional(),
});
type GatewayListEntry = z.infer<typeof GatewayListEntry>;
const GatewayList = z.union([
  z.array(GatewayListEntry),
  z.looseObject({
    connections: z.array(GatewayListEntry).optional(),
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
        const map = parseGatewayList(await res.json(), this.config.spritesGatewayUrl);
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

/**
 * Maps each connected provider to its gateway base URL. The live list is
 * `{ available: [...], connections: [{ id, provider, access_policy, ... }] }`; `available` only
 * names providers that could be connected, so it is ignored. A connection's `gateway_base_url` is
 * used when present, otherwise `<gateway>/<provider>/<id>`. When a provider has several
 * connections, one with a non-empty access policy wins over one without, then the smallest id.
 */
export function parseGatewayList(json: unknown, gatewayUrl: string): Map<string, string> {
  const parsed = GatewayList.safeParse(json);
  const map = new Map<string, string>();
  if (!parsed.success) return map;
  const entries = Array.isArray(parsed.data)
    ? parsed.data
    : [
        ...(parsed.data.connections ?? []),
        ...(parsed.data.connected ?? []),
        ...(parsed.data.providers ?? []),
      ];
  const gateway = gatewayUrl.replace(/\/+$/, '');
  const best = new Map<string, { entry: GatewayListEntry; base: string }>();
  for (const e of entries) {
    const name = e.provider ?? e.slug;
    if (!name) continue;
    const id = e.id ?? e.connection_id;
    const base = e.gateway_base_url
      ? e.gateway_base_url.replace(/\/+$/, '')
      : id
        ? `${gateway}/${encodeURIComponent(name)}/${encodeURIComponent(id)}`
        : undefined;
    if (!base) continue;
    const current = best.get(name);
    if (!current || preferConnection(e, current.entry)) best.set(name, { entry: e, base });
  }
  for (const [name, { base }] of best) map.set(name, base);
  return map;
}

function preferConnection(a: GatewayListEntry, b: GatewayListEntry): boolean {
  const pa = hasAccessPolicy(a.access_policy);
  const pb = hasAccessPolicy(b.access_policy);
  if (pa !== pb) return pa;
  return (a.id ?? a.connection_id ?? '') < (b.id ?? b.connection_id ?? '');
}

/** True when the policy restricts access to something (a label, a name prefix, ...). */
function hasAccessPolicy(policy: unknown): boolean {
  if (policy === null || policy === undefined) return false;
  if (typeof policy === 'string') return policy.trim() !== '';
  if (Array.isArray(policy)) return policy.some(hasAccessPolicy);
  if (typeof policy === 'object') return Object.values(policy).some(hasAccessPolicy);
  return typeof policy === 'boolean' ? policy : true;
}

function directAuthHeaders(provider: GatewayProvider, token: string): Record<string, string> {
  switch (provider) {
    case 'anthropic':
      return { 'x-api-key': token, 'anthropic-version': '2023-06-01' };
    case 'pushover':
      return {};
    case 'pinecone':
      return { 'Api-Key': token };
    default:
      return { authorization: `Bearer ${token}` };
  }
}
