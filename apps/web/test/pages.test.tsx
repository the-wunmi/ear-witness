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

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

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

const NB = ' ';

describe('a spliced, timed report', () => {
  it('leads with its own verdict, not the submitted title, and states it once', () => {
    stubApi();
    renderAt(`/cases/${spliced().slug}`, spliced());
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1).toHaveTextContent(
      `The hum breaks 5:00 into the recording, where 2${NB}min 00${NB}s of real time is missing.`,
    );
    expect(h1.querySelector('.alarm')).not.toBeNull();
    expect(document.querySelector('.report__submitted')).toHaveTextContent(
      'Submitted as Interview recording, said to be unedited',
    );
    expect(document.querySelector('.deck')).toHaveTextContent(
      'If it was recorded on 15 Oct 2026, the only day searched, it started at 13:20:00 UTC.',
    );
    expect(document.querySelector('.deck')).not.toHaveTextContent('unedited');
    const ledger = document.querySelector('.ledger')!;
    expect(ledger).toHaveTextContent(
      'Claimed: recorded in United Kingdom (Great Britain); one unedited recording',
    );
    expect(ledger).toHaveTextContent('Place: consistent');
    expect(ledger).toHaveTextContent('Unedited: not consistent');
    const table = screen.getByRole('table', { name: 'Findings' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('Place: consistent. Great Britain runs at 50 Hz');
    expect(rows[1]).toHaveTextContent('Unedited: not consistent.');
    expect(rows[1]).toHaveClass('is-alarm');
    expect(rows[0]).not.toHaveClass('is-alarm');
    expect(rows[2]).toHaveTextContent('Unedited: not consistent.');
    expect(rows[3]).toHaveTextContent('Time: not claimed.');
    expect(screen.getByRole('region', { name: 'Method and provenance' })).toHaveTextContent(
      'SHA-256',
    );
    expect(document.querySelector('.fileline')).toHaveTextContent(spliced().slug);
  });

  it('shows Fig. 1 before the findings, which carry plain words and a strength', () => {
    stubApi();
    renderAt(`/cases/${spliced().slug}`, spliced());
    const fig = document.getElementById('fig-1')!;
    const table = screen.getByRole('table', { name: 'Findings' });
    expect(fig.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getByRole('rowheader').textContent)).toEqual([
      'Which grid?',
      'Does the hum break?',
      'What is missing?',
      'When was it recorded?',
    ]);
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((c) => c.textContent),
    ).toEqual(['Question', 'Finding', 'Claim']);
    expect(rows[1]).toHaveTextContent(`Yes, 5:00${NB}in`);
    expect(rows[1]).toHaveTextContent('Strength: above its bar');
    expect(rows[1]).not.toHaveTextContent('z 34.5');
    expect(rows[2]).toHaveTextContent(`2${NB}min 00${NB}s ± 2 s`);
    expect(rows[3]).toHaveTextContent('13:20:00 UTC ± 1 s');
    expect(rows[3]).toHaveTextContent('candidate start, if recorded on 15 Oct 2026');
    expect(table).not.toHaveTextContent(/threshold|needs/);
  });

  it('lists every reading against its bar once, and states the limits beside the opinion', () => {
    stubApi();
    renderAt(`/cases/${spliced().slug}`, spliced());
    const readings = screen.getByRole('region', { name: 'Readings' });
    const cut = within(readings)
      .getAllByRole('row')
      .find((r) => r.textContent?.includes('Stands out (z)34.5'))!;
    expect(cut).toHaveTextContent('10');
    const limits = screen.getByRole('complementary', { name: 'Limits of this opinion' });
    expect(limits).toHaveTextContent('Only 15 Oct 2026 of the Great Britain record was searched');
    expect(limits).toHaveTextContent('no error rate is claimed');
    expect(limits).toHaveTextContent('Speed and clock drift were not checked');
    expect(screen.getAllByText(/no error rate is claimed/)).toHaveLength(1);
  });

  it('totals every gap and reports repeated audio', () => {
    stubApi();
    const c = caseFixture({ analysis: repeatedAnalysis() });
    renderAt(`/cases/${c.slug}`, c);
    const rows = within(screen.getByRole('table', { name: 'Findings' }))
      .getAllByRole('row')
      .slice(1);
    expect(rows[1]).toHaveTextContent('Yes, 3 times');
    expect(rows[2]).toHaveTextContent(`4${NB}min 00${NB}s ± 4 s`);
    expect(rows[2]).toHaveTextContent(`in 2 gaps of 2${NB}min 00${NB}s`);
    expect(rows[3]).toHaveTextContent('Is any audio repeated?');
    expect(rows[3]).toHaveTextContent('Yes, at 1 join');
    expect(screen.getByRole('region', { name: 'Pieces' })).toHaveTextContent(
      `12${NB}min 00${NB}s repeated, ± 2${NB}s`,
    );
  });

  it('draws the pieces on the grid record clock with the missing stretch named', async () => {
    const calls = stubApi();
    renderAt(`/cases/${spliced().slug}`, spliced());
    expect(await screen.findByText(`2${NB}min 00${NB}s not in the recording`)).toBeInTheDocument();
    expect(screen.getByText('13:25:00 to 13:27:00')).toBeInTheDocument();
    expect(calls.some((c) => c.startsWith('GET /api/references/gb_neso/series'))).toBe(true);
  });

  it('lets the reader step through Fig. 1 from the keyboard and jump to the break', async () => {
    stubApi();
    renderAt(`/cases/${spliced().slug}`, spliced());
    const slider = screen.getByRole('slider', { name: 'Position in the recording' });
    act(() => slider.focus());
    fireEvent.keyDown(slider, { key: 'End' });
    expect(slider).toHaveAttribute('aria-valuetext', expect.stringMatching(/^9:56, /));
    Element.prototype.scrollIntoView = vi.fn();
    await userEvent.click(screen.getByRole('button', { name: /^Show 5:00.in on Fig\. 1$/ }));
    expect(slider.getAttribute('aria-valuetext')).toMatch(/^5:0\d, /);
    const play = screen.getAllByRole('button', { name: /^Play 4:55 to 5:05.in$/ });
    expect(play.length).toBeGreaterThan(0);
    expect(play[0]).not.toHaveAttribute('aria-pressed');
  });

  it('records what was examined and closes with an unreviewed-automation notice', () => {
    stubApi();
    renderAt(`/cases/${spliced().slug}`, spliced());
    const method = screen.getByRole('region', { name: 'Method and provenance' });
    expect(method).toHaveTextContent('analysis rate');
    expect(method).toHaveTextContent('uploader is not identified');
    expect(method).toHaveTextContent('Method explains how each bar is set');
    expect(screen.getByText(/A break can be an honest edit/)).toBeInTheDocument();
    expect(screen.getByText(/Other sources of hum/)).toBeInTheDocument();
    expect(screen.getByText(/Speed and clock drift$/).nextElementSibling).toHaveTextContent(
      /0\.1% over \d+\s*min \d\d\s*s is already/,
    );
    expect(document.querySelector('.endmark')).toHaveTextContent(
      'Automated analysis, not reviewed by an examiner.',
    );
  });
});

