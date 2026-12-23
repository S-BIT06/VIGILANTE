import React, { useLayoutEffect, useRef } from 'react';
import { OwlMark } from '../brand/OwlMark';

const SEEN = 'vigilante_intro_seen';

/** Once per browser session. Never with reduced motion. */
export const shouldPlayIntro = () => {
  try {
    return window.sessionStorage.getItem(SEEN) !== '1' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
};
export const introPlayed = () => {
  try {
    window.sessionStorage.setItem(SEEN, '1');
  } catch {
    // Storage is blocked, so it simply won't play.
  }
};

/** The owl and the name land in the middle, fly together to their place in the header, and the app opens in a circle around it. */
export const Intro: React.FC = () => {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const home = [...document.querySelectorAll('.brand svg, .only-narrow')].map((e) => e.getBoundingClientRect()).find((r) => r.width > 0);
    const main = document.querySelector<HTMLElement>('.shell-main');
    if (!home || !ref.current || !main) return;
    const x = home.left + home.width / 2;
    const y = home.top + home.height / 2;
    ref.current.style.setProperty('--x', `${x}px`);
    ref.current.style.setProperty('--y', `${y}px`);
    const box = main.getBoundingClientRect();
    main.style.setProperty('--x', `${x - box.left}px`);
    main.style.setProperty('--y', `${y - box.top}px`);
  }, []);
  return <div ref={ref} className="intro" aria-hidden="true"><span><OwlMark /><b>{[...'Vigilante'].map((ch, n) => <i key={n} style={{ '--n': n } as React.CSSProperties}>{ch}</i>)}</b></span></div>;
};
