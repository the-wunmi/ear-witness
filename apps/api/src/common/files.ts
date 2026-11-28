import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';

export async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export async function fileInfo(file: string): Promise<{ sizeBytes: number; sha256: string }> {
  const [st, sha256] = await Promise.all([stat(file), sha256File(file)]);
  return { sizeBytes: st.size, sha256 };
}

/** Keeps [A-Za-z0-9._-], at most 100 chars, never empty or dot-only. */
export function sanitizeFilename(name: string | undefined | null, fallback = 'input'): string {
  const base = (name ?? '').split(/[\\/]/).pop() ?? '';
  let clean = base.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '');
  if (clean.length > 100) {
    const dot = clean.lastIndexOf('.');
    const ext = dot > 0 && clean.length - dot <= 10 ? clean.slice(dot) : '';
    clean = clean.slice(0, 100 - ext.length) + ext;
  }
  return clean.length === 0 || /^[._-]+$/.test(clean) ? fallback : clean;
}

export const MEDIA_EXTENSIONS = new Set([
  'wav',
  'mp3',
  'm4a',
  'aac',
  'flac',
  'ogg',
  'oga',
  'opus',
  'wma',
  'aif',
  'aiff',
  'amr',
  '3gp',
  'mp4',
  'm4v',
  'mov',
  'mkv',
  'webm',
  'avi',
  'wmv',
  'flv',
  'ts',
  'mts',
  'mpeg',
  'mpg',
]);

export function hasMediaExtension(name: string): boolean {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(name);
  return m !== null && MEDIA_EXTENSIONS.has(m[1]!.toLowerCase());
}

export function isMediaMime(mime: string | undefined | null): boolean {
  if (!mime) return false;
  const m = mime.toLowerCase().split(';')[0]!.trim();
  return m.startsWith('audio/') || m.startsWith('video/');
}
