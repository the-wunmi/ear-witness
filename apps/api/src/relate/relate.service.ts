import { Injectable } from '@nestjs/common';
import type { AnalyzeResult } from '@ear-witness/contracts';
import { CasesRepository, type RelationInput } from '../cases/cases.repository';
import { PineconeService, type HumRecord } from '../connectors/pinecone.service';
import type { CaseRow } from '../db/schema';
import {
  bandPass,
  candidatesFrom,
  distinctStretches,
  HUM,
  type HumHit,
  humSeries,
  isShared,
  queryWindows,
  type SharedStretch,
  storedWindows,
  verifyOffset,
} from './hum-vectors';

export interface RelateOutcome {
  status: 'succeeded' | 'skipped';
  detail: string;
}

const QUERY_CONCURRENCY = 4;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Compares a case's hum with earlier cases: queries Pinecone with a few two-minute windows,
 * checks each earlier case that several windows point to by lining up the two traces here,
 * records what holds up, then adds this case's windows to the index for later cases.
 */
@Injectable()
export class RelateService {
  constructor(
    private readonly repo: CasesRepository,
    private readonly pinecone: PineconeService,
  ) {}

  get enabled(): boolean {
    return this.pinecone.enabled;
  }

  async run(c: CaseRow, analysis: AnalyzeResult): Promise<RelateOutcome> {
    const skip = (why: string): RelateOutcome => ({
      status: 'skipped',
      detail: `Not compared with earlier recordings: ${why}`,
    });
    if (!this.pinecone.enabled) return skip('the Pinecone connector is off');
    const hz = analysis.grid.nominalHz;
    const series = humSeries(analysis);
    if (hz === null || !series) return skip('no hum trace to compare');
    if (series.values.length < HUM.minSharedSec)
      return skip(`under ${HUM.minSharedSec / 60} minutes of hum`);
    const queries = queryWindows(series);
    if (!queries.length) return skip('the hum is too steady or too faint to tell apart');

    const hits: HumHit[] = [];
    const filter = { gridHz: { $eq: hz }, caseSlug: { $ne: c.id } };
    await pool(queries, QUERY_CONCURRENCY, async (q, i) => {
      for (const m of await this.pinecone.query(q.values, filter)) {
        if (m.metadata.caseSlug === c.id || m.metadata.gridHz !== hz) continue;
        hits.push({
          query: i,
          caseSlug: m.metadata.caseSlug,
          offsetSec: m.metadata.startSec - q.startSec,
          score: m.score,
        });
      }
    });

    const related: RelationInput[] = [];
    const selfBand = bandPass(series.values);
    const byCase = new Map<string, number[]>();
    for (const cand of candidatesFrom(hits)) {
      byCase.set(cand.caseSlug, [...(byCase.get(cand.caseSlug) ?? []), cand.offsetSec]);
    }
    for (const [slug, offsets] of byCase) {
      const other = this.repo.find(slug) ? this.repo.findAnalysis(slug) : null;
      const otherSeries = other && other.grid.nominalHz === hz ? humSeries(other) : null;
      if (!otherSeries) continue;
      const bands = { self: selfBand, other: bandPass(otherSeries.values) };
      const found = offsets
        .map((o) => verifyOffset(series, otherSeries, o, bands))
        .filter((s): s is SharedStretch => s !== null && isShared(s));
      for (const s of distinctStretches(found)) related.push({ slug, ...s });
    }
    this.repo.saveRelations(c.id, related);

    const createdAt = new Date().toISOString();
    const records: HumRecord[] = storedWindows(series).map((w) => ({
      id: `${c.id}:${w.startSec}`,
      values: w.values,
      metadata: { caseSlug: c.id, startSec: w.startSec, gridHz: hz, createdAt },
    }));
    await this.pinecone.upsert(records);

    const cases = new Set(related.map((r) => r.slug)).size;
    const finding = cases
      ? `${plural(cases, 'earlier case')} ${cases === 1 ? 'shares' : 'share'} hum with this one`
      : 'no earlier case shares this hum';
    return {
      status: 'succeeded',
      detail: `Compared ${plural(queries.length, 'two-minute stretch', 'two-minute stretches')} with earlier recordings: ${finding}; ${plural(records.length, 'window')} added to the index`,
    };
  }
}

async function pool<T>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
}
