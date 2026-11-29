import { sql } from 'drizzle-orm';
import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const timestamps = {
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
};

export const cases = sqliteTable(
  'cases',
  {
    id: text('id').primaryKey(),
    sourceType: text('source_type', { enum: ['url', 'upload'] }).notNull(),
    sourceUrl: text('source_url'),
    title: text('title').notNull(),
    status: text('status', { enum: ['queued', 'running', 'completed', 'failed'] }).notNull(),
    gridRequested: text('grid_requested', { enum: ['auto', '50', '60'] }).notNull(),
    timeHintFrom: text('time_hint_from'),
    timeHintTo: text('time_hint_to'),
    notify: integer('notify', { mode: 'boolean' }).notNull().default(false),
    claimPlace: text('claim_place'),
    claimUnedited: integer('claim_unedited', { mode: 'boolean' }).notNull().default(false),
    gridHz: integer('grid_hz'),
    enfDetected: integer('enf_detected', { mode: 'boolean' }),
    headline: text('headline'),
    verdictJson: text('verdict_json'),
    errorStep: text('error_step'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    ...timestamps,
  },
  (t) => [
    index('cases_created_idx').on(sql`${t.createdAt} desc`, t.id),
    index('cases_status_idx').on(t.status),
  ],
);

export const caseSteps = sqliteTable(
  'case_steps',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    caseId: text('case_id')
      .notNull()
      .references(() => cases.id, { onDelete: 'cascade' }),
    step: text('step').notNull(),
    status: text('status', {
      enum: ['pending', 'running', 'succeeded', 'failed', 'skipped'],
    }).notNull(),
    startedAt: text('started_at'),
    finishedAt: text('finished_at'),
    durationMs: integer('duration_ms'),
    detail: text('detail'),
    error: text('error'),
  },
  (t) => [uniqueIndex('case_steps_case_step_uq').on(t.caseId, t.step)],
);

export const media = sqliteTable('media', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  caseId: text('case_id')
    .notNull()
    .unique()
    .references(() => cases.id, { onDelete: 'cascade' }),
  originalFilename: text('original_filename'),
  format: text('format'),
  durationSec: real('duration_sec'),
  originalSampleRate: integer('original_sample_rate'),
  analysisSampleRate: integer('analysis_sample_rate'),
  sizeBytes: integer('size_bytes').notNull(),
  sha256: text('sha256').notNull(),
  fetchedVia: text('fetched_via', { enum: ['upload', 'direct', 'apify', 'box'] }).notNull(),
  storedPath: text('stored_path').notNull(),
  createdAt: text('created_at').notNull(),
});

export const analyses = sqliteTable('analyses', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  caseId: text('case_id')
    .notNull()
    .unique()
    .references(() => cases.id, { onDelete: 'cascade' }),
  engineVersion: text('engine_version').notNull(),
  resultJson: text('result_json').notNull(),
  ...timestamps,
});

export const artifacts = sqliteTable(
  'artifacts',
  {
    id: text('id').primaryKey(),
    caseId: text('case_id')
      .notNull()
      .references(() => cases.id, { onDelete: 'cascade' }),
    kind: text('kind', {
      enum: ['spectrogram', 'enf_curve', 'match_overlay', 'analysis_json', 'evidence_json'],
    }).notNull(),
    path: text('path').notNull(),
    mime: text('mime').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('artifacts_case_kind_uq').on(t.caseId, t.kind),
    index('artifacts_case_idx').on(t.caseId),
  ],
);

export const referenceSources = sqliteTable('reference_sources', {
  source: text('source').primaryKey(),
  area: text('area').notNull(),
  title: text('title').notNull(),
  nominalHz: integer('nominal_hz').notNull(),
  days: integer('days').notNull().default(0),
  coverageStart: text('coverage_start'),
  coverageEnd: text('coverage_end'),
  bytes: integer('bytes').notNull().default(0),
  lastSyncAt: text('last_sync_at'),
  status: text('status', { enum: ['never', 'syncing', 'ok', 'error'] })
    .notNull()
    .default('never'),
  lastError: text('last_error'),
  updatedAt: text('updated_at').notNull(),
});

export const jobs = sqliteTable(
  'jobs',
  {
    id: text('id').primaryKey(),
    type: text('type', { enum: ['case.process', 'refs.sync'] }).notNull(),
    payloadJson: text('payload_json').notNull(),
    status: text('status', { enum: ['queued', 'running', 'succeeded', 'failed'] }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    runAfter: text('run_after').notNull(),
    leaseUntil: text('lease_until'),
    heartbeatAt: text('heartbeat_at'),
    lastError: text('last_error'),
    ...timestamps,
  },
  (t) => [
    index('jobs_status_run_after_idx').on(t.status, t.runAfter),
    index('jobs_status_lease_idx').on(t.status, t.leaseUntil),
  ],
);

/** Every file seen in the Box inbox folder, once per file version. */
export const boxIntake = sqliteTable(
  'box_intake',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    fileId: text('file_id').notNull(),
    /** Box file_version.id, or the sha1 when Box gives no version. */
    versionId: text('version_id').notNull(),
    name: text('name').notNull(),
    sizeBytes: integer('size_bytes'),
    caseId: text('case_id').references(() => cases.id, { onDelete: 'set null' }),
    status: text('status', { enum: ['queued', 'created', 'skipped', 'failed'] }).notNull(),
    reason: text('reason'),
    /** Set once the comment with the verdict has been posted (or tried) on the Box file. */
    reportedAt: text('reported_at'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('box_intake_file_version_uq').on(t.fileId, t.versionId),
    index('box_intake_case_idx').on(t.caseId),
  ],
);

/** Earlier cases whose hum shares a stretch with a case (the "relate" step). */
export const caseRelations = sqliteTable(
  'case_relations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    caseId: text('case_id')
      .notNull()
      .references(() => cases.id, { onDelete: 'cascade' }),
    relatedCaseId: text('related_case_id')
      .notNull()
      .references(() => cases.id, { onDelete: 'cascade' }),
    similarity: real('similarity').notNull(),
    /** This recording's t = 0 lies at offset_sec into the related recording. */
    offsetSec: real('offset_sec').notNull(),
    /** The shared stretch in this recording, seconds from its start. */
    startSec: real('start_sec').notNull(),
    endSec: real('end_sec').notNull(),
    windows: integer('windows').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    index('case_relations_case_idx').on(t.caseId),
    index('case_relations_related_idx').on(t.relatedCaseId),
  ],
);

export type CaseRow = typeof cases.$inferSelect;
export type CaseStepRow = typeof caseSteps.$inferSelect;
export type MediaRow = typeof media.$inferSelect;
export type ArtifactRow = typeof artifacts.$inferSelect;
export type ReferenceSourceRow = typeof referenceSources.$inferSelect;
export type JobRow = typeof jobs.$inferSelect;
export type BoxIntakeRow = typeof boxIntake.$inferSelect;
export type CaseRelationRow = typeof caseRelations.$inferSelect;
