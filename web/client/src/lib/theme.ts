import { useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';

export type Theme = 'dark' | 'light';
export const THEME_KEY = 'vigilante_theme_v22';
const listeners = new Set<() => void>();

const current = (): Theme => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const useTheme = () => useSyncExternalStore(subscribe, current);

function apply(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#f7f7f6' : '#000000');
  // A fresh element, because some browsers ignore a changed address on the old one.
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (icon) {
    const next = icon.cloneNode() as HTMLLinkElement;
    next.setAttribute('href', `/owl-${theme}.svg`);
    icon.replaceWith(next);
  }
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Storage is blocked, so the choice lasts until the page closes.
  }
  listeners.forEach((fn) => fn());
}

/** A wobbly blob around a point. Every frame has the same number of corners, so the browser can blend between them. */
function blob(x: number, y: number, radius: number, turn: number): string {
  const corners = Array.from({ length: 72 }, (_, i) => {
    const a = (i / 72) * 2 * Math.PI;
    const r = radius * (1 + 0.16 * Math.sin(3 * a + turn) + 0.07 * Math.sin(5 * a - turn * 1.6));
    return `${(x + r * Math.cos(a)).toFixed(1)}px ${(y + r * Math.sin(a)).toFixed(1)}px`;
  });
  return `polygon(${corners.join(', ')})`;
}

/** The blob from nothing until it covers the window. */
export function blobShapes(x: number, y: number, W: number, H: number): string[] {
  const far = Math.hypot(Math.max(x, W - x), Math.max(y, H - y)) / 0.76;
  const steps = 14;
  return Array.from({ length: steps + 1 }, (_, i) => blob(x, y, far * (i / steps) ** 1.7, (i / steps) * 3.2));
}

let finish: (() => void) | null = null;
let heading: Theme | null = null;

/** The new theme spreads out of the button that was pressed. */
export function switchTheme(theme: Theme, from: Element) {
  if (theme === (heading ?? current())) return;
  finish?.(); // Pressed again halfway: settle the last change first.
  if (!('startViewTransition' in document) || document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    apply(theme);
    return;
  }
  const r = from.getBoundingClientRect();
  const clipPath = blobShapes(r.left + r.width / 2, r.top + r.height / 2, window.innerWidth, window.innerHeight);
  const root = document.documentElement;
  const pseudoElement = '::view-transition-new(root)';
  let frame = 0;
  let spread: Animation | null = null;
  heading = theme;
  root.dataset.switching = '';
  const transition = document.startViewTransition(() => {
    // Skipping a change runs this late, after a newer one was asked for. The newest wins.
    if (heading === theme) flushSync(() => apply(theme));
  });
  let over = false;
  const done = () => {
    if (over) return;
    over = true;
    window.cancelAnimationFrame(frame);
    spread?.cancel(); // Otherwise it stays around and holds its last shape.
    finish = null;
    heading = null;
    delete root.dataset.switching;
  };
  finish = () => {
    transition.skipTransition();
    // The page may not have changed yet if this comes very early.
    if (current() !== theme) flushSync(() => apply(theme));
    done();
  };
  transition.ready.then(
    () => {
      // The new page is laid over the old one, too faint to see, until frames arrive on time. That way the work of
      // painting it for the first time is over before anything moves.
      const warmUp = root.animate([{ opacity: 0.004 }, { opacity: 0.004 }], { duration: 3000, pseudoElement });
      let waiting = 0;
      let steady = 0;
      let last = 0;
      const tick = (now: number) => {
        const gap = last ? now - last : 0;
        last = now;
        waiting += gap;
        steady = gap > 0 && gap < 20 ? steady + 1 : 0;
        if (steady < 3 && waiting <= 180) {
          frame = window.requestAnimationFrame(tick);
          return;
        }
        spread = root.animate({ clipPath }, { duration: 850, easing: 'linear', fill: 'both', pseudoElement });
        warmUp.cancel();
      };
      frame = window.requestAnimationFrame(tick);
    },
    () => undefined, // Skipped, for example because the tab is hidden. The theme still changes.
  );
  transition.finished.then(done, done);
}
