import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { AppError, errorMessage } from '../common/errors';
import { GatewayClient } from '../gateway/gateway.client';
import { HUM } from '../relate/hum-vectors';

const TIMEOUT_MS = 15_000;
const API_VERSION = '2025-04';
const UPSERT_BATCH = 200;
/** The free Starter plan only offers serverless indexes in this cloud and region. */
const SPEC = { serverless: { cloud: 'aws', region: 'us-east-1' } };
const READY_WAIT_MS = 120_000;

const IndexEntry = z.looseObject({
  name: z.string(),
  dimension: z.number().optional(),
  metric: z.string().optional(),
  host: z.string().optional(),
  status: z.looseObject({ ready: z.boolean().optional() }).optional(),
});
type IndexEntry = z.infer<typeof IndexEntry>;
const IndexList = z.looseObject({ indexes: z.array(IndexEntry).default([]) });

export const HumMetadata = z.object({
  caseSlug: z.string(),
  startSec: z.number(),
  gridHz: z.number(),
  createdAt: z.string(),
});
export type HumMetadata = z.infer<typeof HumMetadata>;

const QueryResponse = z.looseObject({
  matches: z
    .array(z.looseObject({ id: z.string(), score: z.number(), metadata: HumMetadata.optional() }))
    .default([]),
});

export interface HumRecord {
  id: string;
  values: number[];
  metadata: HumMetadata;
}

export interface HumMatch {
  id: string;
  score: number;
  metadata: HumMetadata;
}

/**
 * The hum index in Pinecone, through the Sprites gateway (or directly with an API key in local
 * development). The index is created on first use; the gateway refuses to delete or reconfigure
 * it, so a mismatched index is reported rather than replaced.
 */
@Injectable()
export class PineconeService {
  private readonly logger = new Logger(PineconeService.name);
  private ready: Promise<string | null> | null = null;
  /** Pause between readiness checks after creating the index; tests set it to 0. */
  pollMs = 3000;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly gateway: GatewayClient,
  ) {}

  get enabled(): boolean {
    return this.config.pinecone.enabled && this.gateway.canServe('pinecone');
  }

  get indexName(): string {
    return this.config.pinecone.index;
  }

  /** Makes sure the index exists and is ready; returns its host (used in direct mode). */
  ensureIndex(): Promise<string | null> {
    this.ready ??= this.prepare().catch((err: unknown) => {
      this.ready = null;
      throw err;
    });
    return this.ready;
  }

  async upsert(records: HumRecord[]): Promise<void> {
    const host = await this.ensureIndex();
    for (let i = 0; i < records.length; i += UPSERT_BATCH) {
      const res = await this.data(host, '/vectors/upsert', {
        vectors: records.slice(i, i + UPSERT_BATCH),
      });
      await res.body?.cancel();
    }
  }

  async query(
    vector: number[],
    filter: Record<string, unknown>,
    topK: number = HUM.topK,
  ): Promise<HumMatch[]> {
    const host = await this.ensureIndex();
    const res = await this.data(host, '/query', {
      vector,
      topK,
      filter,
      includeMetadata: true,
      includeValues: false,
    });
    const parsed = QueryResponse.safeParse(await res.json().catch(() => null));
    if (!parsed.success)
      throw new AppError('pinecone_failed', 'Pinecone query returned an unexpected body', 502);
    return parsed.data.matches.flatMap((m) =>
      m.metadata ? [{ id: m.id, score: m.score, metadata: m.metadata }] : [],
    );
  }

  private headers(): Record<string, string> {
    return { 'content-type': 'application/json', 'X-Pinecone-API-Version': API_VERSION };
  }

  private async data(host: string | null, path: string, body: unknown): Promise<Response> {
    const name = encodeURIComponent(this.indexName);
    const res = await this.gateway.request('pinecone', path, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
      timeoutMs: TIMEOUT_MS,
      spritePath: `/indexes/${name}${path}`,
      directBaseUrl: host ? `https://${host}` : undefined,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new AppError(
        'pinecone_failed',
        `Pinecone ${path} returned HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`,
        502,
      );
    }
    return res;
  }

  private async list(): Promise<IndexEntry[]> {
    const res = await this.gateway.request('pinecone', '/indexes', {
      headers: this.headers(),
      timeoutMs: TIMEOUT_MS,
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new AppError('pinecone_failed', `Pinecone index list returned HTTP ${res.status}`, 502);
    }
    const parsed = IndexList.safeParse(await res.json().catch(() => null));
    if (!parsed.success)
      throw new AppError('pinecone_failed', 'Pinecone index list was not understood', 502);
    return parsed.data.indexes;
  }

  private async prepare(): Promise<string | null> {
    const name = this.indexName;
    let entry = (await this.list()).find((i) => i.name === name);
    if (!entry) {
      const res = await this.gateway.request('pinecone', '/indexes', {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          name,
          dimension: HUM.windowSec,
          metric: 'cosine',
          spec: SPEC,
          deletion_protection: 'disabled',
          tags: { app: 'ear-witness' },
        }),
        timeoutMs: TIMEOUT_MS,
      });
      const text = await res.text().catch(() => '');
      // 409: another worker created it first.
      if (!res.ok && res.status !== 409) {
        throw new AppError(
          'pinecone_failed',
          `Creating Pinecone index ${name} returned HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`,
          502,
        );
      }
      this.logger.log(`Created Pinecone index ${name} (${HUM.windowSec} dimensions, cosine)`);
    }
    const deadline = Date.now() + READY_WAIT_MS;
    for (;;) {
      if (entry) {
        this.check(entry);
        if (entry.status?.ready !== false) return entry.host ?? null;
      }
      if (Date.now() > deadline)
        throw new AppError('pinecone_not_ready', `Pinecone index ${name} is not ready yet`, 503);
      if (this.pollMs > 0) await new Promise((r) => setTimeout(r, this.pollMs));
      try {
        entry = (await this.list()).find((i) => i.name === name);
      } catch (err) {
        this.logger.warn(`Waiting for Pinecone index ${name}: ${errorMessage(err)}`);
      }
    }
  }

  private check(entry: IndexEntry): void {
    if (entry.dimension !== undefined && entry.dimension !== HUM.windowSec) {
      throw new AppError(
        'pinecone_index_mismatch',
        `Pinecone index ${entry.name} has ${entry.dimension} dimensions; Ear Witness needs ${HUM.windowSec}. Set PINECONE_INDEX to a new name.`,
        502,
      );
    }
    if (entry.metric !== undefined && entry.metric !== 'cosine') {
      throw new AppError(
        'pinecone_index_mismatch',
        `Pinecone index ${entry.name} uses the ${entry.metric} metric; Ear Witness needs cosine. Set PINECONE_INDEX to a new name.`,
        502,
      );
    }
  }
}
