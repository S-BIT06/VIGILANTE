import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Github,
  Moon,
  ShieldCheck,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { uiSoundSynth } from '../../lib/uiSounds';

interface DemoVideoPlayerProps {
  /** Only turns true after the first-visit OwlIntroOverlay ends or is skipped */
  introCompleted: boolean;
}

// Normal, crisp pacing: ~4.2 seconds per scene (~29.4s total)
const CHAPTER_DURATION_SEC = 4.2;

const DEMO_CHAPTERS = [
  {
    id: 'login',
    url: 'vigilante.app / sign-in',
    label: 'Log in',
    caption: 'Sign in with GitHub or Gmail in seconds.',
  },
  {
    id: 'connect',
    url: 'vigilante.app / setup',
    label: 'Connect',
    caption: 'Your GitHub project loads automatically—switch projects or branches anytime.',
  },
  {
    id: 'prescan',
    url: 'vigilante.app / pre-scan',
    label: 'Pre-scan',
    caption: 'Quick safety checks confirm everything is green and estimate time and cost.',
  },
  {
    id: 'start',
    url: 'vigilante.app / night-shift',
    label: 'Start night',
    caption: 'Set your time window and budget cap—nothing merges without your approval.',
  },
  {
    id: 'close',
    url: 'vigilante.app / running',
    label: 'Close tab',
    caption: 'Close your laptop safely—Vigilante finishes cleanup tasks on the server overnight.',
  },
  {
    id: 'report',
    url: 'vigilante.app / morning-report',
    label: 'Report',
    caption: 'Wake up to a clear morning summary showing what needs you first.',
  },
  {
    id: 'pr',
    url: 'vigilante.app / pull-requests',
    label: 'Open PR',
    caption: 'Review plain-English proof and approve updates directly on GitHub.',
  },
];

const TOTAL_DURATION_SEC = DEMO_CHAPTERS.length * CHAPTER_DURATION_SEC;

