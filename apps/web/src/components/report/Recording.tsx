import { useCallback, useEffect, useRef, useState } from 'react';
import { audioUrl } from '../../api/client';
import { fmtClock } from '../../lib/format';

/** Fired on window when any player starts, so only one plays at a time. */
export const PLAY_EVENT = 'ear-witness:play';

export interface Player {
  playing: boolean;
  loading: boolean;
  failed: boolean;
  time: number;
  toggle: () => void;
  seek: (sec: number) => void;
}

/**
 * The whole stored recording behind one Audio element. While it plays, onTime receives the
 * playhead, which the report uses as Fig. 1's cursor; seek moves the playhead from the figure.
 */
export function usePlayer(slug: string, onTime: (sec: number) => void): Player {
  const audio = useRef<HTMLAudioElement | null>(null);
  const start = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [time, setTime] = useState(0);
  const tick = useRef(onTime);
  useEffect(() => {
    tick.current = onTime;
  }, [onTime]);

  useEffect(() => {
    const stop = (e: Event) => {
      if ((e as CustomEvent).detail !== audio.current) audio.current?.pause();
    };
    window.addEventListener(PLAY_EVENT, stop);
    return () => {
      window.removeEventListener(PLAY_EVENT, stop);
      audio.current?.pause();
      audio.current?.removeAttribute('src');
    };
  }, []);

  const element = useCallback((): HTMLAudioElement => {
    if (audio.current) return audio.current;
    const el = new Audio(audioUrl(slug));
    el.preload = 'auto';
    el.addEventListener('timeupdate', () => {
      setTime(el.currentTime);
      if (!el.paused) tick.current(el.currentTime);
    });
    el.addEventListener('playing', () => {
      setLoading(false);
      setPlaying(true);
    });
    el.addEventListener('waiting', () => setLoading(true));
    el.addEventListener('pause', () => setPlaying(false));
    el.addEventListener('ended', () => setPlaying(false));
    el.addEventListener('error', () => {
      setLoading(false);
      setPlaying(false);
      setFailed(true);
    });
    audio.current = el;
    return el;
  }, [slug]);

  const seek = useCallback((sec: number) => {
    start.current = sec;
    setTime(sec);
    if (audio.current) audio.current.currentTime = sec;
  }, []);

  const toggle = useCallback(() => {
    const el = element();
    if (!el.paused) {
      el.pause();
      return;
    }
    setFailed(false);
    setLoading(true);
    if (el.currentTime === 0 && start.current > 0) el.currentTime = start.current;
    window.dispatchEvent(new CustomEvent(PLAY_EVENT, { detail: el }));
    el.play().catch(() => {
      setLoading(false);
      setFailed(true);
    });
  }, [element]);

  return { playing, loading, failed, time, toggle, seek };
}

/** Play control for the whole recording, set above Fig. 1. */
export function Recording({ player, durationSec }: { player: Player; durationSec: number }) {
  const { playing, loading, failed, time, toggle } = player;
  return (
    <div className="recording">
      <button
        type="button"
        className="recording__btn"
        onClick={toggle}
        aria-label={playing ? 'Pause the recording' : `Play the recording from ${fmtClock(time)}`}
      >
        <span
          className={playing ? 'recording__glyph recording__glyph--pause' : 'recording__glyph'}
          aria-hidden="true"
        />
        {playing ? 'Pause' : time > 0 ? 'Resume' : 'Play the recording'}
      </button>
      <span className="recording__time mono" aria-live="off">
        {fmtClock(time)} / {fmtClock(durationSec)}
      </span>
      <span className={failed ? 'recording__note alarm' : 'recording__note'} role="status">
        {failed
          ? 'The recording could not be played.'
          : loading
            ? 'Loading…'
            : 'The marker in Fig. 1 follows playback. Move it to listen from another point.'}
      </span>
    </div>
  );
}
