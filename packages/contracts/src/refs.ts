import { z } from 'zod';
import { GridHz, IsoDate, IsoDateTime, Probability, Sha256Hex } from './common.js';
import { ENGINE_SCHEMA_VERSION } from './engine.js';

/**
 * On-disk grid frequency reference format, written by packages/grid-refs and read by the
 * engine's matcher.
 *
 *   <REFS_DIR>/<source>/index.json            RefSourceIndex
 *   <REFS_DIR>/<source>/<YYYY>/<YYYY-MM-DD>.f32
 *
 * Each day file holds exactly 86400 / periodSec little-endian float32 values in Hz, the
 * first sample at 00:00:00 UTC of that day. Missing samples are NaN. index.json is replaced
 * atomically (write to a temp file, then rename) so readers never see a partial index.
 */
export const REFS_FORMAT_VERSION = 1 as const;

export const RefSourceId = z.string().regex(/^[a-z][a-z0-9_]{1,31}$/);
export type RefSourceId = z.infer<typeof RefSourceId>;

export const RefDay = z.object({
  date: IsoDate,
  /** Path relative to the source directory, e.g. 2026/2026-11-28.f32. */
  file: z.string().regex(/^\d{4}\/\d{4}-\d{2}-\d{2}\.f32$/),
  samples: z.int().positive(),
  /** Fraction of samples that are not NaN. */
  validRatio: Probability,
  sha256: Sha256Hex,
});
export type RefDay = z.infer<typeof RefDay>;

export const RefSourceIndex = z.object({
  formatVersion: z.literal(REFS_FORMAT_VERSION),
  source: RefSourceId,
  /** Synchronous area the measurements describe, e.g. GB, Nordic, Continental Europe. */
  area: z.string().min(1),
  nominalHz: GridHz,
  periodSec: z.number().positive(),
  dtype: z.literal('float32le'),
  title: z.string(),
  url: z.url(),
  license: z.string(),
  updatedUtc: IsoDateTime,
  /** Sorted ascending by date, no duplicates. */
  days: z.array(RefDay),
});
export type RefSourceIndex = z.infer<typeof RefSourceIndex>;

export const RefSourceSummary = z.object({
  source: RefSourceId,
  area: z.string(),
  nominalHz: GridHz,
  periodSec: z.number().positive(),
  title: z.string(),
  days: z.int().min(0),
  coverageStartUtc: IsoDateTime.nullable(),
  coverageEndUtc: IsoDateTime.nullable(),
  updatedUtc: IsoDateTime.nullable(),
  bytes: z.int().min(0),
});
export type RefSourceSummary = z.infer<typeof RefSourceSummary>;

/** stdout of `gridrefs list`. Lists every known source, including ones with no data yet. */
export const RefsListResult = z.object({
  schemaVersion: z.literal(ENGINE_SCHEMA_VERSION),
  kind: z.literal('refs_list'),
  sources: z.array(RefSourceSummary),
});
export type RefsListResult = z.infer<typeof RefsListResult>;

export const RefsIngestError = z.object({
  date: IsoDate.nullable(),
  message: z.string(),
});
export type RefsIngestError = z.infer<typeof RefsIngestError>;

/** stdout of `gridrefs ingest`; one element of `gridrefs sync`. */
export const RefsIngestResult = z.object({
  schemaVersion: z.literal(ENGINE_SCHEMA_VERSION),
  kind: z.literal('refs_ingest'),
  source: RefSourceId,
  daysWritten: z.int().min(0),
  daysSkipped: z.int().min(0),
  errors: z.array(RefsIngestError),
  summary: RefSourceSummary,
  timingMs: z.number().min(0),
});
export type RefsIngestResult = z.infer<typeof RefsIngestResult>;

/** stdout of `gridrefs sync`. Exit code 0 even if a single source failed (see errors). */
export const RefsSyncResult = z.object({
  schemaVersion: z.literal(ENGINE_SCHEMA_VERSION),
  kind: z.literal('refs_sync'),
  results: z.array(RefsIngestResult),
  timingMs: z.number().min(0),
});
export type RefsSyncResult = z.infer<typeof RefsSyncResult>;
