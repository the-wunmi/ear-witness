import { access, constants } from 'node:fs/promises';
import { Inject, Injectable } from '@nestjs/common';
import {
  type AnalyzeResult,
  AnalyzeResult as AnalyzeResultSchema,
  EngineError,
  type GridRequest,
  type MatchCommandResult,
  MatchCommandResult as MatchCommandResultSchema,
  type TimeRange,
} from '@ear-witness/contracts';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { AppError } from '../common/errors';
import { lastLine, runProcess } from '../common/process';

const VersionOutput = z.object({ version: z.string() });

/**
 * Runs an engine-style CLI (JSON on stdout, logs on stderr, EngineError on non-zero exit)
 * and validates its output.
 */
export async function runJsonCli<T extends z.ZodType>(
  bin: string,
  args: string[],
  schema: T,
  opts: { timeoutMs: number; label: string; signal?: AbortSignal },
): Promise<z.output<T>> {
  let res;
  try {
    res = await runProcess(bin, args, { timeoutMs: opts.timeoutMs, signal: opts.signal });
  } catch (err) {
    throw new AppError(
      `${opts.label}_unavailable`,
      `Could not start ${opts.label} (${bin}): ${(err as Error).message}`,
      500,
    );
  }
  if (res.timedOut) {
    throw new AppError(
      `${opts.label}_timeout`,
      `${opts.label} did not finish within ${Math.round(opts.timeoutMs / 1000)} s`,
      504,
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    throw new AppError(
      `${opts.label}_bad_output`,
      `${opts.label} exited ${res.code ?? res.signal} without JSON output: ${lastLine(res.stderr)}`,
      500,
    );
  }
  if (res.code !== 0) {
    const err = EngineError.safeParse(json);
    if (err.success) {
      throw new AppError(err.data.error.code, err.data.error.message, res.code === 2 ? 422 : 500);
    }
    throw new AppError(`${opts.label}_failed`, `${opts.label} exited ${res.code}`, 500);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new AppError(
      `${opts.label}_contract_violation`,
      `${opts.label} output does not match the contract: ${parsed.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`,
      500,
    );
  }
  return parsed.data;
}

@Injectable()
export class EngineService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  analyze(
    wav: string,
    outDir: string,
    grid: GridRequest,
    signal?: AbortSignal,
  ): Promise<AnalyzeResult> {
    return runJsonCli(
      this.config.enfBin,
      ['analyze', wav, '--out', outDir, '--grid', grid],
      AnalyzeResultSchema,
      { timeoutMs: this.config.engineTimeoutMs, label: 'engine', signal },
    );
  }

  match(
    analysisJson: string,
    outDir: string,
    range: TimeRange | null,
    signal?: AbortSignal,
  ): Promise<MatchCommandResult> {
    const args = ['match', analysisJson, '--refs', this.config.refsDir, '--out', outDir];
    if (range) args.push('--from', range.from, '--to', range.to);
    return runJsonCli(this.config.enfBin, args, MatchCommandResultSchema, {
      timeoutMs: this.config.engineTimeoutMs,
      label: 'engine',
      signal,
    });
  }

  async version(): Promise<string | null> {
    try {
      await access(this.config.enfBin, constants.X_OK);
      const out = await runJsonCli(this.config.enfBin, ['version'], VersionOutput, {
        timeoutMs: 30_000,
        label: 'engine',
      });
      return out.version;
    } catch {
      return null;
    }
  }
}