export const DemoVideoPlayer: React.FC<DemoVideoPlayerProps> = ({ introCompleted }) => {
  const [playing, setPlaying] = useState(false);
  const [soundOn, setSoundOn] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  const prevChapterRef = useRef(0);
  const prevPhaseRef = useRef(0);

  const reducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  // Autoplay muted ONLY after the brand intro completes/skips and NEVER under reduced motion
  useEffect(() => {
    if (introCompleted && !reducedMotion) {
      setPlaying(true);
    }
  }, [introCompleted, reducedMotion]);

  // Smooth playback clock
  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setElapsedSec((prev) => {
        const next = prev + 0.1;
        return next >= TOTAL_DURATION_SEC ? 0 : next;
      });
    }, 100);
    return () => window.clearInterval(id);
  }, [playing]);

  const activeChapterIdx = Math.min(
    DEMO_CHAPTERS.length - 1,
    Math.floor(elapsedSec / CHAPTER_DURATION_SEC),
  );
  const chapterProgress = (elapsedSec % CHAPTER_DURATION_SEC) / CHAPTER_DURATION_SEC;
  const currentChapter = DEMO_CHAPTERS[activeChapterIdx];

  // Synchronized subtle UI audio cues when sound is unmuted
  useEffect(() => {
    const phase = Math.floor(chapterProgress * 4);
    if (!playing || !soundOn) {
      prevChapterRef.current = activeChapterIdx;
      prevPhaseRef.current = phase;
      return;
    }

    if (prevChapterRef.current !== activeChapterIdx) {
      prevChapterRef.current = activeChapterIdx;
      prevPhaseRef.current = phase;
      if (activeChapterIdx === 5) {
        uiSoundSynth.playMorningChime();
      } else {
        uiSoundSynth.playTransition();
      }
      return;
    }

    if (prevPhaseRef.current !== phase) {
      prevPhaseRef.current = phase;
      if (activeChapterIdx === 0 && phase === 1) {
        uiSoundSynth.playKeystroke();
      } else if (phase === 2 || phase === 3) {
        uiSoundSynth.playClick();
      }
    }
  }, [activeChapterIdx, chapterProgress, playing, soundOn]);

  const toggleSound = () => {
    const next = !soundOn;
    if (next) {
      uiSoundSynth.unlock();
      uiSoundSynth.playClick();
    }
    setSoundOn(next);
  };

  const jumpToChapter = (idx: number) => {
    setElapsedSec(idx * CHAPTER_DURATION_SEC);
    setPlaying(true);
    if (soundOn) {
      uiSoundSynth.playClick();
    }
  };

  const cursorCoords = (() => {
    const p = chapterProgress;
    switch (activeChapterIdx) {
      case 0:
        return p < 0.55 ? { x: 26 + p * 38, y: 66 - p * 30, clicking: false } : { x: 49, y: 44, clicking: p < 0.78 };
      case 1:
        return p < 0.55 ? { x: 32 + p * 40, y: 42 + p * 26, clicking: false } : { x: 64, y: 74, clicking: p < 0.78 };
      case 2:
        return p < 0.58 ? { x: 42, y: 34 + p * 42, clicking: false } : { x: 74, y: 78, clicking: p < 0.8 };
      case 3:
        return p < 0.55 ? { x: 36 + p * 46, y: 48 + p * 32, clicking: false } : { x: 72, y: 78, clicking: p < 0.78 };
      case 4:
        return p < 0.35 ? { x: 32, y: 14, clicking: p > 0.18 } : { x: 54, y: 54, clicking: false };
      case 5:
        return p < 0.55 ? { x: 44 + p * 42, y: 54 - p * 38, clicking: false } : { x: 76, y: 26, clicking: p < 0.78 };
      default:
        return p < 0.55 ? { x: 46 + p * 42, y: 60 - p * 44, clicking: false } : { x: 76, y: 30, clicking: p < 0.78 };
    }
  })();

  const checksTicked = Math.min(4, Math.floor(chapterProgress * 5) + 1);

  return (
    <div
      id="demo-video"
      className="group relative mx-auto flex w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[#3F3421]/90 bg-[#09090B]/92 shadow-[0_24px_80px_rgba(0,0,0,0.85),0_0_60px_rgba(212,162,76,0.12)] backdrop-blur-xl"
    >
      {/* Top Minimal Header — "DEMO" + Hover-Visible Speaker Icon */}
      <div className="flex items-center justify-between border-b border-[#22201C] bg-[#111113]/85 px-5 py-2.5">
        <span className="font-display text-xs tracking-[0.22em] text-[#FFD07B]">DEMO</span>
        <button
          type="button"
          onClick={toggleSound}
          aria-label={soundOn ? 'Mute' : 'Turn sound on'}
          title={soundOn ? 'Mute' : 'Turn sound on'}
          className={`flex h-8 w-8 items-center justify-center rounded-full border border-[#3F3421] bg-[#09090B] text-[#FFD07B] transition-opacity duration-200 ${
            soundOn
              ? 'opacity-100'
              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100'
          }`}
        >
          {soundOn ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4 text-[#9A968E]" />}
        </button>
      </div>

      {/* Modern Web-App Showcase Viewport (Aligned with Vigilante Obsidian & Gold theme) */}
      <div className="relative bg-gradient-to-b from-[#111113] to-[#070709] p-4 sm:p-6">
        <div className="relative overflow-hidden rounded-lg border border-[#22201C] bg-[#09090B] shadow-2xl">
          {/* Interactive App Screen Stage */}
          <div className="relative flex h-[255px] items-center justify-center overflow-hidden bg-gradient-to-br from-[#09090B] via-[#0D0C0A] to-[#111113] p-5 sm:h-[280px]">
            {/* Warm ambient backdrop glow */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 opacity-30"
              style={{
                backgroundImage:
                  'radial-gradient(circle at 50% 25%, rgba(212,162,76,0.22), transparent 65%)',
              }}
            />

            {/* Scene 0: Log in */}
            {activeChapterIdx === 0 && (
              <div className="relative z-10 w-full max-w-sm rounded-lg border border-[#3F3421] bg-[#111113]/95 p-4 shadow-lg">
                <h3 className="font-heading text-sm font-semibold text-[#F5F2EB]">
                  Welcome to Vigilante
                </h3>
                <p className="mt-1 text-xs text-[#9A968E]">
                  Sign in with GitHub to auto-select your project, or use your Gmail account.
                </p>
                <div className="mt-3 flex items-center justify-center gap-2 rounded-md border border-[#D4A24C] bg-[#09090B] py-2 text-xs font-medium text-[#F5F2EB]">
                  <Github className="h-4 w-4 text-[#FFD07B]" />
                  <span>Continue with GitHub</span>
                </div>
                <div className="mt-3 flex items-center justify-between rounded-md border border-[#22201C] bg-[#09090B] px-3 py-2 text-xs">
                  <span className="text-[#9A968E]">Password security</span>
                  <span className="font-medium text-[#FFD07B]">Strong</span>
                </div>
              </div>
            )}

            {/* Scene 1: Connect */}
            {activeChapterIdx === 1 && (
              <div className="relative z-10 w-full max-w-md rounded-lg border border-[#3F3421] bg-[#111113]/95 p-4 shadow-lg">
                <div className="flex items-center justify-between">
                  <h3 className="font-heading text-sm font-semibold text-[#F5F2EB]">
                    Choose Your Project
                  </h3>
                  <span className="rounded-full border border-[#3F3421] bg-[#09090B] px-2.5 py-0.5 text-[11px] text-[#FFD07B]">
                    Editable anytime
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2.5 text-xs">
                  <div className="rounded-md border border-[#22201C] bg-[#09090B] p-2.5">
                    <span className="block text-[11px] text-[#9A968E]">GitHub Project</span>
                    <span className="mt-0.5 block font-medium text-[#F5F2EB]">
                      my-team / web-app
                    </span>
                  </div>
                  <div className="rounded-md border border-[#D4A24C] bg-[#09090B] p-2.5">
                    <span className="block text-[11px] text-[#9A968E]">Target Branch</span>
                    <span className="mt-0.5 block font-medium text-[#FFD07B]">
                      {chapterProgress > 0.45 ? 'release-v2' : 'main'}
                    </span>
                  </div>
                </div>
                <div className="mt-3 flex items-center justify-between">
                  <span className="text-xs text-[#34D399]">Code health scanner connected</span>
                  <span className="rounded-md bg-[#D4A24C] px-3 py-1.5 text-xs font-semibold text-[#000000]">
                    Save Project
                  </span>
                </div>
              </div>
            )}

            {/* Scene 2: Pre-scan */}
            {activeChapterIdx === 2 && (
              <div className="relative z-10 w-full max-w-md rounded-lg border border-[#3F3421] bg-[#111113]/95 p-4 shadow-lg">
                <div className="flex items-center justify-between">
                  <h3 className="font-heading text-sm font-semibold text-[#F5F2EB]">
                    Safety Pre-Scan
                  </h3>
                  <span className="text-xs font-medium text-[#FFD07B]">
                    9 cleanups found · ~$0.11
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                  {[
                    'Project access',
                    'Quality scanner ready',
                    'Existing tests pass',
                    'Workers online',
                  ].map((item, i) => {
                    const ready = i < checksTicked;
                    return (
                      <div
                        key={item}
                        className="flex items-center justify-between rounded-md border border-[#22201C] bg-[#09090B] px-3 py-2"
                      >
                        <span className="text-[#F5F2EB]">{item}</span>
                        <span className={ready ? 'text-[#34D399]' : 'text-[#8F703B]'}>
                          {ready ? 'Ready' : 'Checking'}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="mt-3 flex justify-end">
                  <span className="rounded-md bg-[#D4A24C] px-3.5 py-1.5 text-xs font-semibold text-[#000000]">
                    Set Night Shift
                  </span>
                </div>
              </div>
            )}

            {/* Scene 3: Start night */}
            {activeChapterIdx === 3 && (
              <div className="relative z-10 w-full max-w-md rounded-lg border border-[#3F3421] bg-[#111113]/95 p-4 shadow-lg">
                <h3 className="font-heading text-sm font-semibold text-[#F5F2EB]">
                  Overnight Safety Limits
                </h3>
                <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                  <div className="rounded-md border border-[#22201C] bg-[#09090B] p-2.5">
                    <span className="block text-[11px] text-[#9A968E]">Time Limit</span>
                    <span className="mt-0.5 block font-semibold text-[#F5F2EB]">8 hours</span>
                  </div>
                  <div className="rounded-md border border-[#22201C] bg-[#09090B] p-2.5">
                    <span className="block text-[11px] text-[#9A968E]">Max Spend</span>
                    <span className="mt-0.5 block font-semibold text-[#FFD07B]">$10.00</span>
                  </div>
                  <div className="rounded-md border border-[#22201C] bg-[#09090B] p-2.5">
                    <span className="block text-[11px] text-[#9A968E]">Max Updates</span>
                    <span className="mt-0.5 block font-semibold text-[#F5F2EB]">5 PRs</span>
                  </div>
                </div>
                <div className="mt-3 flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs text-[#34D399]">
                    <ShieldCheck className="h-4 w-4" /> Human approval required
                  </span>
                  <span className="rounded-md bg-[#D4A24C] px-3.5 py-1.5 text-xs font-semibold text-[#000000]">
                    Start Night Shift
                  </span>
                </div>
              </div>
            )}

            {/* Scene 4: Close tab */}
            {activeChapterIdx === 4 && (
              <div className="relative z-10 w-full max-w-md rounded-lg border border-[#3F3421] bg-[#111113]/95 p-4 shadow-lg">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-sm font-semibold text-[#FFD07B]">
                    <Moon className="h-4 w-4" />
                    {chapterProgress < 0.35
                      ? 'Closing your laptop…'
                      : 'Working safely while you sleep'}
                  </span>
                  <span className="rounded-full bg-[#34D399]/15 px-2.5 py-0.5 text-[11px] text-[#34D399]">
                    Server Active
                  </span>
                </div>
                <p className="mt-2 text-xs text-[#9A968E]">
                  Every fix is tested and checked against your quality rules before preparing a
                  draft update.
                </p>
                <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                  <div className="rounded-md border border-[#22201C] bg-[#09090B] p-2.5">
                    <span className="block text-[11px] text-[#9A968E]">Waiting</span>
                    <span className="font-semibold text-[#F5F2EB]">3 tasks</span>
                  </div>
                  <div className="rounded-md border border-[#D4A24C] bg-[#09090B] p-2.5">
                    <span className="block text-[11px] text-[#F5A642]">Fixing</span>
                    <span className="font-semibold text-[#F5F2EB]">1 file</span>
                  </div>
                  <div className="rounded-md border border-[#34D399]/40 bg-[#09090B] p-2.5">
                    <span className="block text-[11px] text-[#34D399]">Verified</span>
                    <span className="font-semibold text-[#F5F2EB]">4 ready</span>
                  </div>
                </div>
              </div>
            )}

            {/* Scene 5: Report */}
            {activeChapterIdx === 5 && (
              <div className="relative z-10 w-full max-w-md rounded-lg border border-[#3F3421] bg-[#111113]/95 p-4 shadow-lg">
                <div className="flex items-center justify-between">
                  <h3 className="flex items-center gap-1.5 font-heading text-sm font-semibold text-[#FFD07B]">
                    <Sparkles className="h-4 w-4" /> Morning Handoff Summary
                  </h3>
                  <span className="rounded-md border border-[#D4A24C] px-2.5 py-1 text-[11px] font-medium text-[#FFD07B]">
                    Download Report
                  </span>
                </div>
                <div className="mt-3 space-y-2 text-xs">
                  <div className="rounded-md border border-[#E05A5A]/40 bg-[#E05A5A]/10 px-3 py-2 text-[#F5F2EB]">
                    <strong className="text-[#E05A5A]">Needs your review first:</strong> 1 skipped item
                    with clear guidance
                  </div>
                  <div className="rounded-md border border-[#34D399]/40 bg-[#09090B] px-3 py-2 text-[#F5F2EB]">
                    <strong className="text-[#34D399]">Ready to review:</strong> 4 verified fixes ·
                    Total cost $0.05
                  </div>
                </div>
              </div>
            )}

            {/* Scene 6: Open PR */}
            {activeChapterIdx === 6 && (
              <div className="relative z-10 w-full max-w-md rounded-lg border border-[#3F3421] bg-[#111113]/95 p-4 shadow-lg">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-heading text-sm font-semibold text-[#F5F2EB]">
                    Cleaned up unused helper code
                  </h3>
                  <span className="flex shrink-0 items-center gap-1 rounded-md bg-[#D4A24C] px-3 py-1.5 text-xs font-semibold text-[#000000]">
                    Approve on GitHub <ExternalLink className="h-3 w-3" />
                  </span>
                </div>
                <p className="mt-2 rounded-md border border-[#22201C] bg-[#09090B] p-2.5 text-xs text-[#9A968E]">
                  Removed an unused import in a single file so your code stays clean without
                  affecting any app features.
                </p>
                <div className="mt-3 flex flex-wrap gap-3 text-xs text-[#34D399]">
                  <span className="flex items-center gap-1">
                    <CheckCircle2 className="h-3.5 w-3.5" /> All tests passed
                  </span>
                  <span className="flex items-center gap-1">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Quality check passed
                  </span>
                  <span className="flex items-center gap-1">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Issue resolved
                  </span>
                </div>
              </div>
            )}

            {/* Animated Screen-Recording Mouse Cursor + Click Ripple */}
            {!reducedMotion && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute z-20 transition-all duration-300 ease-out"
                style={{
                  left: `${cursorCoords.x}%`,
                  top: `${cursorCoords.y}%`,
                }}
              >
                {cursorCoords.clicking && (
                  <span className="absolute -left-3 -top-3 h-7 w-7 animate-ping rounded-full border border-[#FFD07B]" />
                )}
                <svg width="18" height="22" viewBox="0 0 18 22" fill="none">
                  <path
                    d="M1 1L16 10.5L9.2 12.2L6.5 19.5L1 1Z"
                    fill="#FFD07B"
                    stroke="#000000"
                    strokeWidth="1.5"
                  />
                </svg>
              </div>
            )}
          </div>
        </div>

        {/* Clean Plain-English Caption Line (accessible with audio muted) */}
        <p
          role="note"
          aria-label="Video caption"
          className="mt-3 text-center text-xs text-[#9A968E]"
        >
          {currentChapter.caption}
        </p>
      </div>

      {/* Clickable Chapters (No numbering, no timestamps) */}
      <div
        role="tablist"
        aria-label="Demo chapters"
        className="grid grid-cols-2 gap-px border-t border-[#22201C] bg-[#22201C] sm:grid-cols-4 lg:grid-cols-7"
      >
        {DEMO_CHAPTERS.map((chap, idx) => {
          const active = idx === activeChapterIdx;
          return (
            <button
              key={chap.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => jumpToChapter(idx)}
              className={`px-3 py-2.5 text-center text-xs font-medium transition-colors ${
                active
                  ? 'bg-[#111113] text-[#FFD07B]'
                  : 'bg-[#09090B] text-[#9A968E] hover:text-[#F5F2EB]'
              }`}
            >
              {chap.label}
            </button>
          );
        })}
      </div>
    </div>
  );
};
