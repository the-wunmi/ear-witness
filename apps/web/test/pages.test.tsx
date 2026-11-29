import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CaseDetail } from '@ear-witness/contracts';
import { queryKeys } from '../src/api/queries';
import { Layout } from '../src/components/Layout';
import { CasePage } from '../src/pages/CasePage';
import { CasesPage } from '../src/pages/CasesPage';
import { HomePage } from '../src/pages/HomePage';
import { NotFoundPage } from '../src/pages/NotFoundPage';
import {
  analysisFixture,
  caseFixture,
  referenceSeries,
  repeatedAnalysis,
  sixtyHzAnalysis,
  splicedAnalysis,
} from './fixtures';

afterEach(() => vi.unstubAllGlobals());

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Answers the API calls a page makes; anything unexpected is a 404 in the API's error shape. */
function stubApi(extra: (url: URL, init?: RequestInit) => Response | null = () => null) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, 'http://localhost');
      calls.push(`${init?.method ?? 'GET'} ${url.pathname}`);
      const hit = extra(url, init);
      if (hit) return hit;
      if (url.pathname.endsWith('/series'))
        return json(referenceSeries(url.searchParams.get('from')!, url.searchParams.get('to')!));
      if (url.pathname === '/api/config')
        return json({
          version: '0.1.0',
          connectors: { apify: false, llm: null, box: false, pushover: false },
          limits: { maxUploadBytes: 500_000_000, maxDurationSec: 3600 },
        });
      if (url.pathname === '/api/references') return json({ sources: [], nextSyncAt: null });
      if (url.pathname === '/api/cases') return json({ items: [], nextCursor: null });
      return json(
        { statusCode: 404, error: { code: 'not_found', message: 'nope' }, requestId: null },
        404,
      );
    }),
  );
  return calls;
}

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
          { path: '/cases', element: <CasesPage /> },
          { path: '/cases/:slug', element: <CasePage /> },
          { path: '*', element: <NotFoundPage /> },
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

const spliced = () =>
  caseFixture({
    title: 'Interview recording, said to be unedited',
    analysis: splicedAnalysis(),
    claim: { place: 'GB', unedited: true, time: null },
  });

