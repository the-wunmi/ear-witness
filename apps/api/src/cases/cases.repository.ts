import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  type AnalyzeResult,
  AnalyzeResult as AnalyzeResultSchema,
  briefOf,
  type Claim,
  type ArtifactKind,
  type CaseDetail,
  type CaseStatus,
  type CaseSummary,
  type GridRequest,
  PIPELINE_STEPS,
  type RelatedCase,
  type StepName,
  type StepStatus,
  type TimeRange,
  Verdict,
} from '@ear-witness/contracts';
import { and, asc, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { CaseEvents } from '../core/case-events';
import { DATABASE, type DatabaseHandle } from '../db/database';
import {
  analyses,
  artifacts,
  caseRelations,
  type CaseRow,
  caseSteps,
  cases,
  jobs,
  media,
  type MediaRow,
} from '../db/schema';
import { newArtifactId } from '../common/ids';
import { nowIso } from '../common/time';

export interface NewCase {
  id: string;
  sourceType: 'url' | 'upload';
  sourceUrl: string | null;
  title: string;
  gridRequested: GridRequest;
  timeHint: TimeRange | null;
  claimPlace: string | null;
  claimUnedited: boolean;
  notify: boolean;
}

export type MediaInput = Omit<MediaRow, 'id' | 'caseId' | 'createdAt'>;

/** A relation as the station stores it: the earlier case is kept internally, never returned. */
export type RelationInput = Omit<RelatedCase, 'createdAt'> & { slug: string };

/** All persistence for cases and their children; every mutation emits a case event. */
@Injectable()
export class CasesRepository {
  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly events: CaseEvents,
  ) {}

  private get db() {
    return this.database.db;
  }

  caseDir(slug: string): string {
    return path.join(this.config.casesDir, slug);
  }

  insert(c: NewCase): void {
    const now = nowIso();
    this.db.transaction((tx) => {
      tx.insert(cases)
        .values({
          id: c.id,
          sourceType: c.sourceType,
          sourceUrl: c.sourceUrl,
          title: c.title,
          status: 'queued',
          gridRequested: c.gridRequested,
          timeHintFrom: c.timeHint?.from ?? null,
          timeHintTo: c.timeHint?.to ?? null,
          claimPlace: c.claimPlace,
          claimUnedited: c.claimUnedited,
          notify: c.notify,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      tx.insert(caseSteps)
        .values(PIPELINE_STEPS.map((step) => ({ caseId: c.id, step, status: 'pending' as const })))
        .run();
    });
  }

  find(slug: string): CaseRow | undefined {
    return this.db.select().from(cases).where(eq(cases.id, slug)).get();
  }

  update(slug: string, patch: Partial<Omit<CaseRow, 'id' | 'createdAt'>>): void {
    this.db
      .update(cases)
      .set({ ...patch, updatedAt: nowIso() })
      .where(eq(cases.id, slug))
      .run();
    this.events.emit(slug);
  }

  setStatus(slug: string, status: CaseStatus): void {
    this.update(slug, { status });
  }

  stepStatuses(slug: string): Map<StepName, StepStatus> {
    const rows = this.db
      .select({ step: caseSteps.step, status: caseSteps.status })
      .from(caseSteps)
      .where(eq(caseSteps.caseId, slug))
      .all();
    return new Map(rows.map((r) => [r.step as StepName, r.status]));
  }

  startStep(slug: string, step: StepName): void {
    this.db
      .update(caseSteps)
      .set({
        status: 'running',
        startedAt: nowIso(),
        finishedAt: null,
        durationMs: null,
        error: null,
        detail: null,
      })
      .where(and(eq(caseSteps.caseId, slug), eq(caseSteps.step, step)))
      .run();
    this.touch(slug);
  }

  finishStep(
    slug: string,
    step: StepName,
    status: Extract<StepStatus, 'succeeded' | 'failed' | 'skipped'>,
    detail: string | null,
    error: string | null = null,
  ): void {
    const row = this.db
      .select({ startedAt: caseSteps.startedAt })
      .from(caseSteps)
      .where(and(eq(caseSteps.caseId, slug), eq(caseSteps.step, step)))
      .get();
    const finishedAt = nowIso();
    const durationMs = row?.startedAt
      ? Math.max(0, Date.parse(finishedAt) - Date.parse(row.startedAt))
      : null;
    this.db
      .update(caseSteps)
      .set({
        status,
        finishedAt,
        durationMs,
        detail: detail?.slice(0, 500) ?? null,
        error: error?.slice(0, 1000) ?? null,
      })
      .where(and(eq(caseSteps.caseId, slug), eq(caseSteps.step, step)))
      .run();
    this.touch(slug);
  }

  /** Marks every step that has not succeeded as pending again (used when a case is retried). */
  resetUnfinishedSteps(slug: string): void {
    this.db
      .update(caseSteps)
      .set({
        status: 'pending',
        startedAt: null,
        finishedAt: null,
        durationMs: null,
        detail: null,
        error: null,
      })
      .where(and(eq(caseSteps.caseId, slug), sql`${caseSteps.status} <> 'succeeded'`))
      .run();
  }

  upsertMedia(slug: string, m: MediaInput): void {
    this.db
      .insert(media)
      .values({ ...m, caseId: slug, createdAt: nowIso() })
      .onConflictDoUpdate({ target: media.caseId, set: m })
      .run();
    this.touch(slug);
  }

  findMedia(slug: string): MediaRow | undefined {
    return this.db.select().from(media).where(eq(media.caseId, slug)).get();
  }

  saveAnalysis(slug: string, result: AnalyzeResult): void {
    const now = nowIso();
    const json = JSON.stringify(result);
    this.db
      .insert(analyses)
      .values({
        caseId: slug,
        engineVersion: result.engineVersion,
        resultJson: json,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: analyses.caseId,
        set: { engineVersion: result.engineVersion, resultJson: json, updatedAt: now },
      })
      .run();
    this.touch(slug);
  }

  findAnalysis(slug: string): AnalyzeResult | null {
    const row = this.db
      .select({ json: analyses.resultJson })
      .from(analyses)
      .where(eq(analyses.caseId, slug))
      .get();
    return row ? AnalyzeResultSchema.parse(JSON.parse(row.json)) : null;
  }

  /** Inserts or replaces the artifact of a kind; `absPath` must be inside DATA_DIR. */
  upsertArtifact(
    slug: string,
    kind: ArtifactKind,
    absPath: string,
    mime: string,
    info: { sizeBytes: number; sha256: string },
  ): void {
    const rel = path.relative(this.config.dataDir, absPath);
    if (rel.startsWith('..') || path.isAbsolute(rel))
      throw new Error(`Artifact outside DATA_DIR: ${absPath}`);
    this.db
      .insert(artifacts)
      .values({
        id: newArtifactId(),
        caseId: slug,
        kind,
        path: rel,
        mime,
        ...info,
        createdAt: nowIso(),
      })
      .onConflictDoUpdate({
        target: [artifacts.caseId, artifacts.kind],
        // A new id gives the new content a new URL: artifact URLs are served as immutable.
        set: { id: newArtifactId(), path: rel, mime, ...info, createdAt: nowIso() },
      })
      .run();
    this.touch(slug);
  }

  deleteArtifact(slug: string, kind: ArtifactKind): void {
    this.db
      .delete(artifacts)
      .where(and(eq(artifacts.caseId, slug), eq(artifacts.kind, kind)))
      .run();
  }

  findArtifact(slug: string, id: string) {
    return this.db
      .select()
      .from(artifacts)
      .where(and(eq(artifacts.caseId, slug), eq(artifacts.id, id)))
      .get();
  }

  artifactPath(rel: string): string {
    return path.join(this.config.dataDir, rel);
  }

  /** Deletes a case, its children (cascade) and any queue entries for it. */
  delete(slug: string): boolean {
    const removed = this.db.transaction((tx) => {
      tx.delete(jobs)
        .where(
          and(
            eq(jobs.type, 'case.process'),
            sql`json_extract(${jobs.payloadJson}, '$.slug') = ${slug}`,
          ),
        )
        .run();
      return tx.delete(cases).where(eq(cases.id, slug)).run().changes;
    });
    this.events.emit(slug);
    return removed > 0;
  }

  /** Replaces the case's related cases with this list. */
  saveRelations(slug: string, list: RelationInput[]): void {
    const now = nowIso();
    this.db.transaction((tx) => {
      tx.delete(caseRelations).where(eq(caseRelations.caseId, slug)).run();
      if (list.length) {
        tx.insert(caseRelations)
          .values(
            list.map((r) => ({
              caseId: slug,
              relatedCaseId: r.slug,
              similarity: r.similarity,
              offsetSec: r.offsetSec,
              startSec: r.startSec,
              endSec: r.endSec,
              windows: r.windows,
              createdAt: now,
            })),
          )
          .run();
      }
    });
    this.touch(slug);
  }

  relationsOf(slug: string): RelatedCase[] {
    return this.db
      .select({
        createdAt: cases.createdAt,
        similarity: caseRelations.similarity,
        offsetSec: caseRelations.offsetSec,
        startSec: caseRelations.startSec,
        endSec: caseRelations.endSec,
        windows: caseRelations.windows,
      })
      .from(caseRelations)
      .innerJoin(cases, eq(cases.id, caseRelations.relatedCaseId))
      .where(eq(caseRelations.caseId, slug))
      .orderBy(asc(caseRelations.startSec), asc(caseRelations.id))
      .all();
  }

  detail(slug: string): CaseDetail | null {
    const row = this.find(slug);
    if (!row) return null;
    const steps = this.db
      .select()
      .from(caseSteps)
      .where(eq(caseSteps.caseId, slug))
      .orderBy(asc(caseSteps.id))
      .all();
    const order = new Map(PIPELINE_STEPS.map((s, i) => [s, i]));
    steps.sort(
      (a, b) => (order.get(a.step as StepName) ?? 0) - (order.get(b.step as StepName) ?? 0),
    );
    const m = this.findMedia(slug);
    const arts = this.db
      .select()
      .from(artifacts)
      .where(eq(artifacts.caseId, slug))
      .orderBy(asc(artifacts.createdAt))
      .all();
    const verdict = row.verdictJson ? Verdict.safeParse(JSON.parse(row.verdictJson)) : null;
    const analysis = this.findAnalysis(slug);

    return {
      ...toSummary(row, analysis),
      file: m ? { name: m.originalFilename, durationSec: m.durationSec } : null,
      gridRequested: row.gridRequested,
      timeHint:
        row.timeHintFrom && row.timeHintTo ? { from: row.timeHintFrom, to: row.timeHintTo } : null,
      steps: steps.map((s) => ({
        step: s.step as StepName,
        status: s.status,
        startedAt: s.startedAt,
        finishedAt: s.finishedAt,
        durationMs: s.durationMs,
        detail: s.detail,
        error: s.error,
      })),
      received: m
        ? {
            filename: m.originalFilename,
            sizeBytes: m.sizeBytes,
            sha256: m.sha256,
            via: m.fetchedVia,
          }
        : null,
      media:
        m && m.durationSec !== null && m.analysisSampleRate !== null
          ? {
              originalFilename: m.originalFilename,
              format: m.format,
              durationSec: m.durationSec,
              originalSampleRate: m.originalSampleRate,
              analysisSampleRate: m.analysisSampleRate,
              sizeBytes: m.sizeBytes,
              sha256: m.sha256,
              fetchedVia: m.fetchedVia,
            }
          : null,
      analysis,
      verdict: verdict?.success ? verdict.data : null,
      artifacts: arts.map((a) => ({
        id: a.id,
        kind: a.kind,
        mime: a.mime,
        sizeBytes: a.sizeBytes,
        sha256: a.sha256,
        url: `/api/cases/${slug}/artifacts/${a.id}`,
      })),
      error:
        row.errorStep && row.errorCode
          ? {
              step: row.errorStep as StepName,
              code: row.errorCode,
              message: row.errorMessage ?? '',
            }
          : null,
      related: this.relationsOf(slug),
    };
  }

  listBySlugs(slugs: string[]): CaseSummary[] {
    if (!slugs.length) return [];
    const rows = this.db
      .select()
      .from(cases)
      .where(inArray(cases.id, slugs))
      .orderBy(desc(cases.createdAt), desc(cases.id))
      .all();
    return this.summaries(rows);
  }

  private summaries(page: CaseRow[]): CaseSummary[] {
    const analysed = page.length
      ? this.db
          .select({ caseId: analyses.caseId, json: analyses.resultJson })
          .from(analyses)
          .where(
            inArray(
              analyses.caseId,
              page.map((r) => r.id),
            ),
          )
          .all()
      : [];
    const byCase = new Map(
      analysed.map((a) => [a.caseId, AnalyzeResultSchema.parse(JSON.parse(a.json))]),
    );
    const files = page.length
      ? this.db
          .select({
            caseId: media.caseId,
            name: media.originalFilename,
            durationSec: media.durationSec,
          })
          .from(media)
          .where(
            inArray(
              media.caseId,
              page.map((r) => r.id),
            ),
          )
          .all()
      : [];
    const fileOf = new Map(
      files.map((f) => [f.caseId, { name: f.name, durationSec: f.durationSec }]),
    );
    return page.map((r) => ({
      ...toSummary(r, byCase.get(r.id) ?? null),
      file: fileOf.get(r.id) ?? null,
    }));
  }

  list(
    limit: number,
    cursor: { createdAt: string; id: string } | null,
  ): { items: CaseSummary[]; next: CaseRow | null } {
    const where = cursor
      ? or(
          lt(cases.createdAt, cursor.createdAt),
          and(eq(cases.createdAt, cursor.createdAt), lt(cases.id, cursor.id)),
        )
      : undefined;
    const rows = this.db
      .select()
      .from(cases)
      .where(where)
      .orderBy(desc(cases.createdAt), desc(cases.id))
      .limit(limit + 1)
      .all();
    const page = rows.slice(0, limit);
    return {
      items: this.summaries(page),
      next: rows.length > limit ? page[page.length - 1]! : null,
    };
  }

  private touch(slug: string): void {
    this.db.update(cases).set({ updatedAt: nowIso() }).where(eq(cases.id, slug)).run();
    this.events.emit(slug);
  }
}

function claimOf(row: CaseRow): Claim | null {
  const time =
    row.timeHintFrom && row.timeHintTo ? { from: row.timeHintFrom, to: row.timeHintTo } : null;
  if (!row.claimPlace && !row.claimUnedited && !time) return null;
  return { place: row.claimPlace, unedited: row.claimUnedited, time };
}

/** The status a failed download got, when its stored message names one ("HTTP 404"). */
function httpStatusOf(message: string | null): number | null {
  const m = /\bHTTP (\d{3})\b/.exec(message ?? '');
  return m ? Number(m[1]) : null;
}

function toSummary(row: CaseRow, analysis: AnalyzeResult | null): CaseSummary {
  return {
    slug: row.id,
    title: row.title,
    sourceType: row.sourceType,
    sourceUrl: row.sourceUrl,
    status: row.status,
    gridHz: row.gridHz === 50 || row.gridHz === 60 ? row.gridHz : null,
    enfDetected: row.enfDetected,
    headline: row.headline,
    claim: claimOf(row),
    brief: analysis ? briefOf(analysis) : null,
    failure:
      row.status === 'failed' && row.errorStep && row.errorCode
        ? {
            step: row.errorStep as StepName,
            code: row.errorCode,
            httpStatus: httpStatusOf(row.errorMessage),
          }
        : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
