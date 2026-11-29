import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

export const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

const bool = z
  .enum(['true', 'false', '1', '0', 'yes', 'no', ''])
  .default('false')
  .transform((v) => v === 'true' || v === '1' || v === 'yes');

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim()));

const int = (def: number, min = 0) => z.coerce.number().int().min(min).default(def);

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: int(8080, 1),
  PUBLIC_BASE_URL: z.url().default('http://localhost:8080'),
  EXAMPLE_CASE: z
    .string()
    .regex(/^[A-Za-z0-9]{22}$/)
    .optional(),
  // Number of proxy hops whose X-Forwarded-For entries are trusted ("true" means one, "false" none).
  // Trusting every hop would let a client choose its own address and dodge the rate limits.
  TRUST_PROXY: z
    .string()
    .default('1')
    .transform((v, ctx) => {
      const t = v.trim().toLowerCase();
      if (t === 'true' || t === 'yes') return 1;
      if (t === 'false' || t === 'no' || t === '') return 0;
      const n = Number(t);
      if (Number.isInteger(n) && n >= 0) return n;
      ctx.addIssue({ code: 'custom', message: 'TRUST_PROXY must be a hop count or true/false' });
      return z.NEVER;
    }),
  DATA_DIR: optionalString,
  DATABASE_PATH: optionalString,
  REFS_DIR: optionalString,
  WEB_DIST: optionalString,
  ENF_BIN: optionalString,
  GRIDREFS_BIN: optionalString,
  FFMPEG_BIN: z.string().default('ffmpeg'),
  FFPROBE_BIN: z.string().default('ffprobe'),
  EXTRACT_SAMPLE_RATE: int(1000, 400),
  MAX_UPLOAD_BYTES: int(524_288_000, 1),
  MAX_DURATION_SEC: int(3600, 2),
  ENGINE_TIMEOUT_SEC: int(600, 1),
  FETCH_TIMEOUT_SEC: int(300, 1),
  WORKER_CONCURRENCY: int(2, 1),
  JOB_LEASE_SEC: int(120, 3),
  CASE_CREATE_RATE_PER_HOUR: int(30, 1),
  ADMIN_TOKEN: optionalString,
  REF_SYNC_INTERVAL_MIN: int(360, 0),
  REF_SYNC_SOURCES: z.string().default('gb_neso,fingrid'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SPRITE_API_SOCKET: z.string().default('/.sprite/api.sock'),
  GATEWAY_MODE: z.enum(['auto', 'sprite', 'direct', 'off']).default('auto'),
  SPRITES_GATEWAY_URL: z.url().default('https://api.sprites.dev/v1/gateway'),
  APIFY_ENABLED: bool,
  APIFY_CONNECTION_ID: optionalString,
  APIFY_GATEWAY_BASE_URL: z.url().optional(),
  APIFY_ACTOR_ID: z
    .string()
    .regex(
      /^[A-Za-z0-9_.-]+[~/][A-Za-z0-9_.-]+$|^[A-Za-z0-9]{17}$/,
      'expected owner~name or an actor id',
    )
    .default('qbitlabs~all-in-one-video-downloader-youtube-tiktok-instagram-x-etc'),
  APIFY_INPUT_TEMPLATE: z.string().default('{"url":"{{url}}"}'),
  APIFY_TIMEOUT_SEC: int(240, 10),
  APIFY_BASE_URL: z.url().default('https://api.apify.com'),
  APIFY_TOKEN: optionalString,
  LLM_PROVIDER: z.enum(['none', 'ollama', 'anthropic']).default('none'),
  OLLAMA_MODEL: z.string().default('gpt-oss:120b'),
  OLLAMA_CONNECTION_ID: optionalString,
  OLLAMA_GATEWAY_BASE_URL: z.url().optional(),
  OLLAMA_BASE_URL: z.url().default('https://ollama.com'),
  OLLAMA_TOKEN: optionalString,
  ANTHROPIC_MODEL: z.string().default('claude-haiku-4-5'),
  ANTHROPIC_CONNECTION_ID: optionalString,
  ANTHROPIC_GATEWAY_BASE_URL: z.url().optional(),
  ANTHROPIC_BASE_URL: z.url().default('https://api.anthropic.com'),
  ANTHROPIC_TOKEN: optionalString,
  LLM_TIMEOUT_SEC: int(30, 1),
  BOX_ENABLED: bool,
  BOX_FOLDER_ID: z.string().regex(/^\d+$/).default('0'),
  BOX_CONNECTION_ID: optionalString,
  BOX_GATEWAY_BASE_URL: z.url().optional(),
  BOX_BASE_URL: z.url().default('https://api.box.com'),
  BOX_UPLOAD_BASE_URL: z.url().default('https://upload.box.com'),
  BOX_TOKEN: optionalString,
  BOX_INBOX_FOLDER_ID: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim()))
    .pipe(z.string().regex(/^\d+$/, 'expected a Box folder id').optional()),
  BOX_POLL_SEC: int(120, 0),
  PUSHOVER_ENABLED: bool,
  PUSHOVER_USER_KEY: optionalString,
  PUSHOVER_CONNECTION_ID: optionalString,
  PUSHOVER_GATEWAY_BASE_URL: z.url().optional(),
  PUSHOVER_BASE_URL: z.url().default('https://api.pushover.net'),
  PUSHOVER_TOKEN: optionalString,
  PINECONE_ENABLED: bool,
  PINECONE_INDEX: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,44}$/, 'lower-case letters, digits and hyphens, at most 45')
    .default('ear-witness-hum'),
  PINECONE_CONNECTION_ID: optionalString,
  PINECONE_GATEWAY_BASE_URL: z.url().optional(),
  PINECONE_BASE_URL: z.url().default('https://api.pinecone.io'),
  PINECONE_TOKEN: optionalString,
});

