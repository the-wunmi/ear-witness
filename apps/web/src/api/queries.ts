import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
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

export function useCaseList() {
  return useInfiniteQuery({
    queryKey: queryKeys.cases,
    queryFn: ({ pageParam }) => api.listCases(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
}

export function useReferenceSeries(source: string | null, from: string | null, to: string | null) {
  return useQuery({
    queryKey: queryKeys.series(source ?? '', from ?? '', to ?? ''),
    queryFn: () => api.referenceSeries(source!, from!, to!),
    enabled: !!source && !!from && !!to,
    staleTime: Infinity,
    retry: false,
  });
}
