import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CaseDetail } from '@ear-witness/contracts';
import { queryKeys } from '../src/api/queries';
import { Layout } from '../src/components/Layout';
import { CasePage } from '../src/pages/CasePage';
import { HomePage } from '../src/pages/HomePage';
import { analysisFixture, caseFixture } from './fixtures';

afterEach(() => vi.unstubAllGlobals());

function renderAt(path: string, seed?: CaseDetail) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  if (seed) client.setQueryData(queryKeys.case(seed.slug), seed);
  const router = createMemoryRouter(
    [
      {
        element: <Layout />,
        children: [
          { path: '/', element: <HomePage /> },
          { path: '/cases/:slug', element: <CasePage /> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe('case page', () => {
  it('renders the evidence card for a completed case with an edit', () => {
    const c = caseFixture();
    renderAt(`/cases/${c.slug}`, c);
    expect(screen.getByRole('heading', { level: 1, name: c.title })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: c.verdict!.headline })).toBeInTheDocument();
    expect(document.querySelector('.gridbadge__value')).toHaveTextContent('50 Hz');
    expect(screen.getByRole('heading', { name: 'Probable edits found' })).toBeInTheDocument();
    const chart = screen.getByRole('img', { name: 'Electrical network frequency' });
    expect(chart.querySelectorAll('.chart__marker')).toHaveLength(1);
    const edits = screen.getByRole('table', { name: 'Probable edit points' });
    expect(within(edits).getByText('1:14.0')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Raw analysis JSON' })).toHaveAttribute(
      'href',
      `/api/cases/${c.slug}/analysis.json`,
    );
  });

  it('shows each piece between splices with the measured jump', () => {
    const a = analysisFixture();
    const cand = {
      rank: 1,
      startUtc: '2026-10-15T13:20:04.000Z',
      endUtc: '2026-10-15T13:21:14.000Z',
      source: 'gb_neso',
      area: 'Great Britain',
      correlation: 0.998,
      rmseHz: 0.0024,
      zScore: 9.5,
      confidence: 0.98,
    };
    a.match = {
      status: 'inconclusive',
      reason: 'weak_peak',
      nominalHz: 50,
      searched: [],
      candidates: [cand],
      overlay: null,
      segments: [
        {
          startSec: 0,
          endSec: 74,
          status: 'matched',
          reason: null,
          candidate: cand,
          shiftSec: null,
        },
        {
          startSec: 74,
          endSec: 128,
          status: 'matched',
          reason: null,
          candidate: { ...cand, startUtc: '2026-10-15T13:23:23.000Z' },
          shiftSec: 120.1,
        },
      ],
    };
    const c = caseFixture({ analysis: a });
    renderAt(`/cases/${c.slug}`, c);
    const table = screen.getByRole('table', {
      name: 'Reference time matched for each stretch of audio',
    });
    expect(within(table).getByText('first matched piece')).toBeInTheDocument();
    // startUtc is aligned with the piece's first frame centre (4 s in); the table shows 0:00.
    expect(within(table).getByText('2026-10-15 13:20:00 UTC')).toBeInTheDocument();
    expect(within(table).getByText('+2:00 (material missing)')).toBeInTheDocument();
  });

  it('explains a recording with no ENF instead of showing a trace', () => {
    const c = caseFixture({ gridHz: null, enfDetected: false, analysis: analysisFixture(false) });
    renderAt(`/cases/${c.slug}`, c);
    expect(
      screen.getByRole('heading', { name: 'No mains hum in this recording' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('img', { name: 'Electrical network frequency' }),
    ).not.toBeInTheDocument();
    expect(screen.getByText('Undetermined')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Edits not assessed' })).toBeInTheDocument();
  });

  it('shows an explanatory failure state', () => {
    const c = caseFixture({
      status: 'failed',
      gridHz: null,
      enfDetected: null,
      headline: null,
      analysis: null,
      verdict: null,
      artifacts: [],
      error: { step: 'fetch', code: 'unsupported_url', message: 'Not a media URL' },
    });
    renderAt(`/cases/${c.slug}`, c);
    expect(screen.getByRole('alert')).toHaveTextContent(/no media-fetching connector is enabled/);
    expect(screen.getByText('unsupported_url')).toBeInTheDocument();
  });
});

describe('home page', () => {
  function stubApi(created: CaseDetail) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      if (url === '/api/config')
        return json({
          version: '0.1.0',
          connectors: { apify: false, llm: null, box: false, pushover: false },
          limits: { maxUploadBytes: 524288000, maxDurationSec: 3600 },
        });
      if (url === '/api/references') return json({ sources: [], nextSyncAt: null });
      if (url === '/api/cases' && init?.method === 'POST') return json(created, 201);
      return json(created);
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('rejects a non-http link before calling the API', async () => {
    const fetchMock = stubApi(caseFixture());
    renderAt('/');
    await userEvent.type(screen.getByLabelText('Recording link'), 'ftp://example.com/a.wav');
    await userEvent.click(screen.getByRole('button', { name: 'Open case' }));
    expect(screen.getByRole('alert')).toHaveTextContent('must start with http');
    expect(
      fetchMock.mock.calls.some(([u, i]) => String(u) === '/api/cases' && i?.method === 'POST'),
    ).toBe(false);
  });

  it('creates a case from a link and navigates to it', async () => {
    const created = caseFixture({
      status: 'queued',
      steps: [],
      analysis: null,
      verdict: null,
      artifacts: [],
      media: null,
      gridHz: null,
      enfDetected: null,
      headline: null,
    });
    const fetchMock = stubApi(created);
    const router = renderAt('/');
    await userEvent.type(screen.getByLabelText('Recording link'), 'https://example.com/clip.mp4');
    await userEvent.click(screen.getByRole('button', { name: 'Open case' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/cases/${created.slug}`));
    const post = fetchMock.mock.calls.find(
      ([u, i]) => String(u) === '/api/cases' && i?.method === 'POST',
    );
    expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
      url: 'https://example.com/clip.mp4',
      grid: 'auto',
      notify: false,
    });
  });

  it('tells the truth when the station holds no 60 Hz archive', async () => {
    stubApi(caseFixture());
    renderAt('/');
    expect(await screen.findByText(/No 60 Hz archive on this station/)).toBeInTheDocument();
  });
});