export type GatewayProvider = 'apify' | 'ollama' | 'anthropic' | 'box' | 'pushover' | 'pinecone';

export interface ProviderConfig {
  connectionId: string | undefined;
  /** Sprite mode: a connection's gateway_base_url from GET <gateway>/list, used verbatim. */
  gatewayBaseUrl: string | undefined;
  baseUrl: string;
  token: string | undefined;
}

export interface AppConfig {
  nodeEnv: 'development' | 'production' | 'test';
  host: string;
  port: number;
  publicBaseUrl: string;
  trustProxy: number;
  dataDir: string;
  databasePath: string;
  refsDir: string;
  casesDir: string;
  tmpDir: string;
  webDist: string;
  enfBin: string;
  gridrefsBin: string;
  ffmpegBin: string;
  ffprobeBin: string;
  extractSampleRate: number;
  maxUploadBytes: number;
  maxDurationSec: number;
  exampleCase: string | null;
  engineTimeoutMs: number;
  fetchTimeoutMs: number;
  workerConcurrency: number;
  jobLeaseMs: number;
  caseCreateRatePerHour: number;
  adminToken: string | undefined;
  refSyncIntervalMin: number;
  refSyncSources: string[];
  logLevel: z.infer<typeof EnvSchema>['LOG_LEVEL'];
  spriteApiSocket: string;
  gatewayMode: 'sprite' | 'direct' | 'off';
  spritesGatewayUrl: string;
  providers: Record<GatewayProvider, ProviderConfig>;
  apify: { enabled: boolean; actorId: string; inputTemplate: string; timeoutMs: number };
  llm: {
    provider: 'none' | 'ollama' | 'anthropic';
    ollamaModel: string;
    anthropicModel: string;
    timeoutMs: number;
  };
  box: {
    enabled: boolean;
    folderId: string;
    uploadBaseUrl: string;
    /** Folder watched for new recordings; undefined turns Box intake off. */
    inboxFolderId: string | undefined;
    /** Seconds between inbox scans while awake; 0 scans only on boot and on the hook. */
    pollSec: number;
  };
  pushover: { enabled: boolean; userKey: string | undefined };
  /** Hum vectors of every case go to this Pinecone index, to find earlier recordings that share hum. */
  pinecone: { enabled: boolean; index: string };
}

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new ConfigError(`Invalid configuration:\n${lines.join('\n')}`);
  }
  const e = parsed.data;
  const dataDir = path.resolve(e.DATA_DIR ?? path.join(REPO_ROOT, 'data'));
  const socketExists = existsSync(e.SPRITE_API_SOCKET);
  const gatewayMode =
    e.GATEWAY_MODE === 'auto' ? (socketExists ? 'sprite' : 'direct') : e.GATEWAY_MODE;

  try {
    JSON.parse(e.APIFY_INPUT_TEMPLATE.replaceAll('{{url}}', 'https://example.com'));
  } catch {
    throw new ConfigError('Invalid configuration:\n  APIFY_INPUT_TEMPLATE: must be JSON');
  }
  if (e.PUSHOVER_ENABLED && !e.PUSHOVER_USER_KEY) {
    throw new ConfigError(
      'Invalid configuration:\n  PUSHOVER_USER_KEY: required when PUSHOVER_ENABLED=true',
    );
  }

  return {
    nodeEnv: e.NODE_ENV,
    host: e.HOST,
    port: e.PORT,
    publicBaseUrl: e.PUBLIC_BASE_URL.replace(/\/+$/, ''),
    trustProxy: e.TRUST_PROXY,
    dataDir,
    databasePath: path.resolve(e.DATABASE_PATH ?? path.join(dataDir, 'ear-witness.db')),
    refsDir: path.resolve(e.REFS_DIR ?? path.join(dataDir, 'refs')),
    casesDir: path.join(dataDir, 'cases'),
    tmpDir: path.join(dataDir, 'tmp'),
    webDist: path.resolve(e.WEB_DIST ?? path.join(REPO_ROOT, 'apps', 'web', 'dist')),
    enfBin: e.ENF_BIN ?? path.join(REPO_ROOT, 'packages', 'enf', '.venv', 'bin', 'enf'),
    gridrefsBin:
      e.GRIDREFS_BIN ?? path.join(REPO_ROOT, 'packages', 'grid-refs', '.venv', 'bin', 'gridrefs'),
    ffmpegBin: e.FFMPEG_BIN,
    ffprobeBin: e.FFPROBE_BIN,
    extractSampleRate: e.EXTRACT_SAMPLE_RATE,
    maxUploadBytes: e.MAX_UPLOAD_BYTES,
    maxDurationSec: e.MAX_DURATION_SEC,
    exampleCase: e.EXAMPLE_CASE ?? null,
    engineTimeoutMs: e.ENGINE_TIMEOUT_SEC * 1000,
    fetchTimeoutMs: e.FETCH_TIMEOUT_SEC * 1000,
    workerConcurrency: e.WORKER_CONCURRENCY,
    jobLeaseMs: e.JOB_LEASE_SEC * 1000,
    caseCreateRatePerHour: e.CASE_CREATE_RATE_PER_HOUR,
    adminToken: e.ADMIN_TOKEN,
    refSyncIntervalMin: e.REF_SYNC_INTERVAL_MIN,
    refSyncSources: e.REF_SYNC_SOURCES.split(',')
      .map((s) => s.trim())
      .filter((s) => /^[a-z][a-z0-9_]{1,31}$/.test(s)),
    logLevel: e.LOG_LEVEL,
    spriteApiSocket: e.SPRITE_API_SOCKET,
    gatewayMode,
    spritesGatewayUrl: e.SPRITES_GATEWAY_URL.replace(/\/+$/, ''),
    providers: {
      apify: {
        connectionId: e.APIFY_CONNECTION_ID,
        gatewayBaseUrl: e.APIFY_GATEWAY_BASE_URL,
        baseUrl: e.APIFY_BASE_URL,
        token: e.APIFY_TOKEN,
      },
      ollama: {
        connectionId: e.OLLAMA_CONNECTION_ID,
        gatewayBaseUrl: e.OLLAMA_GATEWAY_BASE_URL,
        baseUrl: e.OLLAMA_BASE_URL,
        token: e.OLLAMA_TOKEN,
      },
      anthropic: {
        connectionId: e.ANTHROPIC_CONNECTION_ID,
        gatewayBaseUrl: e.ANTHROPIC_GATEWAY_BASE_URL,
        baseUrl: e.ANTHROPIC_BASE_URL,
        token: e.ANTHROPIC_TOKEN,
      },
      box: {
        connectionId: e.BOX_CONNECTION_ID,
        gatewayBaseUrl: e.BOX_GATEWAY_BASE_URL,
        baseUrl: e.BOX_BASE_URL,
        token: e.BOX_TOKEN,
      },
      pushover: {
        connectionId: e.PUSHOVER_CONNECTION_ID,
        gatewayBaseUrl: e.PUSHOVER_GATEWAY_BASE_URL,
        baseUrl: e.PUSHOVER_BASE_URL,
        token: e.PUSHOVER_TOKEN,
      },
      pinecone: {
        connectionId: e.PINECONE_CONNECTION_ID,
        gatewayBaseUrl: e.PINECONE_GATEWAY_BASE_URL,
        baseUrl: e.PINECONE_BASE_URL,
        token: e.PINECONE_TOKEN,
      },
    },
    apify: {
      enabled: e.APIFY_ENABLED,
      actorId: e.APIFY_ACTOR_ID.replace('/', '~'),
      inputTemplate: e.APIFY_INPUT_TEMPLATE,
      timeoutMs: e.APIFY_TIMEOUT_SEC * 1000,
    },
    llm: {
      provider: e.LLM_PROVIDER,
      ollamaModel: e.OLLAMA_MODEL,
      anthropicModel: e.ANTHROPIC_MODEL,
      timeoutMs: e.LLM_TIMEOUT_SEC * 1000,
    },
    box: {
      enabled: e.BOX_ENABLED,
      folderId: e.BOX_FOLDER_ID,
      uploadBaseUrl: e.BOX_UPLOAD_BASE_URL,
      inboxFolderId: e.BOX_INBOX_FOLDER_ID,
      pollSec: e.BOX_POLL_SEC,
    },
    pushover: { enabled: e.PUSHOVER_ENABLED, userKey: e.PUSHOVER_USER_KEY },
    pinecone: { enabled: e.PINECONE_ENABLED, index: e.PINECONE_INDEX },
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
