import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { ApiError } from '@ear-witness/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { AppError } from './errors';

const CODE_BY_STATUS: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  405: 'method_not_allowed',
  406: 'not_acceptable',
  409: 'conflict',
  413: 'payload_too_large',
  415: 'unsupported_media',
  429: 'rate_limited',
};

interface FastifyLikeError {
  statusCode?: number;
  code?: string;
  message?: string;
}

/**
 * Maps every error to the ApiError shape (5xx details are logged, never leaked). Unmatched
 * non-API GETs fall back to the SPA's index.html so client-side routes deep-link.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');
  private readonly spaIndex: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.spaIndex = path.join(config.webDist, 'index.html');
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const reply = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();
    if (exception instanceof NotFoundException && this.isSpaRoute(request) && !reply.sent) {
      void reply
        .status(200)
        .type('text/html; charset=utf-8')
        .header('cache-control', 'no-cache')
        .send(createReadStream(this.spaIndex));
      return;
    }
    const body = this.toBody(exception, request?.id ?? null);
    if (body.statusCode >= 500) {
      this.logger.error(
        { err: exception, requestId: body.requestId },
        exception instanceof Error ? exception.message : 'Unhandled error',
      );
    }
    if (reply.sent) return;
    void reply.status(body.statusCode).header('content-type', 'application/json').send(body);
  }

  private isSpaRoute(request: FastifyRequest | undefined): boolean {
    if (!request || (request.method !== 'GET' && request.method !== 'HEAD')) return false;
    const url = request.url.split('?')[0] ?? '';
    if (url === '/api' || url.startsWith('/api/') || path.extname(url) !== '') return false;
    return existsSync(this.spaIndex);
  }

  private toBody(exception: unknown, requestId: string | null): ApiError {
    if (exception instanceof AppError) {
      const statusCode = exception.statusCode;
      return {
        statusCode,
        error: {
          code: exception.code,
          message: statusCode >= 500 ? 'Internal server error' : exception.message,
          ...(exception.details !== undefined && statusCode < 500
            ? { details: exception.details }
            : {}),
        },
        requestId,
      };
    }
    if (exception instanceof ThrottlerException) {
      return {
        statusCode: 429,
        error: { code: 'rate_limited', message: 'Too many requests, slow down' },
        requestId,
      };
    }
    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      const res = exception.getResponse();
      const message =
        typeof res === 'string'
          ? res
          : typeof (res as { message?: unknown }).message === 'string'
            ? (res as { message: string }).message
            : exception.message;
      return {
        statusCode,
        error: {
          code: CODE_BY_STATUS[statusCode] ?? (statusCode >= 500 ? 'internal' : 'bad_request'),
          message: statusCode >= 500 ? 'Internal server error' : message,
        },
        requestId,
      };
    }
    const fe = exception as FastifyLikeError;
    if (typeof fe?.statusCode === 'number' && fe.statusCode >= 400 && fe.statusCode < 500) {
      return {
        statusCode: fe.statusCode,
        error: {
          code: CODE_BY_STATUS[fe.statusCode] ?? 'bad_request',
          message: fe.message ?? 'Bad request',
        },
        requestId,
      };
    }
    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      error: { code: 'internal', message: 'Internal server error' },
      requestId,
    };
  }
}
