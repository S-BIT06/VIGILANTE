import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';

interface RouteTransitionProps {
  children: React.ReactNode;
}

const scrollCache = new Map<string, number>();

function routeSectorLabel(pathname: string): string {
  if (pathname === '/') return 'SECTOR // ENTRY STAGE';
  const clean = pathname.replace(/^\//, '').split('/')[0] || 'CORE';
  return `SECTOR // ${clean.replace(/-/g, ' ').toUpperCase()}`;
}

/**
 * Shared techfest.org-inspired 3D Portal Warp Route Transition:
 * - Covers every route change including browser back/forward (POP).
 * - Triggers 3D WebGL camera warp burst (`vigilante:warp`) + chamfered obsidian/gold
 *   geometric aperture blades sweeping over 480ms.
 * - Never delays route mounting or parallel API fetches.
 * - Preserves scroll position on POP and restores keyboard focus to #main-content.
 * - Collapses cleanly to a fast fade when prefers-reduced-motion is active.
 */
export const RouteTransition: React.FC<RouteTransitionProps> = ({ children }) => {
  const location = useLocation();
  const navType = useNavigationType();
  const prefersReducedMotion = useReducedMotion();
  const [warping, setWarping] = useState(false);
  const [sectorLabel, setSectorLabel] = useState(() => routeSectorLabel(location.pathname));
  const prevKeyRef = useRef<string>(location.key || location.pathname);

  useEffect(() => {
    const prevKey = prevKeyRef.current;
    const nextKey = location.key || location.pathname;

    if (prevKey !== nextKey) {
      scrollCache.set(prevKey, window.scrollY);
      prevKeyRef.current = nextKey;
      setSectorLabel(routeSectorLabel(location.pathname));

      if (navType === 'POP') {
        const saved = scrollCache.get(nextKey) ?? 0;
        window.scrollTo({ top: saved, behavior: 'auto' });
      } else if (!location.hash) {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }

      const mainEl = document.getElementById('main-content');
      if (mainEl) {
        mainEl.focus({ preventScroll: true });
      }

      if (!prefersReducedMotion) {
        window.dispatchEvent(new CustomEvent('vigilante:warp'));
        setWarping(true);
        const timer = window.setTimeout(() => setWarping(false), 480);
        return () => window.clearTimeout(timer);
      }
    }
    return undefined;
  }, [location.key, location.pathname, location.hash, navType, prefersReducedMotion]);

  return (
    <div className="relative min-h-screen" style={{ perspective: '1200px' }}>
      {/* Shared 480ms 3D Geometric Portal Warp Curtain */}
      <AnimatePresence>
        {warping && !prefersReducedMotion && (
          <motion.div
            key={`portal-${location.pathname}-${location.key}`}
            aria-hidden="true"
            initial={{ opacity: 1 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center overflow-hidden"
          >
            {/* Left beveled obsidian shutter */}
            <motion.div
              initial={{ x: '-105%' }}
              animate={{ x: ['-105%', '0%', '-105%'] }}
              transition={{ duration: 0.48, times: [0, 0.42, 1], ease: [0.76, 0, 0.24, 1] }}
              className="absolute inset-y-0 left-0 w-1/2 border-r border-[#D4A24C]/80 bg-[#000000]/92 shadow-[8px_0_30px_rgba(212,162,76,0.22)]"
            />
            {/* Right beveled obsidian shutter */}
            <motion.div
              initial={{ x: '105%' }}
              animate={{ x: ['105%', '0%', '105%'] }}
              transition={{ duration: 0.48, times: [0, 0.42, 1], ease: [0.76, 0, 0.24, 1] }}
              className="absolute inset-y-0 right-0 w-1/2 border-l border-[#D4A24C]/80 bg-[#000000]/92 shadow-[-8px_0_30px_rgba(212,162,76,0.22)]"
            />

            {/* Center < > Reticle & Sector HUD */}
            <motion.div
              initial={{ scale: 0.72, opacity: 0 }}
              animate={{ scale: [0.72, 1.06, 1.35], opacity: [0, 1, 0] }}
              transition={{ duration: 0.48, times: [0, 0.42, 1], ease: [0.22, 1, 0.36, 1] }}
              className="relative z-10 flex flex-col items-center gap-2 border border-[#D4A24C]/70 bg-[#09090B]/95 px-6 py-3"
              style={{
                clipPath:
                  'polygon(12px 0, 100% 0, 100% calc(100% - 12px), calc(100% - 12px) 100%, 0 100%, 0 12px)',
              }}
            >
              <span className="font-mono-tabular text-[11px] uppercase tracking-[0.26em] text-[#FFD07B]">
                &lt; {sectorLabel} &gt;
              </span>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Incoming route emerges forward along Z-depth without blocking mount/fetches */}
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={location.pathname}
          initial={
            prefersReducedMotion
              ? { opacity: 0 }
              : { opacity: 0, scale: 0.96, y: 12 }
          }
          animate={
            prefersReducedMotion
              ? { opacity: 1 }
              : { opacity: 1, scale: 1, y: 0 }
          }
          exit={
            prefersReducedMotion
              ? { opacity: 0 }
              : { opacity: 0, scale: 1.02, y: -8 }
          }
          transition={
            prefersReducedMotion
              ? { duration: 0.14 }
              : { duration: 0.42, ease: [0.22, 1, 0.36, 1] }
          }
        >
          {children}
        </motion.div>
      </AnimatePresence>
    </div>
  );
};
