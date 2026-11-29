import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * Tracks an element's content width. It is 0 until measured, so charts draw nothing at a guessed
 * size; `fallback` is used only where ResizeObserver does not exist.
 */
export function useElementWidth<T extends HTMLElement>(
  fallback: number,
): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(() => (typeof ResizeObserver === 'undefined' ? fallback : 0));
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) setWidth(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}
