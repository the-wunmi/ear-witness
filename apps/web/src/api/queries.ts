import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from './client';

export const queryKeys = {
  config: ['config'] as const,
  references: ['references'] as const,
  cases: ['cases'] as const,
  case: (slug: string) => ['case', slug] as const,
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
