import { z } from 'zod';
import { CaseBrief, Claim, ClaimPlaceCode } from './claims.js';
import { GridHz, GridRequest, IsoDate, IsoDateTime, Sha256Hex, TimeRange } from './common.js';
import { AnalyzeResult } from './engine.js';
import { Verdict } from './verdict.js';

/** Case slugs are unguessable: 22 base62 characters (~131 bits). */
export const CaseSlug = z.string().regex(/^[A-Za-z0-9]{22}$/);
export type CaseSlug = z.infer<typeof CaseSlug>;

export const CaseStatus = z.enum(['queued', 'running', 'completed', 'failed']);
export type CaseStatus = z.infer<typeof CaseStatus>;

export const TERMINAL_CASE_STATUSES: readonly CaseStatus[] = ['completed', 'failed'];

export const SourceType = z.enum(['url', 'upload']);
export type SourceType = z.infer<typeof SourceType>;

/** Pipeline steps in execution order. */
export const StepName = z.enum([
  'fetch',
  'extract',
  'analyze',
  'match',
  'relate',
  'verdict',
  'render',
  'archive',
  'notify',
]);
export type StepName = z.infer<typeof StepName>;

export const PIPELINE_STEPS: readonly StepName[] = StepName.options;

export const StepStatus = z.enum(['pending', 'running', 'succeeded', 'failed', 'skipped']);
export type StepStatus = z.infer<typeof StepStatus>;

export const CaseStep = z.object({
  step: StepName,
  status: StepStatus,
  startedAt: IsoDateTime.nullable(),
  finishedAt: IsoDateTime.nullable(),
  durationMs: z.int().min(0).nullable(),
  /** Short human-readable note, e.g. "Downloaded 4.2 MB via Apify" or why it was skipped. */
  detail: z.string().nullable(),
  error: z.string().nullable(),
});
export type CaseStep = z.infer<typeof CaseStep>;

export const ArtifactKind = z.enum([
  'spectrogram',
  'enf_curve',
  'match_overlay',
  'analysis_json',
  'evidence_json',
]);
export type ArtifactKind = z.infer<typeof ArtifactKind>;

export const Artifact = z.object({
  id: z.string(),
  kind: ArtifactKind,
  mime: z.string(),
  sizeBytes: z.int().min(0),
  sha256: Sha256Hex,
  /** Same-origin path, e.g. /api/cases/<slug>/artifacts/<id>. */
  url: z.string().startsWith('/api/'),
});
export type Artifact = z.infer<typeof Artifact>;

/** How a case's bytes were obtained: uploaded here, downloaded from a link, or taken from Box. */
export const FetchedVia = z.enum(['upload', 'direct', 'apify', 'box']);
export type FetchedVia = z.infer<typeof FetchedVia>;

export const Media = z.object({
  originalFilename: z.string().nullable(),
  /** Container/codec as reported by ffprobe, e.g. "mov,mp4 / aac". */
  format: z.string().nullable(),
  durationSec: z.number().min(0),
  /** Sample rate of the original audio stream. */
  originalSampleRate: z.int().positive().nullable(),
  /** Sample rate of the extracted mono WAV the engine analysed. */
  analysisSampleRate: z.int().positive(),
  sizeBytes: z.int().min(0),
  sha256: Sha256Hex,
  /** How the bytes were obtained. */
  fetchedVia: FetchedVia,
});
export type Media = z.infer<typeof Media>;

export const CaseError = z.object({
  step: StepName,
  code: z.string(),
  message: z.string(),
});
export type CaseError = z.infer<typeof CaseError>;

