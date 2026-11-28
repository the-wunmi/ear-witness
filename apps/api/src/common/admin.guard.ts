import { timingSafeEqual } from 'node:crypto';
import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { AppError } from './errors';

/** Bearer ADMIN_TOKEN. With no token configured, admin endpoints are disabled (401). */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = this.config.adminToken;
    const header = context.switchToHttp().getRequest<FastifyRequest>().headers.authorization;
    const supplied = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!expected) {
      throw new AppError('unauthorized', 'Admin endpoints are disabled (ADMIN_TOKEN not set)', 401);
    }
    const a = Buffer.from(supplied);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new AppError('unauthorized', 'Missing or invalid admin token', 401);
    }
    return true;
  }
}