describe('a spliced, timed report', () => {
  it('quotes the claim and checks each part beside its finding, without stamps', () => {
    stubApi();
    renderAt(`/cases/${spliced().slug}`, spliced());
    expect(
      screen.getByRole('heading', { level: 1, name: 'Interview recording, said to be unedited' }),
    ).toBeInTheDocument();
    expect(document.querySelector('.claimline')).toHaveTextContent(
      'Claim, as entered: recorded in United Kingdom (Great Britain); unedited',
    );
    const table = screen.getByRole('table', { name: 'Findings' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('Place: consistent.');
    expect(rows[1]).toHaveTextContent('Unedited: inconsistent.');
    expect(rows[1]).toHaveClass('is-against');
    expect(rows[0]).not.toHaveClass('is-against');
    expect(rows[3]).toHaveTextContent('Time: not claimed.');
    expect(document.querySelector('.stamp')).toBeNull();
    expect(document.querySelector('.exhibit')).toHaveTextContent('SHA-256');
  });

  it('puts every finding in one table with a computed strength', () => {
    stubApi();
    renderAt(`/cases/${spliced().slug}`, spliced());
    const table = screen.getByRole('table', { name: 'Findings' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getByRole('rowheader').textContent)).toEqual([
      'Which grid?',
      'Was it cut?',
      'What is missing?',
      'When was it recorded?',
    ]);
    expect(rows[1]).toHaveTextContent('Yes, at 5:00');
    expect(rows[1]).toHaveTextContent('above threshold');
    expect(rows[2]).toHaveTextContent('2:00 ±2 s');
    expect(rows[3]).toHaveTextContent('13:20:00 UTC');
    expect(rows[3]).toHaveTextContent('a candidate start');
    expect(within(table).queryByText(/100%/)).toBeNull();
  });

  it('totals every gap and reports repeated audio', () => {
    stubApi();
    const c = caseFixture({ analysis: repeatedAnalysis() });
    renderAt(`/cases/${c.slug}`, c);
    const rows = within(screen.getByRole('table', { name: 'Findings' }))
      .getAllByRole('row')
      .slice(1);
    expect(rows[1]).toHaveTextContent('Yes, 3 times');
    expect(rows[2]).toHaveTextContent('4:00 in 2 gaps');
    expect(rows[2]).toHaveTextContent('each 2:00 ±2 s');
    expect(rows[3]).toHaveTextContent('Is any audio repeated?');
    expect(rows[3]).toHaveTextContent('Yes, at 1 join');
    expect(screen.getByRole('region', { name: 'Pieces' })).toHaveTextContent(
      '−12:00 ±2 s, material repeated',
    );
  });

  it('draws the pieces on the grid record clock with the missing stretch named', async () => {
    const calls = stubApi();
    renderAt(`/cases/${spliced().slug}`, spliced());
    expect(await screen.findByText('2:00 not in the recording')).toBeInTheDocument();
    expect(screen.getByText('13:25:00 to 13:27:00')).toBeInTheDocument();
    expect(calls.some((c) => c.startsWith('GET /api/references/gb_neso/series'))).toBe(true);
  });

  it('lets the reader step through Fig. 1 from the keyboard and jump to the cut', async () => {
    stubApi();
    renderAt(`/cases/${spliced().slug}`, spliced());
    const slider = screen.getByRole('slider', { name: 'Position in the recording' });
    act(() => slider.focus());
    fireEvent.keyDown(slider, { key: 'End' });
    expect(slider).toHaveAttribute('aria-valuetext', expect.stringMatching(/^9:56, /));
    Element.prototype.scrollIntoView = vi.fn();
    await userEvent.click(screen.getByRole('button', { name: 'Show 5:00 on Fig. 1' }));
    expect(slider.getAttribute('aria-valuetext')).toMatch(/^5:0\d, /);
    expect(screen.getByRole('button', { name: 'Play 4:55 to 5:05' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('publishes the thresholds it graded by and the full case id', () => {
    stubApi();
    renderAt(`/cases/${spliced().slug}`, spliced());
    const method = screen.getByRole('region', { name: 'Method and provenance' });
    expect(method).toHaveTextContent('z 10 and 29°');
    expect(method).toHaveTextContent('no error rate is claimed');
    expect(document.querySelector('.report__meta')).toHaveTextContent(spliced().slug);
    expect(screen.getByText(/A cut can be an honest edit/)).toBeInTheDocument();
    expect(screen.getByText(/Speed and clock drift/)).toBeInTheDocument();
  });
});

describe('claims and outcomes', () => {
  it('says when no claim was entered, and keeps red off a cut nobody claimed away', () => {
    stubApi();
    const c = caseFixture({ analysis: splicedAnalysis() });
    renderAt(`/cases/${c.slug}`, c);
    expect(screen.getByText('No claim of place or time was entered.')).toBeInTheDocument();
    expect(document.querySelector('.is-against')).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Claim' })).toBeNull();
  });

  it('contradicts a claimed place on the other grid frequency', () => {
    stubApi();
    const c = caseFixture({
      title: 'Claimed: filmed in Kyiv last night',
      gridHz: 60,
      analysis: sixtyHzAnalysis(),
      claim: { place: 'UA', unedited: false, time: null },
    });
    renderAt(`/cases/${c.slug}`, c);
    const rows = within(screen.getByRole('table', { name: 'Findings' })).getAllByRole('row');
    expect(rows[1]).toHaveTextContent(
      'Place: inconsistent. Ukraine runs at 50 Hz; this recording carries 60 Hz hum.',
    );
    const when = rows[4]!;
    expect(when).toHaveTextContent('Cannot tell');
    expect(when).toHaveTextContent('no grid record for this frequency');
    expect(when).toHaveTextContent('Time: not claimed.');
    expect(screen.getAllByText(/No cut found/).length).toBeGreaterThan(0);
  });

  it('gives a recording without hum one plain block', () => {
    stubApi();
    const c = caseFixture({ gridHz: null, enfDetected: false, analysis: analysisFixture(false) });
    renderAt(`/cases/${c.slug}`, c);
    expect(
      screen.getByRole('heading', { level: 2, name: 'No mains hum in this recording' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/not evidence of fakery/)).toBeInTheDocument();
    expect(screen.getByText(/filtered out on purpose/)).toBeInTheDocument();
    expect(screen.queryByText(/4 to 7 dB/)).toBeNull();
    expect(screen.getByRole('heading', { name: 'What to try' })).toBeInTheDocument();
    expect(screen.getAllByText('Download analysis (JSON)').length).toBeGreaterThan(0);
    expect(screen.queryByRole('heading', { name: 'Was it cut?' })).toBeNull();
  });

  it('explains a failure in plain words, with the code only under technical details', () => {
    stubApi();
    const c = caseFixture({
      title: 'Leaked call',
      status: 'failed',
      sourceType: 'url',
      sourceUrl: 'https://example.com/recordings/leaked-call.mp3',
      analysis: null,
      media: null,
      gridHz: null,
      enfDetected: null,
      brief: null,
      error: { step: 'fetch', code: 'fetch_failed', message: 'The server answered HTTP 404' },
    });
    renderAt(`/cases/${c.slug}`, c);
    expect(screen.getByRole('heading', { level: 2, name: 'No report' })).toBeInTheDocument();
    expect(screen.getByText(/could not be downloaded from that address/)).toHaveTextContent(
      'The server said the file does not exist (HTTP 404).',
    );
    expect(screen.getByText(/Download failed, later steps not run/)).toBeInTheDocument();
    expect(screen.getByText('fetch_failed').closest('section')).toHaveTextContent(
      'Technical details',
    );
    expect(screen.getByRole('link', { name: 'Try another link' })).toBeInTheDocument();
  });

  it('shows real progress while running, with nothing simulated', () => {
    stubApi();
    const base = caseFixture();
    const c = caseFixture({
      status: 'running',
      analysis: null,
      brief: null,
      steps: base.steps.map((s) =>
        s.step === 'fetch' || s.step === 'extract'
          ? s
          : s.step === 'analyze'
            ? { ...s, status: 'running' }
            : { ...s, status: 'pending' },
      ),
    });
    renderAt(`/cases/${c.slug}`, c);
    const steps = screen.getByRole('list', { name: 'Progress' });
    expect(steps).toHaveTextContent('Received ✓');
    expect(steps).toHaveTextContent('Tracing the hum…, in progress');
    expect(screen.getAllByRole('navigation', { name: 'Sections' }).length).toBeGreaterThan(0);
    expect(
      within(screen.getByRole('table', { name: 'Findings, still being worked out' })).getAllByRole(
        'row',
      ),
    ).toHaveLength(5);
    expect(steps).not.toHaveTextContent('Archive');
    expect(screen.getByText(/the link is the report/)).toBeInTheDocument();
  });

  it('turns a malformed link into the no-report page without asking the server', () => {
    const calls = stubApi();
    renderAt('/cases/not-a-real-link');
    expect(
      screen.getByRole('heading', { level: 1, name: 'There is no report at this address.' }),
    ).toBeInTheDocument();
    expect(calls.filter((c) => c.includes('/api/cases/'))).toEqual([]);
  });

  it('turns an unknown link into the same page', async () => {
    stubApi();
    renderAt('/cases/AAAAAAAAAAAAAAAAAAAAAA');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'There is no report at this address.' }),
    ).toBeInTheDocument();
  });
});

describe('home', () => {
  it('checks the form before sending and clears a server error once the link changes', async () => {
    stubApi((url, init) =>
      url.pathname === '/api/cases' && init?.method === 'POST'
        ? json(
            {
              statusCode: 400,
              error: { code: 'url_blocked', message: 'internal reason' },
              requestId: null,
            },
            400,
          )
        : null,
    );
    const user = userEvent.setup();
    renderAt('/');
    await user.click(screen.getByRole('button', { name: 'Analyse' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Paste a link to a recording, or choose a file.',
    );

    const link = screen.getByLabelText('Recording');
    await user.type(link, 'https://10.0.0.1/a.mp3');
    await user.click(screen.getByRole('button', { name: 'Analyse' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That address points to a private network.',
    );
    expect(screen.getByRole('alert')).not.toHaveTextContent('internal reason');
    await user.type(link, 'x');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reads the claimed time as UTC and says so', async () => {
    stubApi();
    const user = userEvent.setup();
    renderAt('/');
    fireEvent.change(screen.getByLabelText('From (UTC)'), {
      target: { value: '2026-10-15 12:00' },
    });
    fireEvent.change(screen.getByLabelText('To (UTC)'), { target: { value: '2026-10-15 16:00' } });
    expect(screen.getByText(/Read as 15 Oct 2026, 12:00 UTC to 16:00 UTC/)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Claimed place'), 'UA');
    expect(screen.getByLabelText('Claimed place')).toHaveValue('UA');
  });

  it('sends the claim with the case', async () => {
    let body: Record<string, unknown> = {};
    stubApi((url, init) => {
      if (url.pathname === '/api/cases' && init?.method === 'POST') {
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return json(caseFixture());
      }
      return null;
    });
    const user = userEvent.setup();
    renderAt('/');
    await user.type(screen.getByLabelText('Recording'), 'https://example.com/a.mp3');
    await user.selectOptions(screen.getByLabelText('Claimed place'), 'UA');
    await user.click(screen.getByLabelText('Presented as one unedited recording'));
    await user.click(screen.getByRole('button', { name: 'Analyse' }));
    await waitFor(() => expect(body).toMatchObject({ claimPlace: 'UA', claimUnedited: true }));
  });
});

describe('cases', () => {
  it('lists only the cases this browser knows, and flags only inconsistent claims', async () => {
    const kyiv = caseFixture({
      slug: 'KyivKyivKyivKyivKyivKy',
      title: 'Claimed: filmed in Kyiv',
      gridHz: 60,
      analysis: sixtyHzAnalysis(),
      claim: { place: 'UA', unedited: false, time: null },
    });
    const cut = caseFixture({ analysis: repeatedAnalysis(), title: 'Interview' });
    localStorage.setItem('ear-witness:cases', [kyiv.slug, cut.slug].join(','));
    let asked = '';
    stubApi((url) => {
      if (url.pathname !== '/api/cases') return null;
      asked = url.searchParams.get('slugs') ?? '';
      return json({
        items: [kyiv, cut].map(
          ({
            slug,
            title,
            sourceType,
            sourceUrl,
            status,
            gridHz,
            enfDetected,
            headline,
            claim,
            brief,
            createdAt,
            updatedAt,
          }) => ({
            slug,
            title,
            sourceType,
            sourceUrl,
            status,
            gridHz,
            enfDetected,
            headline,
            claim,
            brief,
            createdAt,
            updatedAt,
          }),
        ),
        nextCursor: null,
      });
    });
    renderAt('/cases');
    const table = await screen.findByRole('table');
    expect(asked).toBe(`${kyiv.slug},${cut.slug}`);
    const [, k, c] = within(table).getAllByRole('row');
    expect(k).toHaveTextContent('inconsistent with the claimed place');
    expect(c).toHaveTextContent('3 cuts; 4:00 missing in 2 gaps; 1 jump back');
    expect(c).toHaveTextContent('not claimed');
    expect(c).not.toHaveTextContent('inconsistent');
    localStorage.clear();
  });

  it('says nothing is listed when this browser has no cases', () => {
    const calls = stubApi();
    renderAt('/cases');
    expect(screen.getByText(/No reports in this browser yet/)).toBeInTheDocument();
    expect(calls.filter((c) => c === 'GET /api/cases')).toEqual([]);
  });
});
