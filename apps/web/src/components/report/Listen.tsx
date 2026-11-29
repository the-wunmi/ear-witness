import { useEffect, useRef, useState } from 'react';
import { excerptUrl } from '../../api/client';
import { fmtClock } from '../../lib/format';

type State = 'idle' | 'loading' | 'playing' | 'error';

/**
 * Plays a short stretch of the stored recording around a cut. The excerpt is fetched on demand
 * and played from memory; nothing plays until the reader asks.
 */
export function Listen({ slug, fromSec, toSec }: { slug: string; fromSec: number; toSec: number }) {
  const [state, setState] = useState<State>('idle');
  const audio = useRef<HTMLAudioElement | null>(null);
  const url = useRef<string | null>(null);

  useEffect(
    () => () => {
      audio.current?.pause();
      if (url.current) URL.revokeObjectURL(url.current);
    },
    [],
  );

  const range = `${fmtClock(fromSec)} to ${fmtClock(toSec)}`;

  const toggle = async () => {
    if (state === 'playing') {
      audio.current?.pause();
      if (audio.current) audio.current.currentTime = 0;
      setState('idle');
      return;
    }
    try {
      if (!url.current) {
        setState('loading');
        const res = await fetch(excerptUrl(slug, fromSec, toSec));
        if (!res.ok) throw new Error(String(res.status));
        url.current = URL.createObjectURL(await res.blob());
      }
      if (!audio.current) {
        audio.current = new Audio(url.current);
        audio.current.addEventListener('ended', () => setState('idle'));
      }
      await audio.current.play();
      setState('playing');
    } catch {
      setState('error');
    }
  };

  return (
    <span className="listen">
      <button
        type="button"
        className="linkbtn"
        aria-pressed={state === 'playing'}
        onClick={() => void toggle()}
      >
        {state === 'playing' ? `Stop ${range}` : `Play ${range}`}
      </button>
      <span className="small" role="status">
        {state === 'loading' ? 'Loading…' : state === 'error' ? 'Could not play this excerpt.' : ''}
      </span>
    </span>
  );
}
