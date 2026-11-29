import { CaseSlug } from '@ear-witness/contracts';
import { useMemo, useSyncExternalStore } from 'react';

const KEY = 'ear-witness:cases';
const LIMIT = 100;
const listeners = new Set<() => void>();

function read(): string {
  try {
    return localStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}

/** Remembers a case in this browser, newest first. Nothing leaves the browser. */
export function rememberCase(slug: string): void {
  if (!CaseSlug.safeParse(slug).success) return;
  const now = read().split(',').filter(Boolean);
  if (now[0] === slug) return;
  const next = [slug, ...now.filter((s) => s !== slug)].slice(0, LIMIT);
  try {
    localStorage.setItem(KEY, next.join(','));
  } catch {
    return;
  }
  listeners.forEach((l) => l());
}

export function forgetCase(slug: string): void {
  const next = read()
    .split(',')
    .filter((s) => s && s !== slug);
  try {
    localStorage.setItem(KEY, next.join(','));
  } catch {
    return;
  }
  listeners.forEach((l) => l());
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) l();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', onStorage);
  };
}

export function useMySlugs(): string[] {
  const raw = useSyncExternalStore(subscribe, read, () => '');
  return useMemo(
    () =>
      raw
        .split(',')
        .filter((s) => CaseSlug.safeParse(s).success)
        .slice(0, LIMIT),
    [raw],
  );
}
