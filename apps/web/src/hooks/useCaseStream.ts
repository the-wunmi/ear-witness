import { CaseDetail, TERMINAL_CASE_STATUSES, type CaseStatus } from '@ear-witness/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { queryKeys } from '../api/queries';

export type LiveMode = 'connecting' | 'stream' | 'polling' | 'idle';

const POLL_MS = 2_000;

export function isTerminal(status: CaseStatus | undefined): boolean {
  return status !== undefined && TERMINAL_CASE_STATUSES.includes(status);
}

/**
 * Loads a case and keeps it live while it runs: Server-Sent Events first, polling every
 * 2 s if the stream cannot be opened or drops. The query cache is the single source of truth.
 */
export function useCaseStream(slug: string) {
  const queryClient = useQueryClient();
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const [openFor, setOpenFor] = useState<string | null>(null);
  const streamFailed = typeof EventSource === 'undefined' || failedFor === slug;
  const streamOpen = openFor === slug;

  const query = useQuery({
    queryKey: queryKeys.case(slug),
    queryFn: ({ signal }) => api.getCase(slug, signal),
    retry: (count, err) =>
      !(err instanceof Error && 'status' in err && err.status === 404) && count < 2,
    refetchInterval: (q) => (streamFailed && !isTerminal(q.state.data?.status) ? POLL_MS : false),
  });

  const status = query.data?.status;
  const terminal = isTerminal(status);
  const hasData = query.data !== undefined;

  useEffect(() => {
    if (!hasData || terminal || streamFailed) return;
    const source = new EventSource(`/api/cases/${encodeURIComponent(slug)}/events`);
    source.onopen = () => setOpenFor(slug);
    source.addEventListener('case', (e) => {
      try {
        const parsed = CaseDetail.safeParse(JSON.parse((e as MessageEvent<string>).data));
        if (parsed.success) queryClient.setQueryData(queryKeys.case(slug), parsed.data);
      } catch {
        // A malformed frame is ignored; the next frame or the poll fallback repairs state.
      }
    });
    source.addEventListener('end', () => {
      source.close();
      setOpenFor(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.case(slug) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.cases });
    });
    source.onerror = () => {
      source.close();
      setOpenFor(null);
      setFailedFor(slug);
    };
    return () => {
      source.close();
      setOpenFor(null);
    };
  }, [slug, hasData, terminal, streamFailed, queryClient]);

  let mode: LiveMode = 'idle';
  if (!terminal && hasData) mode = streamFailed ? 'polling' : streamOpen ? 'stream' : 'connecting';

  return { ...query, mode };
}
