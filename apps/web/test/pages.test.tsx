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
  it('leads with what the hum shows on its own, and states the gap with its condition', () => {
    stubApi();
    renderAt(`/cases/${spliced().slug}`, spliced());
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1).toHaveTextContent('The power-line hum in this recording jumps at 5:00.');
    expect(h1).not.toHaveTextContent('missing');
    expect(h1.querySelector('.alarm')).not.toBeNull();
    expect(document.querySelector('.report__submitted')).toHaveTextContent(
      'Title given (not checked): Interview recording, said to be unedited',
    );
    expect(document.querySelector('.deck')).toHaveTextContent(
      'Recordings made near mains power pick up a faint hum from the electricity grid. A jump like this is what a cut, a pause or a dropout leaves, and the hum cannot tell which.',
    );
    expect(document.querySelector('.deck')).toHaveTextContent(
      `Compared with the Great Britain grid record, the hum fits best with a start at about 13:20 UTC on 15 Oct 2026, the only day searched. That is a best fit, not proof of the time. If it is right, 2${NB}min are missing at 5:00.`,
    );
    expect(document.title).toBe(
      `Interview recording, said to be unedited, report ${spliced().slug.slice(0, 8)} – Ear Witness`,
    );
    expect(document.querySelector('.deck')).not.toHaveTextContent('unedited');
    const ledger = document.querySelector('.ledger')!;
    expect(ledger).toHaveTextContent(
      'Claim: recorded in Great Britain, as one continuous, unedited take',
    );
    expect(ledger).toHaveTextContent('Place: fits');
    expect(ledger).toHaveTextContent('One take: does not fit');
    const table = screen.getByRole('table', { name: 'Findings' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('Place: fits. That does not prove it:');
    expect(rows[0]).toHaveTextContent('The hum also matches the Great Britain grid record');
    expect(rows[1]).toHaveTextContent('One take: does not fit.');
    expect(rows[1]).toHaveClass('is-alarm');
    expect(rows[0]).not.toHaveClass('is-alarm');
    expect(rows[2]).not.toHaveTextContent('One take');
    expect(rows[2]).toHaveTextContent('If that match is right');
    expect(rows[3]).not.toHaveTextContent('not claimed');
    expect(screen.getByRole('region', { name: 'Method and provenance' })).toHaveTextContent(
      'SHA-256',
    );
    expect(document.querySelector('.fileline')).toHaveTextContent(spliced().slug);
  });

  it('shows Fig. 1 before the findings, which carry plain words and no shared scale', () => {
    stubApi();
    renderAt(`/cases/${spliced().slug}`, spliced());
    const fig = document.getElementById('fig-1')!;
    const table = screen.getByRole('table', { name: 'Findings' });
    expect(fig.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getByRole('rowheader').textContent)).toEqual([
      'Which grid?',
      'Does the hum break?',
      'Is any time missing?',
      'When was it recorded?',
    ]);
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((c) => c.textContent),
    ).toEqual(['Question', 'Finding', 'Claim']);
    expect(rows[1]).toHaveTextContent('Yes, at 5:00');
    expect(table).not.toHaveTextContent(/Strength|its bar/);
    expect(rows[1]).not.toHaveTextContent('z 34.5');
    expect(rows[2]).toHaveTextContent(/Flagged: 2\s+min\s+±\s+2\s+s/);
    expect(rows[3]).toHaveTextContent('About 13:20 UTC');
    expect(rows[3]).not.toHaveTextContent('±');
    expect(rows[3]).toHaveTextContent('best fit, 15 Oct 2026, the only day searched');
    expect(rows[3]).toHaveTextContent('not proof of when it was recorded');
    expect(rows[2]).toHaveTextContent('if the 15 Oct 2026 match is right');
    expect(
      within(rows[1]!).getByRole('link', { name: 'See section 2, Does the hum break?' }),
    ).toBeInTheDocument();
    expect(table).not.toHaveTextContent(/threshold|needs/);
  });

  it('lists every reading against its threshold with its margin, and limits built from the case', () => {
    stubApi();
    renderAt(`/cases/${spliced().slug}`, spliced());
    const readings = screen.getByRole('region', { name: 'Readings' });
    const cut = within(readings)
      .getAllByRole('row')
      .find((r) => r.textContent?.includes('Score (z)34.5'))!;
    expect(cut).toHaveTextContent('10');
    expect(cut).toHaveTextContent('+24.5');
    const limits = screen.getByRole('region', { name: 'Limits' });
    expect(limits).toHaveTextContent(
      'Ear Witness held only 15 Oct 2026 of the Great Britain record, so only that day was searched.',
    );
    expect(limits).toHaveTextContent('When this case ran');
    expect(limits).toHaveTextContent('Another day could fit as well or better');
    expect(limits).toHaveTextContent(
      'Every ± on this page covers only the grid record’s 1-second steps',
    );
    expect(limits).toHaveTextContent('no error rate is claimed');
    expect(limits).toHaveTextContent('Speed and clock drift');
  });

  it('totals every gap and reports parts that overlap in time', () => {
    stubApi();
    const c = caseFixture({ analysis: repeatedAnalysis() });
    renderAt(`/cases/${c.slug}`, c);
    const rows = within(screen.getByRole('table', { name: 'Findings' }))
      .getAllByRole('row')
      .slice(1);
    expect(rows[1]).toHaveTextContent('Yes, 3 times');
    expect(rows[2]).toHaveTextContent(/4\s+min\s+±\s+4\s+s/);
    expect(rows[2]).toHaveTextContent(`in 2 gaps of 2${NB}min`);
    expect(rows[3]).toHaveTextContent('Do any parts overlap in time?');
    expect(rows[3]).toHaveTextContent('Yes, at 1 join');
    expect(rows[3]).toHaveTextContent('The hum cannot say which.');
    expect(screen.getByRole('region', { name: 'Parts' })).toHaveTextContent(
      /12\s+min repeated\s+±\s+2\s+s/,
    );
  });

  it('draws the parts on the grid record clock with the missing stretch named', async () => {
    const calls = stubApi();
    renderAt(`/cases/${spliced().slug}`, spliced());
    expect(await screen.findByText(`2${NB}min unaccounted for`)).toBeInTheDocument();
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
    await userEvent.click(screen.getByRole('button', { name: 'Show 5:00 on Fig. 1' }));
    expect(slider.getAttribute('aria-valuetext')).toMatch(/^5:0\d, /);
    const play = screen.getAllByRole('button', { name: 'Play 4:55 to 5:05' });
    expect(play.length).toBeGreaterThan(0);
    expect(play[0]).not.toHaveAttribute('aria-pressed');
  });

  it('records what was examined and closes with an unreviewed-automation notice', () => {
    stubApi();
    renderAt(`/cases/${spliced().slug}`, spliced());
    const method = screen.getByRole('region', { name: 'Method and provenance' });
    expect(method).toHaveTextContent('analysis rate');
    expect(method).toHaveTextContent('uploader is not identified');
    expect(method).toHaveTextContent('Method explains how each threshold is set');
    expect(
      screen.getByText(/Ear Witness cannot tell an edit from a pause, a dropout or a glitch/),
    ).toBeInTheDocument();
    expect(screen.getByText(/A break does not mean anything was hidden/)).toBeInTheDocument();
    expect(screen.getByText(/Other sources of hum/)).toBeInTheDocument();
    expect(screen.getByText(/Speed and clock drift$/).nextElementSibling).toHaveTextContent(
      /0\.1% over \d+\s*min is already/,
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
      'The power-line hum is at 60 Hz, but Ukraine’s grid runs at 50 Hz.',
    );
    expect(document.querySelector('.deck')).toHaveTextContent(
      'That points away from Ukraine, but does not rule it out',
    );
    expect(document.querySelector('.deck')).toHaveTextContent(
      'Ear Witness has no public second-by-second record for any 60 Hz grid',
    );
    const rows = within(screen.getByRole('table', { name: 'Findings' })).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toHaveTextContent('Place: does not fit.');
    expect(rows[1]).toHaveTextContent('playing the audio through 60 Hz equipment');
    expect(rows[2]).toHaveTextContent('No break found');
    expect(rows[2]).toHaveTextContent('is too small to count as a break');
    expect(rows[2]).not.toHaveTextContent('not claimed');
    expect(screen.queryByRole('heading', { name: /What is missing/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: /When was it recorded/ })).toBeNull();
    const limits = screen.getByRole('region', { name: 'Limits' });
    expect(limits).not.toHaveTextContent('±');
    expect(limits).not.toHaveTextContent('was searched');
  });

  it('gives a recording without hum one plain block', () => {
    stubApi();
    const c = caseFixture({ gridHz: null, enfDetected: false, analysis: analysisFixture(false) });
    renderAt(`/cases/${c.slug}`, c);
    expect(
      screen.getByRole('heading', { level: 1, name: 'No measurable power-line hum.' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Many genuine recordings have no hum/)).toBeInTheDocument();
    expect(
      screen.getByText(/Missing hum on its own is not a sign that anything was altered/),
    ).toBeInTheDocument();
    expect(screen.getByText(/filtered out on purpose/)).toBeInTheDocument();
    expect(screen.queryByText(/fakery/)).toBeNull();
    expect(screen.getByRole('heading', { name: 'Hum measured' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'What to try' })).toBeInTheDocument();
    expect(screen.getAllByText('Engine analysis (JSON)').length).toBeGreaterThan(0);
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
    expect(within(table).getByRole('row', { name: /Does the hum break\?/ })).toHaveTextContent(
      'One take: not yet assessed.',
    );
    expect(within(table).getByRole('row', { name: /Is any time missing\?/ })).not.toHaveTextContent(
      'One take',
    );
    expect(screen.queryByRole('heading', { name: 'Which grid?' })).toBeNull();
    expect(screen.queryByText(/Under each finding/)).toBeNull();
    expect(screen.getByText(/come back later with the same link/)).toBeInTheDocument();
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
    await user.click(screen.getByRole('button', { name: 'Check the recording' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Paste a link to a recording, or choose a file.',
    );
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());

    const link = screen.getByLabelText('Recording');
    await user.type(link, 'https://10.0.0.1/a.mp3');
    await user.click(screen.getByRole('button', { name: 'Check the recording' }));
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
    fireEvent.change(screen.getByLabelText('Recorded after (UTC)'), {
      target: { value: '2026-10-15 12:00' },
    });
    fireEvent.change(screen.getByLabelText('Recorded before (UTC)'), {
      target: { value: '2026-10-15 16:00' },
    });
    expect(screen.getByText(/Read as 15 Oct 2026, 12:00 UTC to 16:00 UTC/)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Claimed place'), 'UA');
    expect(screen.getByLabelText('Claimed place')).toHaveValue('UA');
  });

  it('marks the claimed-time field that is wrong, beside it, and moves focus there', async () => {
    stubApi();
    const user = userEvent.setup();
    renderAt('/');
    await user.type(screen.getByLabelText('Recording'), 'https://example.com/a.mp3');
    fireEvent.change(screen.getByLabelText('Recorded after (UTC)'), {
      target: { value: '2026-10-15 12:00' },
    });
    fireEvent.change(screen.getByLabelText('Recorded before (UTC)'), {
      target: { value: '15/10/2026 2pm' },
    });
    await user.click(screen.getByRole('button', { name: 'Check the recording' }));
    const to = screen.getByLabelText('Recorded before (UTC)');
    expect(to).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Recorded after (UTC)')).not.toHaveAttribute('aria-invalid');
    await waitFor(() => expect(to).toHaveFocus());
    expect(to).toHaveAccessibleDescription(/Check the ‘Recorded before’ time/);
    expect(screen.getByLabelText('Recorded after (UTC)')).not.toHaveAccessibleDescription(
      /Check the/,
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('accepts the twelve digits a phone number pad allows, and shows them written out', () => {
    stubApi();
    renderAt('/');
    const from = screen.getByLabelText('Recorded after (UTC)');
    fireEvent.change(from, { target: { value: '202610151320' } });
    fireEvent.blur(from);
    expect(from).toHaveValue('2026-10-15 13:20');
    expect(from).not.toHaveAttribute('aria-invalid');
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
    await user.click(screen.getByLabelText('Said to be one continuous, unedited recording'));
    await user.click(screen.getByRole('button', { name: 'Check the recording' }));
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
    expect(k).toHaveTextContent('Place: does not fit');
    expect(k).toHaveTextContent(`Not possible (60${NB}Hz)`);
    expect(c).toHaveTextContent(
      `3 breaks; about 4${NB}min missing in 2 gaps, if the time matches hold; 1 part out of place in time`,
    );
    expect(c).toHaveTextContent('Not claimed');
    expect(c).not.toHaveTextContent('does not fit');
    expect(c).toHaveTextContent('Best-fit start');
    expect(rows.some((r) => r.classList.contains('register__day'))).toBe(false);

    await userEvent.click(within(k).getByRole('button', { name: /^Remove/ }));
    expect(screen.getByRole('status')).toHaveTextContent('Removed');
    expect(screen.getByRole('status')).not.toHaveTextContent('Undo');
    expect(localStorage.getItem('ear-witness:cases')).toBe(cut.slug);
    expect(document.activeElement).toHaveTextContent('Interview');
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(localStorage.getItem('ear-witness:cases')).toContain(kyiv.slug);
    expect(screen.getByRole('status')).toHaveTextContent('Restored');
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
