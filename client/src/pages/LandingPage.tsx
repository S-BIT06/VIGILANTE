import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { motion, useReducedMotion, useScroll, useTransform } from 'framer-motion';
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
      className="scroll-mt-24 border-t border-[#22201C]/80 py-20"
    >
      {children}
    </motion.section>
  );
};

export const LandingPage: React.FC<{ introCompleted: boolean }> = ({ introCompleted }) => {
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
      <div className="mb-1 border border-[#3F3421] bg-[#09090B]/90 px-2.5 py-1 font-mono-tabular text-[10px] tracking-[0.18em] text-[#FFD07B]">
        Z: -{String(depthMeters).padStart(4, '0')}m
      </div>
      {WAYPOINTS.map((wp) => {
        const active = activeWaypoint === wp.id;
        return (
          <a
            key={wp.id}
            href={`#${wp.id}`}
            className={`group flex items-center gap-2 border px-2.5 py-1 text-[11px] uppercase tracking-[0.14em] transition-all ${
              active
                ? 'border-[#D4A24C] bg-[#111113]/95 text-[#FFD07B]'
                : 'border-[#22201C] bg-[#09090B]/70 text-[#9A968E] hover:border-[#3F3421] hover:text-[#F5F2EB]'
            }`}
          >
            <span>{wp.label}</span>
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: active ? '#FFD07B' : '#3F3421' }}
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
        <div className="mb-4 inline-flex items-center gap-2 border border-[#3F3421] bg-[#09090B]/90 px-3.5 py-1 backdrop-blur-sm">
          <Moon className="h-3.5 w-3.5 text-[#F5A642]" />
          <span className="font-mono-tabular text-[11px] uppercase tracking-[0.2em] text-[#D4A24C]">
            Overnight Debugging Agent
          </span>
        </div>

        <h1 className="font-display gold-gradient-text text-4xl font-bold tracking-[0.2em] sm:text-6xl">
          VIGILANTE
        </h1>

        <p className="font-tagline mt-4 max-w-2xl text-xl font-medium leading-relaxed text-[#F5F2EB] sm:text-2xl">
          Clock out with tech debt. Wake up to clean PRs.
        </p>

        <div className="mt-7 flex justify-center">
          <Link
            to="/signup"
            className="chamfer-sm gold-btn px-8 py-3.5 text-xs uppercase tracking-[0.18em]"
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
          <h2 className="font-display text-2xl tracking-[0.16em] text-[#F5F2EB]">
            Four Surgical Steps
          </h2>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((s) => (
            <div key={s.num} className="hud-panel chamfer-sm p-5">
              <div className="font-mono-tabular text-xs text-[#D4A24C]">{s.num}</div>
              <h3 className="font-heading mt-2 text-lg font-semibold text-[#F5F2EB]">
                {s.title}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-[#9A968E]">{s.desc}</p>
            </div>
          ))}
        </div>
      </DepthStage>

      {/* 2. Safety Promises */}
      <DepthStage id="invariants">
        <div className="mb-8">
          <h2 className="font-display text-2xl tracking-[0.16em] text-[#F5F2EB]">
            Safety Promises
          </h2>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          <div className="hud-panel chamfer-sm p-6">
            <GitPullRequest className="h-5 w-5 text-[#D4A24C]" />
            <h3 className="font-heading mt-3 text-base font-semibold text-[#F5F2EB]">
              Nothing merges without human approval
            </h3>
            <p className="mt-2 text-sm text-[#9A968E]">
              Every fix stays on an isolated branch and opens a GitHub pull request with complete
              test &amp; quality-gate evidence.
            </p>
          </div>
          <div className="hud-panel chamfer-sm p-6">
            <ShieldCheck className="h-5 w-5 text-[#34D399]" />
            <h3 className="font-heading mt-3 text-base font-semibold text-[#F5F2EB]">
              Only allowed rules
            </h3>
            <p className="mt-2 text-sm text-[#9A968E]">
              You explicitly approve the SonarQube rule allowlist and file exclusions during
              Pre-scan before the shift launches.
            </p>
          </div>
          <div className="hud-panel chamfer-sm p-6">
            <FileCode2 className="h-5 w-5 text-[#F5A642]" />
            <h3 className="font-heading mt-3 text-base font-semibold text-[#F5F2EB]">
              One file per task
            </h3>
            <p className="mt-2 text-sm text-[#9A968E]">
              Tirion is strictly scoped to a single file per issue and capped at 2 attempts, keeping
              morning diffs effortless to review.
            </p>
          </div>
        </div>
      </DepthStage>

      {/* 3. Feature Highlights */}
      <DepthStage id="features">
        <div className="mb-8">
          <h2 className="font-display text-2xl tracking-[0.16em] text-[#F5F2EB]">
            Feature Highlights
          </h2>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="hud-panel chamfer-sm p-6">
            <div className="flex items-center gap-2 text-[#FFD07B]">
              <CheckCircle2 className="h-4 w-4 text-[#34D399]" />
              <h3 className="font-heading text-base font-semibold">Triple-Gate Verification</h3>
            </div>
            <p className="mt-2 text-sm text-[#9A968E]">
              A fix only counts as Done if repository tests pass in a secret-free sandbox, SonarQube
              Quality Gate returns OK, and the issue is verified closed.
            </p>
          </div>
          <div className="hud-panel chamfer-sm p-6">
            <div className="flex items-center gap-2 text-[#FFD07B]">
              <Lock className="h-4 w-4 text-[#D4A24C]" />
              <h3 className="font-heading text-base font-semibold">Encrypted Key Vault &amp; GitHub Defaulting</h3>
            </div>
            <p className="mt-2 text-sm text-[#9A968E]">
              Sign in with GitHub to auto-default your repository namespace (editable anytime). API
              keys are encrypted at rest with AES-256-GCM and never sent back to the browser.
            </p>
          </div>
          <div className="hud-panel chamfer-sm p-6">
            <div className="flex items-center gap-2 text-[#FFD07B]">
              <Terminal className="h-4 w-4 text-[#F5A642]" />
              <h3 className="font-heading text-base font-semibold">Crash-Resilient Server Persistence</h3>
            </div>
            <p className="mt-2 text-sm text-[#9A968E]">
              Close your tab after launching. If the server restarts mid-night, Omega resumes from
              the exact saved checkpoint without repeating completed work.
            </p>
          </div>
          <div className="hud-panel chamfer-sm p-6">
            <div className="flex items-center gap-2 text-[#FFD07B]">
              <Moon className="h-4 w-4 text-[#D4A24C]" />
              <h3 className="font-heading text-base font-semibold">Failures-First Morning Handoff</h3>
            </div>
            <p className="mt-2 text-sm text-[#9A968E]">
              Wake up to a structured summary prioritizing skipped or attention-needed items first,
              followed by verified PRs and downloadable Markdown reports.
            </p>
          </div>
        </div>
      </DepthStage>

      {/* 4. FAQ */}
      <DepthStage id="faq">
        <div className="mb-8">
          <h2 className="font-display text-2xl tracking-[0.16em] text-[#F5F2EB]">FAQ</h2>
        </div>

        <div className="space-y-3">
          {FAQS.map((item, idx) => {
            const isOpen = openFaq === idx;
            return (
              <div key={item.q} className="hud-panel">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => setOpenFaq(isOpen ? null : idx)}
                  className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left"
                >
                  <span className="font-heading text-sm font-semibold text-[#F5F2EB]">
                    {item.q}
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-[#D4A24C] transition-transform ${
                      isOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                {isOpen && (
                  <div className="border-t border-[#22201C] px-5 py-4 text-sm leading-relaxed text-[#9A968E]">
                    {item.a}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </DepthStage>

      {/* Centered Footer (Right-side links removed, brand centered) */}
      <footer className="border-t border-[#22201C] pt-10 text-center text-xs text-[#9A968E]">
        <div className="flex flex-col items-center justify-center gap-1.5">
          <span className="font-display text-xs tracking-[0.22em] text-[#D4A24C]">VIGILANTE</span>
          <span className="font-mono-tabular text-[11px] text-[#8F703B]">
            Overnight Debugging Agent
          </span>
        </div>
      </footer>
    </div>
  );
};
