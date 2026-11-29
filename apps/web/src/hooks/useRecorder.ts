import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  AUDIO_CONSTRAINTS,
  IDLE,
  RECORD_BITS_PER_SECOND,
  pickMimeType,
  problemFromError,
  readHum,
  recorderReducer,
  recordingName,
  type HumReading,
} from '../lib/recorder';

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
};

/**
 * Microphone recording with a live level and hum reading. `level` (0 to 1) is written straight to
 * the element `meterRef` points at, so the meter moves every frame without re-rendering the form.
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
    l.stream.getTracks().forEach((t) => t.stop());
    void l.ctx?.close().catch(() => undefined);
    live.current = null;
  }, []);

  const revoke = useCallback(() => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
  }, []);

  const stop = useCallback(() => {
    const l = live.current;
    if (!l || l.recorder.state === 'inactive') return;
    dispatch({ type: 'stop' });
    l.recorder.stop();
  }, []);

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
    const l: Live = { stream, recorder, ctx, raf: 0, timer: 0, chunks: [], startedAt };
    live.current = l;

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
    stream.getAudioTracks()[0]?.addEventListener('ended', () => {
      if (recorder.state !== 'inactive') {
        dispatch({ type: 'stop' });
        recorder.stop();
      }
    });

    recorder.start(1000);
    dispatch({ type: 'started', at: t0 });

    const timeData = level ? new Float32Array(level.fftSize) : null;
    const freqData = spectrum ? new Float32Array(spectrum.frequencyBinCount) : null;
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
        setHum(reading);
        if (reading) setHumSeen(reading.hz);
      }
      if ((now - t0) / 1000 >= maxSec && recorder.state !== 'inactive') {
        dispatch({ type: 'stop' });
        recorder.stop();
      }
    }, 250);
  }, [maxSec, revoke, teardown]);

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
