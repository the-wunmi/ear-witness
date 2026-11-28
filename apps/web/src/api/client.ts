import {
  ApiError as ApiErrorSchema,
  CaseDetail,
  ListCasesResponse,
  PublicConfig,
  ReferencesResponse,
  type CreateCaseFromUrlRequest,
} from '@ear-witness/contracts';
import type { z } from 'zod';

/** A failed API call, carrying the server's error code when the body followed the contract. */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  readonly requestId: string | null;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
    requestId?: string | null,
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId ?? null;
  }
}

export function errorFromBody(status: number, body: unknown): ApiRequestError {
  const parsed = ApiErrorSchema.safeParse(body);
  if (parsed.success) {
    const { error, requestId } = parsed.data;
    return new ApiRequestError(status, error.code, error.message, error.details, requestId);
  }
  return new ApiRequestError(status, 'http_error', `The server answered with HTTP ${status}.`);
}

function parseWith<S extends z.ZodType>(schema: S, body: unknown, what: string): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiRequestError(
      200,
      'contract_mismatch',
      `The server's ${what} did not match the expected format.`,
      parsed.error.issues,
    );
  }
  return parsed.data;
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text.length === 0) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function request<S extends z.ZodType>(
  schema: S,
  path: string,
  what: string,
  init?: RequestInit,
): Promise<z.infer<S>> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: { Accept: 'application/json', ...init?.headers },
    });
  } catch {
    throw new ApiRequestError(0, 'network', 'Could not reach the Ear Witness server.');
  }
  const body = await readJson(res);
  if (!res.ok) throw errorFromBody(res.status, body);
  return parseWith(schema, body, what);
}

export const api = {
  config: () => request(PublicConfig, '/api/config', 'configuration'),
  references: () => request(ReferencesResponse, '/api/references', 'reference status'),
  getCase: (slug: string, signal?: AbortSignal) =>
    request(
      CaseDetail,
      `/api/cases/${encodeURIComponent(slug)}`,
      'case',
      signal ? { signal } : undefined,
    ),
  listCases: (cursor: string | null, limit = 20) => {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (cursor) qs.set('cursor', cursor);
    return request(ListCasesResponse, `/api/cases?${qs.toString()}`, 'case list');
  },
  createFromUrl: (body: CreateCaseFromUrlRequest) =>
    request(CaseDetail, '/api/cases', 'new case', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
};

export interface UploadFields {
  title?: string;
  grid: 'auto' | '50' | '60';
  timeHintFrom?: string;
  timeHintTo?: string;
  notify: boolean;
}

/**
 * Multipart upload via XMLHttpRequest, because fetch exposes no upload progress.
 * Text fields go before the file part so the server can validate them before streaming the body.
 */
export function uploadCase(
  file: File,
  fields: UploadFields,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<CaseDetail> {
  const form = new FormData();
  if (fields.title) form.append('title', fields.title);
  form.append('grid', fields.grid);
  if (fields.timeHintFrom && fields.timeHintTo) {
    form.append('timeHintFrom', fields.timeHintFrom);
    form.append('timeHintTo', fields.timeHintTo);
  }
  form.append('notify', fields.notify ? 'true' : 'false');
  form.append('file', file, file.name);

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/cases/upload');
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.responseType = 'text';
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new ApiRequestError(0, 'network', 'The upload was interrupted.'));
    xhr.onabort = () => reject(new ApiRequestError(0, 'aborted', 'The upload was cancelled.'));
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = xhr.responseText ? (JSON.parse(xhr.responseText) as unknown) : null;
      } catch {
        body = null;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(errorFromBody(xhr.status, body));
        return;
      }
      try {
        resolve(parseWith(CaseDetail, body, 'new case'));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(form);
  });
}

/** Message suitable for showing to the user, with field-level detail for validation failures. */
export function describeError(err: unknown): string {
  if (err instanceof ApiRequestError) {
    if (err.code === 'validation_failed' && Array.isArray(err.details)) {
      const first = err.details[0] as { message?: unknown; path?: unknown } | undefined;
      if (first && typeof first.message === 'string') {
        const path =
          Array.isArray(first.path) && first.path.length > 0 ? `${first.path.join('.')}: ` : '';
        return `${path}${first.message}`;
      }
    }
    if (err.code === 'rate_limited')
      return 'Too many requests from this address. Wait a little and try again.';
    if (err.code === 'payload_too_large') return 'That file is larger than this station accepts.';
    if (err.code === 'unsupported_media')
      return 'That file type is not an audio or video recording this station can read.';
    return err.message;
  }
  if (err instanceof Error) return err.message;
  return 'Something went wrong.';
}