export const CaseSummary = z.object({
  slug: CaseSlug,
  title: z.string(),
  sourceType: SourceType,
  sourceUrl: z.string().nullable(),
  status: CaseStatus,
  /** Detected grid, null until analysed or when undetermined. */
  gridHz: GridHz.nullable(),
  /** null until analysed. */
  enfDetected: z.boolean().nullable(),
  headline: z.string().nullable(),
  /** What the person who opened the case claimed; null when nothing was entered. */
  claim: Claim.nullable(),
  /** Condensed findings for lists and claim checks; null until analysed. */
  brief: CaseBrief.nullable(),
  /** Where a failed case stopped, with the HTTP status a download got; null unless failed. */
  failure: z
    .object({ step: StepName, code: z.string(), httpStatus: z.int().nullable() })
    .nullable()
    .optional(),
  /** The file as received, so reports with the same title can be told apart; null before it arrives. */
  file: z
    .object({ name: z.string().nullable(), durationSec: z.number().min(0).nullable() })
    .nullable()
    .optional(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type CaseSummary = z.infer<typeof CaseSummary>;

/**
 * An earlier case on this station whose hum shares a stretch with this one: a re-upload, a re-cut,
 * or a second recording of the same moment on the same grid. Shared hum, not proof of copying.
 */
/**
 * An earlier recording whose hum shares a stretch with this one. It names no report: case
 * links are the only access control, so one report must not lead to another.
 */
export const RelatedCase = z.object({
  /** When the earlier case was received. */
  createdAt: IsoDateTime,
  /** Correlation of the two hum curves over the shared stretch after slow drift is removed. */
  similarity: z.number().min(-1).max(1),
  /** This recording's t = 0 lies at offsetSec into the earlier recording. */
  offsetSec: z.number(),
  /** The shared stretch in this recording, in seconds from its start. */
  startSec: z.number().min(0),
  endSec: z.number().min(0),
  /** Two-minute windows, one every 30 s, that agree across the shared stretch. */
  windows: z.int().min(1),
});
export type RelatedCase = z.infer<typeof RelatedCase>;

export const CaseDetail = CaseSummary.extend({
  gridRequested: GridRequest,
  timeHint: TimeRange.nullable(),
  steps: z.array(CaseStep),
  /** The uploaded or downloaded file as received, known before it is decoded. */
  received: z
    .object({
      filename: z.string().nullable(),
      sizeBytes: z.int().min(0),
      sha256: Sha256Hex,
      via: FetchedVia.optional(),
    })
    .nullable()
    .optional(),
  media: Media.nullable(),
  /** Engine analysis with `match` and `artifacts` replaced by the match step's output. */
  analysis: AnalyzeResult.nullable(),
  verdict: Verdict.nullable(),
  artifacts: z.array(Artifact),
  error: CaseError.nullable(),
  /** Earlier cases whose hum overlaps this one (the "relate" step); empty when none or not run. */
  related: z.array(RelatedCase).optional(),
});
export type CaseDetail = z.infer<typeof CaseDetail>;

const OptionalTitle = z.string().trim().min(1).max(200).optional();

export const CreateCaseFromUrlRequest = z.object({
  /** Syntax check only; the API additionally blocks private/loopback targets (SSRF). */
  url: z.url({ protocol: /^https?$/ }).max(2048),
  title: OptionalTitle,
  grid: GridRequest.default('auto'),
  timeHint: TimeRange.optional(),
  /** Claimed place, a code from CLAIM_PLACES. */
  claimPlace: ClaimPlaceCode.optional(),
  /** The recording was presented as unedited. */
  claimUnedited: z.boolean().default(false),
  /** Send a Pushover notification on completion (ignored when Pushover is not configured). */
  notify: z.boolean().default(false),
});
export type CreateCaseFromUrlRequest = z.infer<typeof CreateCaseFromUrlRequest>;

/** Text fields of the multipart upload (POST /api/cases/upload); the file part is "file". */
export const CreateCaseUploadFields = z
  .object({
    title: OptionalTitle,
    grid: GridRequest.default('auto'),
    timeHintFrom: IsoDateTime.optional(),
    timeHintTo: IsoDateTime.optional(),
    claimPlace: ClaimPlaceCode.optional(),
    claimUnedited: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    notify: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
  })
  .refine((f) => (f.timeHintFrom === undefined) === (f.timeHintTo === undefined), {
    message: 'timeHintFrom and timeHintTo must be given together',
    path: ['timeHintTo'],
  })
  .refine(
    (f) =>
      f.timeHintFrom === undefined ||
      f.timeHintTo === undefined ||
      Date.parse(f.timeHintFrom) < Date.parse(f.timeHintTo),
    { message: 'timeHintFrom must be earlier than timeHintTo', path: ['timeHintTo'] },
  );
export type CreateCaseUploadFields = z.infer<typeof CreateCaseUploadFields>;

export const ListCasesQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  /** Opaque cursor from a previous response's nextCursor. */
  cursor: z.string().max(200).optional(),
  /**
   * Comma-separated slugs: lists only those cases, newest first, with no cursor. Reports are
   * reachable by link only, so the full list without this filter needs the admin token.
   */
  slugs: z
    .string()
    .max(100 * 23)
    .transform((v) => v.split(',').filter(Boolean))
    .pipe(z.array(CaseSlug).max(100))
    .optional(),
});
export type ListCasesQuery = z.infer<typeof ListCasesQuery>;

export const ListCasesResponse = z.object({
  items: z.array(CaseSummary),
  nextCursor: z.string().nullable(),
});
export type ListCasesResponse = z.infer<typeof ListCasesResponse>;

export const ReferenceSyncStatus = z.enum(['never', 'syncing', 'ok', 'error']);
export type ReferenceSyncStatus = z.infer<typeof ReferenceSyncStatus>;

export const ReferenceSource = z.object({
  source: z.string(),
  area: z.string(),
  title: z.string(),
  nominalHz: GridHz,
  days: z.int().min(0),
  coverageStartUtc: IsoDateTime.nullable(),
  coverageEndUtc: IsoDateTime.nullable(),
  bytes: z.int().min(0),
  lastSyncAt: IsoDateTime.nullable(),
  status: ReferenceSyncStatus,
  lastError: z.string().nullable(),
});
export type ReferenceSource = z.infer<typeof ReferenceSource>;

export const ReferencesResponse = z.object({
  sources: z.array(ReferenceSource),
  /** When the in-process scheduler will next run `gridrefs sync`; null when disabled. */
  nextSyncAt: IsoDateTime.nullable(),
});
export type ReferencesResponse = z.infer<typeof ReferencesResponse>;

/** GET /api/cases/:slug/excerpt: a stretch of the stored recording, at most 30 s. */
export const ExcerptQuery = z
  .object({
    from: z.coerce.number().min(0),
    to: z.coerce.number().positive(),
  })
  .refine((q) => q.from < q.to && q.to - q.from <= 30, {
    message: 'Ask for at most 30 seconds, with "from" before "to"',
    path: ['to'],
  });
export type ExcerptQuery = z.infer<typeof ExcerptQuery>;

export const ReferenceSeriesQuery = z
  .object({ from: IsoDateTime, to: IsoDateTime })
  .refine((q) => Date.parse(q.from) < Date.parse(q.to), {
    message: '"from" must be earlier than "to"',
    path: ['to'],
  })
  .refine((q) => Date.parse(q.to) - Date.parse(q.from) <= 3 * 3600_000, {
    message: 'At most 3 hours per request',
    path: ['to'],
  });
export type ReferenceSeriesQuery = z.infer<typeof ReferenceSeriesQuery>;

/** GET /api/references/:source/series: a stretch of one archive, as stored. */
export const ReferenceSeries = z.object({
  source: z.string(),
  area: z.string(),
  title: z.string(),
  url: z.string(),
  license: z.string(),
  periodSec: z.number().positive(),
  /** Instant of the first value; values[i] describes [startUtc + i*period, + period). */
  startUtc: IsoDateTime,
  values: z.array(z.number().nullable()),
  /** Day files the values were read from, with their checksums. */
  days: z.array(z.object({ date: IsoDate, sha256: Sha256Hex })),
});
export type ReferenceSeries = z.infer<typeof ReferenceSeries>;

export const HealthResponse = z.object({
  status: z.enum(['ok', 'degraded']),
  version: z.string(),
  uptimeSec: z.number().min(0),
  /** True when running inside a Sprite (the Sprite API socket exists). */
  sprite: z.boolean(),
  checks: z.object({
    db: z.boolean(),
    engine: z.boolean(),
    ffmpeg: z.boolean(),
    referenceSources: z.int().min(0),
  }),
  queue: z.object({
    queued: z.int().min(0),
    running: z.int().min(0),
  }),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

export const PublicConfig = z.object({
  version: z.string(),
  connectors: z.object({
    apify: z.boolean(),
    llm: z.enum(['ollama', 'anthropic']).nullable(),
    box: z.boolean(),
    pushover: z.boolean(),
    /** Recordings dropped into this station's Box inbox folder are picked up as cases. */
    boxIntake: z.boolean().optional(),
    /** Each case's hum is compared with earlier cases through a Pinecone index. */
    pinecone: z.boolean().optional(),
  }),
  limits: z.object({
    maxUploadBytes: z.int().positive(),
    maxDurationSec: z.int().positive(),
  }),
  /** A finished case this station shows on its home page as a worked example. */
  exampleCase: CaseSlug.nullable().optional(),
});
export type PublicConfig = z.infer<typeof PublicConfig>;

/** Every non-2xx response body. */
export const ApiError = z.object({
  statusCode: z.int(),
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
  requestId: z.string().nullable(),
});
export type ApiError = z.infer<typeof ApiError>;

/**
 * Server-sent events on GET /api/cases/:slug/events.
 *  - "case": data is a full CaseDetail, sent on connect and after every change.
 *  - "end":  data is { status }, sent once the case is terminal; the server then closes.
 * A comment line (": ping") is sent every 15 s to keep proxies from closing the stream.
 */
export const SseEventName = z.enum(['case', 'end']);
export type SseEventName = z.infer<typeof SseEventName>;

export const SseEndEvent = z.object({ status: CaseStatus });
export type SseEndEvent = z.infer<typeof SseEndEvent>;
