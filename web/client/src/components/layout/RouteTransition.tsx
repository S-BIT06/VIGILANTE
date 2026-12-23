import React, { useEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

const scrollCache = new Map<string, number>();

/** Restores scroll on back/forward, starts new pages at the top, and moves focus to the content. */
export const RouteTransition: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { key, pathname, hash } = useLocation();
  const navType = useNavigationType();
  const prevKey = useRef(key);
  const prevPath = useRef(pathname);

  useEffect(() => {
    if (prevKey.current === key) return;
    scrollCache.set(prevKey.current, window.scrollY);
    prevKey.current = key;
    const samePage = prevPath.current === pathname;
    prevPath.current = pathname;
    if (navType === 'POP') window.scrollTo(0, scrollCache.get(key) ?? 0);
    // Picking an item or a filter on the same page keeps its place and focus.
    else if (samePage) return;
    else if (!hash) window.scrollTo(0, 0);
    document.getElementById('main-content')?.focus({ preventScroll: true });
  }, [key, pathname, hash, navType]);

  return <>{children}</>;
};
