import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HomePage } from '../src/pages/HomePage';
import {
  IDLE,
  extensionFor,
  pickMimeType,
  problemFromError,
  readHum,
  recorderReducer,
  recordingName,
  type RecorderState,
} from '../src/lib/recorder';
import { caseFixture } from './fixtures';

describe('recorder state machine', () => {
  const file = new File(['x'], 'recording.webm', { type: 'audio/webm' });

  it('runs idle, requesting, recording, stopping, recorded, and back to idle on discard', () => {
    let s: RecorderState = IDLE;
    s = recorderReducer(s, { type: 'request' });
    expect(s.kind).toBe('requesting');
    s = recorderReducer(s, { type: 'started', at: 1000 });
    expect(s).toEqual({ kind: 'recording', startedAt: 1000, elapsedSec: 0 });
    s = recorderReducer(s, { type: 'tick', now: 21_500 });
    expect(s).toMatchObject({ kind: 'recording', elapsedSec: 20.5 });
    s = recorderReducer(s, { type: 'stop' });
    expect(s).toEqual({ kind: 'stopping', elapsedSec: 20.5, reason: 'user' });
    s = recorderReducer(s, { type: 'finished', file, url: 'blob:x', durationSec: 20.5 });
    expect(s).toMatchObject({ kind: 'recorded', durationSec: 20.5, stoppedBy: 'user' });
    expect(recorderReducer(s, { type: 'discard' })).toBe(IDLE);
  });

  it('remembers why a recording stopped', () => {
    let s: RecorderState = { kind: 'recording', startedAt: 0, elapsedSec: 3600 };
    s = recorderReducer(s, { type: 'stop', reason: 'cap' });
    s = recorderReducer(s, { type: 'finished', file, url: 'blob:x', durationSec: 3600 });
    expect(s).toMatchObject({ kind: 'recorded', stoppedBy: 'cap' });
  });

  it('ignores actions that do not fit the current state', () => {
    expect(recorderReducer(IDLE, { type: 'stop' })).toBe(IDLE);
    expect(recorderReducer(IDLE, { type: 'tick', now: 5 })).toBe(IDLE);
    expect(recorderReducer(IDLE, { type: 'started', at: 5 })).toBe(IDLE);
    const rec: RecorderState = { kind: 'recording', startedAt: 0, elapsedSec: 1 };
    expect(recorderReducer(rec, { type: 'request' })).toBe(rec);
  });

  it('reports a problem from any state and lets the person try again', () => {
    const p = recorderReducer({ kind: 'requesting' }, { type: 'problem', problem: 'denied' });
    expect(p).toEqual({ kind: 'problem', problem: 'denied' });
    expect(recorderReducer(p, { type: 'request' }).kind).toBe('requesting');
  });

  it('names getUserMedia failures', () => {
    expect(problemFromError(new DOMException('x', 'NotAllowedError'))).toBe('denied');
    expect(problemFromError(new DOMException('x', 'NotFoundError'))).toBe('no_microphone');
    expect(problemFromError(new Error('boom'))).toBe('failed');
  });
});

describe('recording files', () => {
  it('prefers Opus in WebM, then MP4, and falls back to the browser default', () => {
    expect(pickMimeType(() => true)).toBe('audio/webm;codecs=opus');
    expect(pickMimeType((t) => t === 'audio/mp4')).toBe('audio/mp4');
    expect(pickMimeType(() => false)).toBeUndefined();
    expect(
      pickMimeType(() => {
        throw new Error('no');
      }),
    ).toBeUndefined();
  });

  it('names the file after the local start time, with an extension the server accepts', () => {
    const at = new Date(2026, 10, 29, 14, 12, 30);
    expect(recordingName(at, 'audio/webm;codecs=opus')).toBe('recording-2026-11-29-1412.webm');
    expect(recordingName(at, 'audio/mp4')).toBe('recording-2026-11-29-1412.m4a');
    expect(extensionFor('audio/ogg;codecs=opus')).toBe('ogg');
  });
});

describe('hum reading', () => {
  const binHz = 48000 / 32768;
  const spectrum = (lines: number[]) => {
    const s = new Float32Array(16384).fill(-100);
    for (let i = 0; i < s.length; i++) s[i] = -100 + ((i * 7919) % 5);
    for (const f of lines) s[Math.round(f / binHz)] = -60;
    return s;
  };

  it('sees a 50 Hz family', () => {
    expect(readHum(spectrum([50, 100, 150]), binHz)).toMatchObject({ hz: 50 });
  });

  it('sees a 60 Hz family even when only a harmonic gets through', () => {
    expect(readHum(spectrum([120]), binHz)).toMatchObject({ hz: 60 });
  });

  it('sees nothing in noise', () => {
    expect(readHum(spectrum([]), binHz)).toBeNull();
  });
});

