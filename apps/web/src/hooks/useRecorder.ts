import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  AUDIO_CONSTRAINTS,
  HUM_SETTLE_MS,
  IDLE,
  RECORD_BITS_PER_SECOND,
  pickMimeType,
  problemFromError,
  readHum,
  recorderReducer,
  recordingName,
  type HumReading,
  type StopReason,
} from '../lib/recorder';

type WakeLock = { release: () => Promise<void> };

export function recorderSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof window !== 'undefined' &&
    typeof window.MediaRecorder !== 'undefined'
  );
}

type Live = {
  stream: MediaStream;
  recorder: MediaRecorder;
  ctx: AudioContext | null;
  raf: number;
  timer: number;
  chunks: Blob[];
  startedAt: Date;
  wake: WakeLock | null;
  onVisibility: () => void;
};

/** Keeps a phone screen from locking mid-recording where the browser allows it. */
async function holdScreen(): Promise<WakeLock | null> {
  const nav = navigator as Navigator & {
    wakeLock?: { request: (type: 'screen') => Promise<WakeLock> };
  };
  try {
    return (await nav.wakeLock?.request('screen')) ?? null;
  } catch {
    return null;
  }
}

/** Phones and tablets suspend the microphone when the screen locks or the tab is hidden. */
const suspendsWhenHidden = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

/**
 * Microphone recording with a live level and hum reading. `level` (0 to 1) is written straight to
 * the element `meterRef` points at, so the meter moves every frame without re-rendering the form.
 * The hum reading only changes after it has held for HUM_SETTLE_MS, so the line and its live
 * region do not flicker when hum sits near the threshold.
 */
