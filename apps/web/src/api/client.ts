import {
  ApiError as ApiErrorSchema,
  CaseDetail,
  ListCasesResponse,
  PublicConfig,
  ReferenceSeries,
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
      `The server’s ${what} did not match the expected format.`,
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
  listCases: (slugs: string[]) =>
    request(
      ListCasesResponse,
      `/api/cases?${new URLSearchParams({ slugs: slugs.join(',') }).toString()}`,
      'case list',
    ),
  referenceSeries: (source: string, from: string, to: string) =>
    request(
      ReferenceSeries,
      `/api/references/${encodeURIComponent(source)}/series?${new URLSearchParams({ from, to }).toString()}`,
      'grid record',
    ),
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
  claimPlace?: string;
  claimUnedited: boolean;
  notify: boolean;
}

/** The whole stored recording as AAC, seekable. */
export function audioUrl(slug: string): string {
  return `/api/cases/${encodeURIComponent(slug)}/audio`;
}

export function excerptUrl(slug: string, fromSec: number, toSec: number): string {
  return `/api/cases/${encodeURIComponent(slug)}/excerpt?from=${fromSec.toFixed(1)}&to=${toSec.toFixed(1)}`;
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
  if (fields.claimPlace) form.append('claimPlace', fields.claimPlace);
  form.append('claimUnedited', fields.claimUnedited ? 'true' : 'false');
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

const MESSAGES: Record<string, string> = {
  network: 'Could not reach Ear Witness. Check your connection and try again.',
  aborted: 'Upload cancelled.',
  rate_limited: 'Too many new cases from this address in the last hour. Try again later.',
  payload_too_large:
    'That file is larger than Ear Witness accepts. Trim it to the part in question.',
  unsupported_media: 'That file is not an audio or video recording Ear Witness can read.',
  url_blocked: 'That address points to a private network. Use a public link, or upload the file.',
  unsupported_url: 'That link is not an audio or video file. Download the recording and upload it.',
  validation_failed:
    'Some of the details were not accepted. Check the link, the claim and the time window.',
  contract_mismatch:
    'Ear Witness answered in a form this page does not understand. Reload the page.',
};

/** A sentence to show the user. Never includes validation internals or error codes. */
export function describeError(err: unknown): string {
  if (err instanceof ApiRequestError) {
    return (
      MESSAGES[err.code] ??
      (err.status >= 500
        ? 'Ear Witness had a problem with that request. Try again in a minute.'
        : 'Ear Witness did not accept that request.')
    );
  }
  return 'Something went wrong. Try again.';
}
