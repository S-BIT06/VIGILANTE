import { useLayoutEffect, useState } from 'react';

/** Tracks an element's width so charts can lay themselves out in real pixels. Follows the ref if it moves to a new element. */
export function useWidth<T extends HTMLElement>(initial: number): [React.RefCallback<T>, number] {
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState(initial);
  useLayoutEffect(() => {
    if (!el) return undefined;
    const measure = () => setWidth(Math.max(160, el.clientWidth));
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, width];
}