export function useRecorder(maxSec: number) {
  const [state, dispatch] = useReducer(recorderReducer, IDLE);
  const [hum, setHum] = useState<HumReading>(null);
  const [humSeen, setHumSeen] = useState<50 | 60 | null>(null);
  const live = useRef<Live | null>(null);
  const meterRef = useRef<HTMLSpanElement | null>(null);
  const urlRef = useRef<string | null>(null);
  const [hasAnalyser, setHasAnalyser] = useState(false);

  const teardown = useCallback(() => {
    const l = live.current;
    if (!l) return;
    cancelAnimationFrame(l.raf);
    clearInterval(l.timer);
    document.removeEventListener('visibilitychange', l.onVisibility);
    void l.wake?.release().catch(() => undefined);
    l.stream.getTracks().forEach((t) => t.stop());
    void l.ctx?.close().catch(() => undefined);
    live.current = null;
  }, []);

  const revoke = useCallback(() => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
  }, []);

  const stopFor = useCallback((reason: StopReason) => {
    const l = live.current;
    if (!l || l.recorder.state === 'inactive') return;
    dispatch({ type: 'stop', reason });
    l.recorder.stop();
  }, []);
  const stop = useCallback(() => stopFor('user'), [stopFor]);

  const start = useCallback(async () => {
    if (!recorderSupported()) {
      dispatch({ type: 'problem', problem: 'unsupported' });
      return;
    }
    revoke();
    setHum(null);
    setHumSeen(null);
    dispatch({ type: 'request' });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS });
    } catch (err) {
      dispatch({ type: 'problem', problem: problemFromError(err) });
      return;
    }
    const mimeType = pickMimeType((t) => MediaRecorder.isTypeSupported(t));
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: RECORD_BITS_PER_SECOND,
      });
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      dispatch({ type: 'problem', problem: 'failed' });
      return;
    }

    let ctx: AudioContext | null = null;
    let level: AnalyserNode | null = null;
    let spectrum: AnalyserNode | null = null;
    try {
      ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      level = ctx.createAnalyser();
      level.fftSize = 2048;
      spectrum = ctx.createAnalyser();
      spectrum.fftSize = 32768;
      spectrum.smoothingTimeConstant = 0.85;
      src.connect(level);
      src.connect(spectrum);
    } catch {
      ctx = null;
    }
    setHasAnalyser(!!ctx);

    const startedAt = new Date();
    const t0 = performance.now();
    const l: Live = {
      stream,
      recorder,
      ctx,
      raf: 0,
      timer: 0,
      chunks: [],
      startedAt,
      wake: null,
      onVisibility: () => {
        if (document.visibilityState === 'hidden' && suspendsWhenHidden()) stopFor('hidden');
        else if (document.visibilityState === 'visible' && !l.wake)
          void holdScreen().then((w) => (l.wake = w));
      },
    };
    live.current = l;
    void holdScreen().then((w) => {
      if (live.current === l) l.wake = w;
      else void w?.release().catch(() => undefined);
    });
    document.addEventListener('visibilitychange', l.onVisibility);

    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) l.chunks.push(e.data);
    };
    recorder.onerror = () => {
      teardown();
      dispatch({ type: 'problem', problem: 'failed' });
    };
    recorder.onstop = () => {
      const type = recorder.mimeType || mimeType || 'audio/webm';
      const blob = new Blob(l.chunks, { type });
      const durationSec = (performance.now() - t0) / 1000;
      teardown();
      if (blob.size === 0) {
        dispatch({ type: 'problem', problem: 'failed' });
        return;
      }
      const file = new File([blob], recordingName(startedAt, type), { type });
      revoke();
      const url = URL.createObjectURL(file);
      urlRef.current = url;
      dispatch({ type: 'finished', file, url, durationSec });
    };
    // Track ends on its own when the microphone is unplugged or permission is revoked.
    stream.getAudioTracks()[0]?.addEventListener('ended', () => stopFor('ended'));

    recorder.start(1000);
    dispatch({ type: 'started', at: t0 });

    const timeData = level ? new Float32Array(level.fftSize) : null;
    const freqData = spectrum ? new Float32Array(spectrum.frequencyBinCount) : null;
    let shownHz: 0 | 50 | 60 = 0;
    let candidate = { hz: 0 as 0 | 50 | 60, since: t0 };
    const frame = () => {
      if (level && timeData && meterRef.current) {
        level.getFloatTimeDomainData(timeData);
        let peak = 0;
        for (const v of timeData) peak = Math.max(peak, Math.abs(v));
        // A dB scale from -60 to 0 dBFS reads better than a linear one for speech and room tone.
        const db = peak > 0 ? 20 * Math.log10(peak) : -60;
        const frac = Math.min(1, Math.max(0, (db + 60) / 60));
        meterRef.current.style.transform = `scaleX(${frac.toFixed(3)})`;
      }
      l.raf = requestAnimationFrame(frame);
    };
    l.raf = requestAnimationFrame(frame);

    l.timer = window.setInterval(() => {
      const now = performance.now();
      dispatch({ type: 'tick', now });
      if (spectrum && freqData && ctx) {
        spectrum.getFloatFrequencyData(freqData);
        const reading = readHum(freqData, ctx.sampleRate / spectrum.fftSize);
        const hz = reading?.hz ?? 0;
        if (hz !== candidate.hz) candidate = { hz, since: now };
        else if (hz !== shownHz && now - candidate.since >= HUM_SETTLE_MS) {
          shownHz = hz;
          setHum(reading);
          if (reading) setHumSeen(reading.hz);
        }
      }
      if ((now - t0) / 1000 >= maxSec) stopFor('cap');
    }, 250);
  }, [maxSec, revoke, teardown, stopFor]);

  const discard = useCallback(() => {
    const l = live.current;
    if (l) {
      l.recorder.onstop = null;
      if (l.recorder.state !== 'inactive') l.recorder.stop();
      teardown();
    }
    revoke();
    setHum(null);
    setHumSeen(null);
    dispatch({ type: 'discard' });
  }, [revoke, teardown]);

  useEffect(
    () => () => {
      const l = live.current;
      if (l) {
        l.recorder.onstop = null;
        if (l.recorder.state !== 'inactive') l.recorder.stop();
      }
      teardown();
      revoke();
    },
    [revoke, teardown],
  );

  return { state, hum, humSeen, analysing: hasAnalyser, start, stop, discard, meterRef };
}
