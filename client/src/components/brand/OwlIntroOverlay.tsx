import React, { useEffect, useRef, useState } from 'react';

export const INTRO_SEEN_KEY = 'vigilante_intro_seen_v1';

interface OwlIntroOverlayProps {
  onDone: () => void;
}

/**
 * Plays the supplied 5.376s owl intro video once on the user's first browser visit.
 * Renders over the already-mounted landing page so loading is never blocked.
 * Never shows a "Replay intro" control anywhere in the app.
 */
export const OwlIntroOverlay: React.FC<OwlIntroOverlayProps> = ({ onDone }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const skipButtonRef = useRef<HTMLButtonElement | null>(null);
  const [fadingOut, setFadingOut] = useState(false);

  const finishIntro = () => {
    try {
      window.localStorage.setItem(INTRO_SEEN_KEY, '1');
    } catch {
      // Ignore storage quota errors
    }
    setFadingOut(true);
    window.setTimeout(() => {
      onDone();
    }, 320);
  };

  useEffect(() => {
    // Check reduced motion preference immediately
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      try {
        window.localStorage.setItem(INTRO_SEEN_KEY, '1');
      } catch {
        // Ignore
      }
      onDone();
      return;
    }

    skipButtonRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        finishIntro();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    // Safety fallback in case video playback stalls in headless/restricted environments
    const safetyTimer = window.setTimeout(() => {
      finishIntro();
    }, 7000);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.clearTimeout(safetyTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Vigilante Brand Introduction"
      className={`fixed inset-0 z-50 flex items-center justify-center bg-[#000000] transition-opacity duration-300 ${
        fadingOut ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      <video
        ref={videoRef}
        src="/assets/vigilante-intro.mp4"
        autoPlay
        muted
        playsInline
        preload="auto"
        onEnded={finishIntro}
        onError={finishIntro}
        className="h-full w-full max-w-5xl object-contain"
      />

      <button
        ref={skipButtonRef}
        type="button"
        onClick={finishIntro}
        className="chamfer-sm obsidian-btn fixed bottom-6 right-6 z-10 px-4 py-2 text-xs font-mono-tabular uppercase tracking-[0.18em] text-[#F5F2EB] hover:text-[#FFD07B]"
      >
        Skip intro <span className="ml-2 text-[#8F703B]">[ESC]</span>
      </button>
    </div>
  );
};

export function shouldPlayIntro(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.localStorage.getItem(INTRO_SEEN_KEY) === '1') {
      return false;
    }
    if (
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      window.localStorage.setItem(INTRO_SEEN_KEY, '1');
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
