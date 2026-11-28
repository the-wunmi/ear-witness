import { type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { ThrottlerModuleOptions } from '@nestjs/throttler';
import type { AppConfig } from '../config/config';

const CASE_CREATE = 'ear-witness:case-create';

/** Marks an endpoint that creates a case; it gets the stricter hourly limit. */
export const CaseCreateRoute = () => SetMetadata(CASE_CREATE, true);

const isCaseCreate = (ctx: ExecutionContext): boolean =>
  Reflect.getMetadata(CASE_CREATE, ctx.getHandler()) === true;

export function throttlerOptions(config: AppConfig): ThrottlerModuleOptions {
  return {
    throttlers: [
      { name: 'default', ttl: 60_000, limit: 120 },
      {
        name: 'case-create',
        ttl: 60 * 60_000,
        limit: config.caseCreateRatePerHour,
        skipIf: (ctx) => !isCaseCreate(ctx),
      },
    ],
  };
}
