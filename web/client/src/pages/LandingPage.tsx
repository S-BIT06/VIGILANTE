import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { MotionConfig, motion, useReducedMotion, useScroll, useTransform } from 'framer-motion';
import {
  CheckCircle2,
  ChevronDown,
  FileCode2,
  GitPullRequest,
  Lock,
  Moon,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { DemoVideoPlayer } from '../components/brand/DemoVideoPlayer';

const WAYPOINTS = [
  { id: 'hero-stage', label: 'Hero' },
  { id: 'how-it-works', label: 'Steps' },
  { id: 'invariants', label: 'Safety' },
  { id: 'features', label: 'Features' },
  { id: 'faq', label: 'FAQ' },
];

const STEPS = [
  {
    num: '01',
    title: 'Connect',
    desc: 'Link your GitHub account (auto-defaulting your repository, editable anytime) and SonarQube Cloud token.',
  },
  {
    num: '02',
    title: 'Check',
    desc: 'Run the live 7-point Pre-scan to verify tests, CI, quota, and exact safe SonarQube issues before bedtime.',
  },
  {
    num: '03',
    title: 'Sleep',
    desc: 'Start a guarded night shift and close your laptop. Omega & Tirion work on the server and recover safely from restarts.',
  },
  {
    num: '04',
    title: 'Review',
    desc: 'Open your calm morning handoff report, inspect diffs and test output, and approve pull requests on GitHub.',
  },
];

const FAQS = [
  {
    q: 'Does Vigilante ever merge pull requests automatically?',
    a: 'No. Vigilante opens verified pull requests for your review on GitHub and never merges code without explicit human approval.',
  },
  {
    q: 'What happens if I close my browser or laptop after starting a night shift?',
    a: 'All shift state lives on the server. Omega & Tirion continue running overnight, checkpoint every step, and resume cleanly without repeating finished work.',
  },
  {
    q: 'How does Vigilante prevent runaway edits or secret leaks?',
    a: 'Every task touches at most one file, stops after at most two attempts, requires tests + SonarQube Quality Gate OK + issue-gone verification, and strips all secrets from test environments.',
  },
  {
    q: 'Can I log in with GitHub and still change which repository is analyzed?',
    a: 'Yes. Logging in with GitHub defaults your target repository to your GitHub account so setup is effortless, and you can edit the owner, repository, or branch at any time.',
  },
];

/**
 * Scroll-linked 3D spatial depth stage: as you scroll down, each section flies
 * forward out of the dark 3D Z-corridor into sharp focus, then recedes behind you.
 */
const DepthStage: React.FC<{
  id: string;
  children: React.ReactNode;
}> = ({ id, children }) => {
  const ref = useRef<HTMLElement | null>(null);
  const prefersReducedMotion = useReducedMotion();
  const { scrollYProgress } = useScroll({
    target: ref,
    offset: ['start end', 'end start'],
  });

  const scale = useTransform(scrollYProgress, [0, 0.35, 0.65, 1], [0.84, 1, 1, 1.06]);
  const opacity = useTransform(scrollYProgress, [0, 0.25, 0.78, 1], [0.18, 1, 1, 0.22]);
  const rotateX = useTransform(scrollYProgress, [0, 0.35, 0.65, 1], [10, 0, 0, -6]);
  const y = useTransform(scrollYProgress, [0, 0.35, 0.65, 1], [56, 0, 0, -32]);

  return (
    <motion.section
      ref={ref}
      id={id}
      style={
        prefersReducedMotion
          ? undefined
          : { scale, opacity, rotateX, y, transformPerspective: 1400 }
      }
      className="scroll-mt-24 border-t border-line/80 py-20"
    >
      {children}
    </motion.section>
  );
};

export const LandingPage: React.FC<{ introCompleted: boolean }> = (props) => (
  <MotionConfig reducedMotion="user">
    <Landing {...props} />
  </MotionConfig>
);

const Landing: React.FC<{ introCompleted: boolean }> = ({ introCompleted }) => {
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [depthMeters, setDepthMeters] = useState(0);
  const [activeWaypoint, setActiveWaypoint] = useState('hero-stage');

  useEffect(() => {
    const onScroll = () => {
      const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      const ratio = Math.max(0, Math.min(1, window.scrollY / maxScroll));
      setDepthMeters(Math.round(ratio * 2400));

      let current = WAYPOINTS[0].id;
      for (const wp of WAYPOINTS) {
        const el = document.getElementById(wp.id);
        if (el) {
          const rect = el.getBoundingClientRect();
          if (rect.top <= window.innerHeight * 0.45) {
            current = wp.id;
          }
        }
      }
      setActiveWaypoint(current);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const waypointRail = (
    <nav
      aria-label="3D corridor waypoints"
      className="fixed right-5 top-1/2 z-20 hidden -translate-y-1/2 flex-col items-end gap-2.5 xl:flex"
    >
      <div className="mb-1 border border-line-hi bg-well/90 px-2.5 py-1 text-xs text-brand-hi rounded-full">
        Z: -{String(depthMeters).padStart(4, '0')}m
      </div>
      {WAYPOINTS.map((wp) => {
        const active = activeWaypoint === wp.id;
        return (
          <a
            key={wp.id}
            href={`#${wp.id}`}
            className={`group flex items-center gap-2 border px-2.5 py-1 text-xs transition-all rounded-full ${
              active
                ? 'border-brand bg-raise/95 text-brand-hi'
                : 'border-line bg-well/70 text-mute hover:border-line-hi hover:text-ink'
            }`}
          >
            <span>{wp.label}</span>
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: active ? 'var(--color-brand-hi)' : 'var(--color-line-hi)' }}
            />
          </a>
        );
      })}
    </nav>
  );

  return (
    <div className="relative mx-auto max-w-6xl px-4 pb-24 sm:px-6 xl:pr-40 2xl:pr-6">
      {typeof document !== 'undefined' ? createPortal(waypointRail, document.body) : waypointRail}

      {/* Centralized Hero Stage */}
      <section
        id="hero-stage"
        className="flex min-h-[calc(100vh-76px)] flex-col items-center justify-center py-8 text-center"
      >
        <div className="mb-4 inline-flex items-center gap-2 border border-line-hi bg-well/90 px-3.5 py-1 backdrop-blur-sm rounded-full">
          <Moon className="h-3.5 w-3.5 text-warn" />
          <span className="text-xs text-brand">
            Overnight Debugging Agent
          </span>
        </div>

        <h1 className="page-title">
          VIGILANTE
        </h1>

        <p className="mt-4 max-w-2xl text-xl font-medium leading-relaxed text-ink sm:text-2xl">
          Clock out with tech debt. Wake up to clean PRs.
        </p>

        <div className="mt-7 flex justify-center">
          <Link
            to="/signup"
            className="btn btn-primary"
          >
            Get started
          </Link>
        </div>

        <div className="mt-10 w-full">
          <DemoVideoPlayer introCompleted={introCompleted} />
        </div>
      </section>

      {/* 1. Four Steps */}
      <DepthStage id="how-it-works">
        <div className="mb-8">
          <h2 className="text-2xl text-ink">
            Four Surgical Steps
          </h2>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((s) => (
            <div key={s.num} className="card p-5">
              <div className="text-xs text-brand">{s.num}</div>
              <h3 className="mt-2 text-lg font-semibold text-ink">
                {s.title}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-mute">{s.desc}</p>
            </div>
          ))}
        </div>
      </DepthStage>

      {/* 2. Safety Promises */}
      <DepthStage id="invariants">
        <div className="mb-8">
          <h2 className="text-2xl text-ink">
            Safety Promises
          </h2>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          <div className="card p-6">
            <GitPullRequest className="h-5 w-5 text-brand" />
            <h3 className="mt-3 text-base font-semibold text-ink">
              Nothing merges without human approval
            </h3>
            <p className="mt-2 text-sm text-mute">
              Every fix stays on an isolated branch and opens a GitHub pull request with complete
              test &amp; quality-gate evidence.
            </p>
          </div>
          <div className="card p-6">
            <ShieldCheck className="h-5 w-5 text-brand-hi" />
            <h3 className="mt-3 text-base font-semibold text-ink">
              Only allowed rules
            </h3>
            <p className="mt-2 text-sm text-mute">
              You explicitly approve the SonarQube rule allowlist and file exclusions during
              Pre-scan before the shift launches.
            </p>
          </div>
          <div className="card p-6">
            <FileCode2 className="h-5 w-5 text-warn" />
            <h3 className="mt-3 text-base font-semibold text-ink">
              One file per task
            </h3>
            <p className="mt-2 text-sm text-mute">
              Tirion is strictly scoped to a single file per issue and capped at 2 attempts, keeping
              morning diffs effortless to review.
            </p>
          </div>
        </div>
      </DepthStage>

      {/* 3. Feature Highlights */}
      <DepthStage id="features">
        <div className="mb-8">
          <h2 className="text-2xl text-ink">
            Feature Highlights
          </h2>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="card p-6">
            <div className="flex items-center gap-2 text-brand-hi">
              <CheckCircle2 className="h-4 w-4 text-brand-hi" />
              <h3 className="text-base font-semibold">Triple-Gate Verification</h3>
            </div>
            <p className="mt-2 text-sm text-mute">
              A fix only counts as Done if repository tests pass in a secret-free sandbox, SonarQube
              Quality Gate returns OK, and the issue is verified closed.
            </p>
          </div>
          <div className="card p-6">
            <div className="flex items-center gap-2 text-brand-hi">
              <Lock className="h-4 w-4 text-brand" />
              <h3 className="text-base font-semibold">Encrypted Key Vault &amp; GitHub Defaulting</h3>
            </div>
            <p className="mt-2 text-sm text-mute">
              Sign in with GitHub to auto-default your repository namespace (editable anytime). API
              keys are encrypted at rest with AES-256-GCM and never sent back to the browser.
            </p>
          </div>
          <div className="card p-6">
            <div className="flex items-center gap-2 text-brand-hi">
              <Terminal className="h-4 w-4 text-warn" />
              <h3 className="text-base font-semibold">Crash-Resilient Server Persistence</h3>
            </div>
            <p className="mt-2 text-sm text-mute">
              Close your tab after launching. If the server restarts mid-night, Omega resumes from
              the exact saved checkpoint without repeating completed work.
            </p>
          </div>
          <div className="card p-6">
            <div className="flex items-center gap-2 text-brand-hi">
              <Moon className="h-4 w-4 text-brand" />
              <h3 className="text-base font-semibold">Failures-First Morning Handoff</h3>
            </div>
            <p className="mt-2 text-sm text-mute">
              Wake up to a structured summary prioritizing skipped or attention-needed items first,
              followed by verified PRs and downloadable Markdown reports.
            </p>
          </div>
        </div>
      </DepthStage>

      {/* 4. FAQ */}
      <DepthStage id="faq">
        <div className="mb-8">
          <h2 className="text-2xl text-ink">FAQ</h2>
        </div>

        <div className="space-y-3">
          {FAQS.map((item, idx) => {
            const isOpen = openFaq === idx;
            return (
              <div key={item.q} className="card">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => setOpenFaq(isOpen ? null : idx)}
                  className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left"
                >
                  <span className="text-sm font-semibold text-ink">
                    {item.q}
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-brand transition-transform ${
                      isOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                {isOpen && (
                  <div className="border-t border-line px-5 py-4 text-sm leading-relaxed text-mute">
                    {item.a}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </DepthStage>

      {/* Centered Footer (Right-side links removed, brand centered) */}
      <footer className="border-t border-line pt-10 text-center text-xs text-mute">
        <div className="flex flex-col items-center justify-center gap-1.5">
          <span className="text-xs text-brand">VIGILANTE</span>
          <span className="text-xs text-mute">
            Overnight Debugging Agent
          </span>
        </div>
      </footer>
    </div>
  );
};