/* A microphone and MediaRecorder good enough to drive the form. */
class FakeRecorder {
  static isTypeSupported = (t: string) => t === 'audio/webm;codecs=opus';
  state: 'inactive' | 'recording' = 'inactive';
  mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  static last: FakeRecorder | null = null;
  static options: MediaRecorderOptions | undefined;
  constructor(_stream: MediaStream, opts?: MediaRecorderOptions) {
    this.mimeType = opts?.mimeType ?? 'audio/webm';
    FakeRecorder.options = opts;
    FakeRecorder.last = this;
  }
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['opus-bytes'], { type: this.mimeType }) });
    this.onstop?.();
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function renderHome() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = new URL(input, 'http://localhost');
      if (url.pathname === '/api/config')
        return json({
          version: '0.1.0',
          connectors: { apify: false, llm: null, box: false, pushover: false },
          limits: { maxUploadBytes: 500_000_000, maxDurationSec: 3600 },
        });
      if (url.pathname === '/api/references') return json({ sources: [], nextSyncAt: null });
      return json({ items: [], nextCursor: null });
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: '/', element: <HomePage /> },
      { path: '/cases/:slug', element: <p>Report page</p> },
    ],
    { initialEntries: ['/'] },
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe('recording on the home page', () => {
  let stopTrack: ReturnType<typeof vi.fn>;
  let getUserMedia: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    stopTrack = vi.fn();
    const track = { stop: stopTrack, addEventListener: vi.fn() };
    getUserMedia = vi.fn(async () => ({
      getTracks: () => [track],
      getAudioTracks: () => [track],
    }));
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia },
      configurable: true,
    });
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    URL.createObjectURL = vi.fn(() => 'blob:recording');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'mediaDevices');
  });

  it('records with voice processing off, reviews, and uploads the file', async () => {
    const sent: FormData[] = [];
    class FakeXhr {
      status = 201;
      responseText = JSON.stringify(caseFixture());
      upload = { onprogress: null };
      onload: (() => void) | null = null;
      open() {}
      setRequestHeader() {}
      send(body: FormData) {
        sent.push(body);
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    const user = userEvent.setup();
    const router = renderHome();

    await user.click(await screen.findByRole('button', { name: 'Record with the microphone' }));
    const startBtn = screen.getByRole('button', { name: 'Start recording' });
    await waitFor(() => expect(startBtn).toHaveFocus());
    await user.click(startBtn);

    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
    });
    expect(FakeRecorder.options).toMatchObject({
      mimeType: 'audio/webm;codecs=opus',
      audioBitsPerSecond: 128000,
    });

    const stopBtn = await screen.findByRole('button', { name: 'Stop recording' });
    await user.click(stopBtn);

    expect(stopTrack).toHaveBeenCalled();
    expect(screen.getByLabelText('Play back the recording')).toHaveAttribute(
      'src',
      'blob:recording',
    );
    expect(screen.getByText(/recorded \(.+\)\. Not sent yet\./)).toBeInTheDocument();
    expect(screen.getByText(/then choose Check the recording\./)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Check the recording' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    const f = sent[0]!.get('file') as File;
    expect(f.name).toMatch(/^recording-.*\.webm$/);
    expect(f.type).toBe('audio/webm;codecs=opus');
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/cases\//));
  });

  it('discards a recording and starts over', async () => {
    const user = userEvent.setup();
    renderHome();
    await user.click(await screen.findByRole('button', { name: 'Record with the microphone' }));
    await user.click(screen.getByRole('button', { name: 'Start recording' }));
    await user.click(await screen.findByRole('button', { name: 'Stop recording' }));
    await user.click(screen.getByRole('button', { name: 'Discard and record again' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      /Discard this 0:\d\d recording\? It is not saved anywhere\./,
    );
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.getByLabelText('Play back the recording')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Discard and record again' }));
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByLabelText('Play back the recording')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:recording');
    await user.click(screen.getByRole('button', { name: 'Check the recording' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Nothing recorded yet.');
  });

  it('says plainly when the microphone is blocked', async () => {
    getUserMedia.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
    const user = userEvent.setup();
    renderHome();
    await user.click(await screen.findByRole('button', { name: 'Record with the microphone' }));
    await user.click(screen.getByRole('button', { name: 'Start recording' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Microphone access was not allowed.',
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('does not offer recording where the browser cannot record', async () => {
    vi.stubGlobal('MediaRecorder', undefined);
    renderHome();
    expect(await screen.findByRole('button', { name: 'Choose a file' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record with the microphone' })).toBeNull();
    expect(screen.getByText(/Paste a link, or choose or drop a file\./)).toBeInTheDocument();
  });

  it('says to stop first when Check is pressed mid-recording, and keeps focus on Stop', async () => {
    const user = userEvent.setup();
    renderHome();
    await user.click(await screen.findByRole('button', { name: 'Record with the microphone' }));
    await user.click(screen.getByRole('button', { name: 'Start recording' }));
    const stopBtn = await screen.findByRole('button', { name: 'Stop recording' });
    await waitFor(() => expect(stopBtn).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: 'Check the recording' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Still recording. Stop the recording, then check it.',
    );
    await new Promise((r) => requestAnimationFrame(r));
    expect(stopBtn).toHaveFocus();
  });

  it('asks before leaving the page with a recording', async () => {
    const user = userEvent.setup();
    const router = renderHome();
    await user.click(await screen.findByRole('button', { name: 'Record with the microphone' }));
    await user.click(screen.getByRole('button', { name: 'Start recording' }));
    await user.click(await screen.findByRole('button', { name: 'Stop recording' }));
    await act(async () => {
      await router.navigate('/cases/abc');
    });
    expect(router.state.location.pathname).toBe('/');
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.getByLabelText('Play back the recording')).toBeInTheDocument();
  });

  it('stops the microphone when the person leaves the recorder mid-recording', async () => {
    const user = userEvent.setup();
    renderHome();
    await user.click(await screen.findByRole('button', { name: 'Record with the microphone' }));
    await user.click(screen.getByRole('button', { name: 'Start recording' }));
    await screen.findByRole('button', { name: 'Stop recording' });
    await act(async () => {
      await user.click(
        screen.getByRole('button', { name: 'Paste a link or choose a file instead' }),
      );
    });
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Stop and discard this recording?');
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Discard' }));
    });
    expect(stopTrack).toHaveBeenCalled();
    expect(FakeRecorder.last?.state).toBe('inactive');
    expect(screen.getByLabelText('Recording')).toBeInTheDocument();
  });
});
