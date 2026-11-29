/**
 * Recording from the microphone: the state machine, the container choice, the file name and the
 * cheap spectrum check that tells the person whether mains hum is reaching the microphone.
 */

export type RecorderProblem = 'unsupported' | 'denied' | 'no_microphone' | 'failed';

/** Why a recording ended: the person pressed Stop, it hit the length cap, the page was hidden, or the microphone went away. */
export type StopReason = 'user' | 'cap' | 'hidden' | 'ended';

export type RecorderState =
  | { kind: 'idle' }
  | { kind: 'requesting' }
  | { kind: 'recording'; startedAt: number; elapsedSec: number }
  | { kind: 'stopping'; elapsedSec: number; reason: StopReason }
  | { kind: 'recorded'; file: File; url: string; durationSec: number; stoppedBy: StopReason }
  | { kind: 'problem'; problem: RecorderProblem };

export type RecorderAction =
  | { type: 'request' }
  | { type: 'started'; at: number }
  | { type: 'tick'; now: number }
  | { type: 'stop'; reason?: StopReason }
  | { type: 'finished'; file: File; url: string; durationSec: number }
  | { type: 'problem'; problem: RecorderProblem }
  | { type: 'discard' };

export const IDLE: RecorderState = { kind: 'idle' };

export function recorderReducer(state: RecorderState, action: RecorderAction): RecorderState {
  switch (action.type) {
    case 'request':
      return state.kind === 'idle' || state.kind === 'problem' ? { kind: 'requesting' } : state;
    case 'started':
      return state.kind === 'requesting'
        ? { kind: 'recording', startedAt: action.at, elapsedSec: 0 }
        : state;
    case 'tick':
      return state.kind === 'recording'
        ? { ...state, elapsedSec: Math.max(0, (action.now - state.startedAt) / 1000) }
        : state;
    case 'stop':
      return state.kind === 'recording'
        ? { kind: 'stopping', elapsedSec: state.elapsedSec, reason: action.reason ?? 'user' }
        : state;
    case 'finished':
      return state.kind === 'stopping' || state.kind === 'recording'
        ? {
            kind: 'recorded',
            file: action.file,
            url: action.url,
            durationSec: action.durationSec,
            stoppedBy: state.kind === 'stopping' ? state.reason : 'user',
          }
        : state;
    case 'problem':
      return { kind: 'problem', problem: action.problem };
    case 'discard':
      return IDLE;
  }
}

/** Opus in WebM where the browser has it (Chrome, Firefox), AAC in MP4 on Safari, else its default. */
export const MIME_PREFERENCE = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];

export function pickMimeType(isSupported: (t: string) => boolean): string | undefined {
  return MIME_PREFERENCE.find((t) => {
    try {
      return isSupported(t);
    } catch {
      return false;
    }
  });
}

export function extensionFor(mime: string): string {
  const m = mime.toLowerCase();
  if (m.includes('mp4') || m.includes('aac')) return 'm4a';
  if (m.includes('ogg')) return 'ogg';
  return 'webm';
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "recording-2026-11-29-1412.webm", from the local time the recording started. */
export function recordingName(startedAt: Date, mime: string): string {
  const d = startedAt;
  return `recording-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.${extensionFor(mime)}`;
}

/** The getUserMedia error, in the person's terms. */
export function problemFromError(err: unknown): RecorderProblem {
  const name = err instanceof Error || err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no_microphone';
  return 'failed';
}

/**
 * Browser voice processing (echo cancellation, noise suppression, automatic gain) is built to
 * remove steady low tones, which is exactly the mains hum the analysis needs, so all of it is off.
 */
export const AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: 1,
};

export const RECORD_BITS_PER_SECOND = 128_000;

/** Below this, timing against grid records is usually inconclusive. */
export const SHORT_SEC = 5 * 60;
/** From this length, timing has a fair chance. */
export const GOOD_SEC = 10 * 60;
export const DEFAULT_MAX_SEC = 60 * 60;

export type HumReading = { hz: 50 | 60; prominenceDb: number } | null;

/** How long a hum reading must hold before the page says it changed, so the line does not flicker. */
export const HUM_SETTLE_MS = 2000;

/** How far a line must stand above its neighbours, in dB, to count as visible hum. */
export const HUM_VISIBLE_DB = 10;

/**
 * Looks for a narrow peak at 50 or 60 Hz or their first two harmonics in a dB spectrum
 * (AnalyserNode.getFloatFrequencyData). Each line is compared with the median level of the
 * bins a few hertz either side; the stronger family wins. Null when neither stands out.
 */
export function readHum(spectrumDb: Float32Array, binHz: number): HumReading {
  const level = (lo: number, hi: number, pick: 'max' | 'median') => {
    const a = Math.max(0, Math.floor(lo / binHz));
    const b = Math.min(spectrumDb.length - 1, Math.ceil(hi / binHz));
    const vals: number[] = [];
    for (let i = a; i <= b; i++) {
      const v = spectrumDb[i]!;
      if (Number.isFinite(v)) vals.push(v);
    }
    if (!vals.length) return null;
    if (pick === 'max') return Math.max(...vals);
    vals.sort((x, y) => x - y);
    return vals[Math.floor(vals.length / 2)]!;
  };
  const prominence = (f: number) => {
    const w = Math.max(1, binHz);
    const peak = level(f - w, f + w, 'max');
    const below = level(f - 10, f - 3 * w, 'median');
    const above = level(f + 3 * w, f + 10, 'median');
    if (peak === null || below === null || above === null) return -Infinity;
    return peak - Math.max(below, above);
  };
  let best: HumReading = null;
  for (const hz of [50, 60] as const) {
    const p = Math.max(prominence(hz), prominence(2 * hz), prominence(3 * hz));
    if (p >= HUM_VISIBLE_DB && (!best || p > best.prominenceDb)) best = { hz, prominenceDb: p };
  }
  return best;
}
