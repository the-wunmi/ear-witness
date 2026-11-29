import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from './client';

export const queryKeys = {
  config: ['config'] as const,
  references: ['references'] as const,
  cases: ['cases'] as const,
  case: (slug: string) => ['case', slug] as const,
  series: (source: string, from: string, to: string) => ['series', source, from, to] as const,
};

export function useConfig() {
  return useQuery({ queryKey: queryKeys.config, queryFn: api.config, staleTime: 5 * 60_000 });
}

export function useReferences() {
  return useQuery({
    queryKey: queryKeys.references,
    queryFn: api.references,
    staleTime: 30_000,
    refetchInterval: (q) =>
      q.state.data?.sources.some((s) => s.status === 'syncing') ? 5_000 : 60_000,
  });
}

/** The cases created or opened in this browser; the server lists no others. */
export function useMyCases(slugs: string[]) {
  return useQuery({
    queryKey: [...queryKeys.cases, slugs.join(',')],
    queryFn: () => api.listCases(slugs),
    enabled: slugs.length > 0,
    placeholderData: keepPreviousData,
    refetchInterval: (q) =>
      q.state.data?.items.some((c) => c.status === 'queued' || c.status === 'running')
        ? 5_000
        : false,
  });
}

export function useReferenceSeries(source: string | null, from: string | null, to: string | null) {
  return useQuery({
    queryKey: queryKeys.series(source ?? '', from ?? '', to ?? ''),
    queryFn: () => api.referenceSeries(source!, from!, to!),
    enabled: !!source && !!from && !!to,
    staleTime: Infinity,
    retry: 2,
    retryDelay: 1_500,
  });
}

/** A finished case shown on the home page as a worked example; never polled. */
export function useExampleCase(slug: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.case(slug ?? ''),
    queryFn: ({ signal }) => api.getCase(slug!, signal),
    enabled: !!slug,
    staleTime: 5 * 60_000,
    retry: false,
  });
}
