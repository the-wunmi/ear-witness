import { timingSafeEqual } from 'node:crypto';
import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { AppError } from './errors';

/** Throws 401 unless the request carries Bearer ADMIN_TOKEN; with no token configured, always. */
export function assertAdmin(config: AppConfig, req: FastifyRequest): void {
  const expected = config.adminToken;
  const header = req.headers.authorization;
  const supplied = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!expected) {
    throw new AppError('unauthorized', 'Admin endpoints are disabled (ADMIN_TOKEN not set)', 401);
  }
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new AppError('unauthorized', 'Missing or invalid admin token', 401);
  }
}

/** Bearer ADMIN_TOKEN. With no token configured, admin endpoints are disabled (401). */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    assertAdmin(this.config, context.switchToHttp().getRequest<FastifyRequest>());
    return true;
  }
}