describe('claims and outcomes', () => {
  it('flags a break even when no claim was entered', () => {
    stubApi();
    const c = caseFixture({ analysis: splicedAnalysis() });
    renderAt(`/cases/${c.slug}`, c);
    expect(screen.getByText('No claim was entered.')).toBeInTheDocument();
    const rows = within(screen.getByRole('table', { name: 'Findings' })).getAllByRole('row');
    expect(rows[2]).toHaveClass('is-alarm');
    expect(rows[1]).not.toHaveClass('is-alarm');
    expect(screen.queryByRole('columnheader', { name: 'Claim' })).toBeNull();
  });

  it('puts a contradicted place in the headline, with its other explanations', () => {
    stubApi();
    const c = caseFixture({
      title: 'Claimed: filmed in Kyiv last night',
      gridHz: 60,
      analysis: sixtyHzAnalysis(),
      claim: { place: 'UA', unedited: false, time: null },
    });
    renderAt(`/cases/${c.slug}`, c);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'The hum is 60 Hz, which is not consistent with the claimed place.',
    );
    const rows = within(screen.getByRole('table', { name: 'Findings' })).getAllByRole('row');
    expect(rows[1]).toHaveTextContent(
      'Place: not consistent. Ukraine runs at 50 Hz; this recording carries 60 Hz hum.',
    );
    expect(rows[1]).toHaveTextContent('playback through 60 Hz equipment');
    expect(rows[3]).toHaveTextContent('Not measured');
    expect(rows[3]).toHaveTextContent('Unedited: not claimed.');
    const when = rows[4]!;
    expect(when).toHaveTextContent('Cannot tell');
    expect(when).toHaveTextContent('no grid record for this frequency');
    expect(when).toHaveTextContent('Time: not claimed.');
    expect(rows[2]).toHaveTextContent('No break found');
    expect(rows[2]).toHaveTextContent('is under the bar of z 10.0 and 29°');
  });

  it('gives a recording without hum one plain block', () => {
    stubApi();
    const c = caseFixture({ gridHz: null, enfDetected: false, analysis: analysisFixture(false) });
    renderAt(`/cases/${c.slug}`, c);
    expect(
      screen.getByRole('heading', { level: 1, name: 'No mains hum detected.' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/not evidence of fakery/)).toBeInTheDocument();
    expect(screen.getByText(/filtered out on purpose/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'What to try' })).toBeInTheDocument();
    expect(screen.getAllByText('Download analysis (JSON)').length).toBeGreaterThan(0);
    expect(screen.queryByRole('heading', { name: /Does the hum break/ })).toBeNull();
  });

  it('explains a failure in plain words and retries with the title and claim kept', () => {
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
      claim: { place: 'GB', unedited: true, time: null },
      error: { step: 'fetch', code: 'fetch_failed', message: 'The server answered HTTP 404' },
    });
    renderAt(`/cases/${c.slug}`, c);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'No report. The recording could not be downloaded from that address.',
    );
    expect(document.querySelector('.deck')).toHaveTextContent(
      'The server said the file does not exist (HTTP 404).',
    );
    expect(screen.queryByRole('navigation', { name: 'Sections' })).toBeNull();
    expect(screen.getByText('fetch_failed').closest('details')).toHaveTextContent(
      'Technical details',
    );
    expect(screen.getByRole('link', { name: 'Upload the file instead' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Retry with another link' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again with the same link' })).toBeNull();
    expect(screen.getByText('Your title and claim stay filled in.')).toBeInTheDocument();
    const ledger = screen.getByRole('list', { name: 'Claim checked against the hum' });
    expect(ledger).toHaveTextContent('Place: not assessed');
    expect(ledger).not.toHaveTextContent('not yet assessed');
  });

  it('offers the same link again when the download might work a second time', async () => {
    let body: Record<string, unknown> = {};
    stubApi((url, init) => {
      if (url.pathname === '/api/cases' && init?.method === 'POST') {
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return json(caseFixture());
      }
      return null;
    });
    const c = caseFixture({
      title: 'Leaked call',
      status: 'failed',
      sourceType: 'url',
      sourceUrl: 'https://example.com/a.mp3',
      analysis: null,
      media: null,
      brief: null,
      claim: { place: 'GB', unedited: true, time: null },
      error: { step: 'fetch', code: 'fetch_timeout', message: 'timed out' },
    });
    renderAt(`/cases/${c.slug}`, c);
    await userEvent.click(screen.getByRole('button', { name: 'Try again with the same link' }));
    await waitFor(() =>
      expect(body).toMatchObject({
        url: 'https://example.com/a.mp3',
        title: 'Leaked call',
        claimPlace: 'GB',
        claimUnedited: true,
      }),
    );
  });

  it('shows real progress while running, with nothing simulated', () => {
    stubApi();
    const base = caseFixture();
    const c = caseFixture({
      status: 'running',
      analysis: null,
      brief: null,
      claim: { place: 'GB', unedited: true, time: null },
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
    expect(steps).toHaveTextContent(/elapsed \d+:\d\d/);
    expect(steps).not.toHaveTextContent('Archive');
    const table = screen.getByRole('table', { name: 'Findings, still being worked out' });
    expect(within(table).getAllByRole('row')).toHaveLength(5);
    expect(table).not.toHaveTextContent(/Waiting|Still being measured/);
    expect(table).toHaveTextContent('Place: not yet assessed.');
    expect(within(table).getByRole('row', { name: /What is missing\?/ })).toHaveTextContent(
      'Unedited: not yet assessed.',
    );
    expect(screen.queryByRole('heading', { name: 'Which grid?' })).toBeNull();
    expect(screen.queryByText(/Under each finding/)).toBeNull();
    expect(screen.getByText(/the link is the report/)).toBeInTheDocument();
  });

  it('says a queued case is waiting, not being measured', () => {
    stubApi();
    const base = caseFixture();
    const c = caseFixture({
      status: 'queued',
      analysis: null,
      brief: null,
      steps: base.steps.map((s) => ({ ...s, status: 'pending' })),
    });
    renderAt(`/cases/${c.slug}`, c);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Waiting in the queue.');
    expect(screen.getByText(/waited \d+:\d\d/)).toBeInTheDocument();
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
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());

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

  it('marks the claimed-time field that is wrong, beside it, and moves focus there', async () => {
    stubApi();
    const user = userEvent.setup();
    renderAt('/');
    await user.type(screen.getByLabelText('Recording'), 'https://example.com/a.mp3');
    fireEvent.change(screen.getByLabelText('From (UTC)'), {
      target: { value: '2026-10-15 12:00' },
    });
    fireEvent.change(screen.getByLabelText('To (UTC)'), { target: { value: '15/10/2026 2pm' } });
    await user.click(screen.getByRole('button', { name: 'Analyse' }));
    const to = screen.getByLabelText('To (UTC)');
    expect(to).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('From (UTC)')).not.toHaveAttribute('aria-invalid');
    await waitFor(() => expect(to).toHaveFocus());
    expect(to).toHaveAccessibleDescription(/Check the To time/);
    expect(screen.queryByRole('alert')).toBeNull();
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
    const rows = within(table).getAllByRole('row');
    const k = rows.find((r) => r.textContent?.includes('Kyiv'))!;
    const c = rows.find((r) => r.textContent?.includes('Interview'))!;
    expect(within(rows[0]!).getAllByRole('columnheader')[0]).toHaveTextContent('Report');
    expect(k).toHaveTextContent('Place: not consistent');
    expect(c).toHaveTextContent(`3 breaks; 4${NB}min 00${NB}s missing in 2 gaps; 1 jump back`);
    expect(c).toHaveTextContent('not claimed');
    expect(c).not.toHaveTextContent('not consistent');
    expect(c).toHaveTextContent('(candidate)');
    expect(rows.some((r) => r.classList.contains('register__day'))).toBe(false);

    await userEvent.click(within(k).getByRole('button', { name: /^Remove/ }));
    expect(screen.getByRole('status')).toHaveTextContent('Removed');
    expect(localStorage.getItem('ear-witness:cases')).toBe(cut.slug);
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(localStorage.getItem('ear-witness:cases')).toContain(kyiv.slug);
  });

  it('names why a failed case has no report', async () => {
    const failed = caseFixture({
      slug: 'FailFailFailFailFailFa',
      title: 'Leaked call',
      status: 'failed',
      sourceType: 'url',
      analysis: null,
      brief: null,
    });
    localStorage.setItem('ear-witness:cases', failed.slug);
    stubApi((url) =>
      url.pathname === '/api/cases'
        ? json({
            items: [
              {
                ...failed,
                failure: { step: 'fetch', code: 'fetch_failed', httpStatus: 404 },
              },
            ],
            nextCursor: null,
          })
        : null,
    );
    renderAt('/cases');
    expect((await screen.findAllByText(/Download failed \(HTTP 404\)/)).length).toBeGreaterThan(0);
  });

  it('says nothing is listed when this browser has no cases', () => {
    const calls = stubApi();
    renderAt('/cases');
    expect(screen.getByText(/No reports in this browser yet/)).toBeInTheDocument();
    expect(calls.filter((c) => c === 'GET /api/cases')).toEqual([]);
  });
});
