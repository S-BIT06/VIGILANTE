import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Moon, ShieldCheck } from 'lucide-react';
import { DEFAULT_SAFE_SONAR_RULES } from '@vigilante/shared';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { StatePanel } from '../components/ui/StatePanel';

interface RepoItem {
  id: string;
  fullName: string;
  selectedBranch: string;
  allowedRules: string[];
  excludedPaths: string[];
}

export const StartShiftPage: React.FC = () => {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { refreshSession } = useAuth();

  const [repos, setRepos] = useState<RepoItem[]>([]);
  const [selectedRepoId, setSelectedRepoId] = useState(params.get('repoId') || '');
  const [windowMinutes, setWindowMinutes] = useState(480);
  const [budgetLimitUsd, setBudgetLimitUsd] = useState(10);
  const [maxPullRequests, setMaxPullRequests] = useState(5);
  const [allowedRules, setAllowedRules] = useState<string[]>([...DEFAULT_SAFE_SONAR_RULES]);
  const [excludedText, setExcludedText] = useState('dist/**, node_modules/**, **/*.test.*');
  const [isDryRun, setIsDryRun] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [startedShift, setStartedShift] = useState<{
    shiftId: string;
    queuedTasks: number;
  } | null>(null);

  const loadRepos = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ repositories: RepoItem[] }>('/api/repositories');
      setRepos(res.repositories);
      const target =
        res.repositories.find((r) => r.id === params.get('repoId')) ?? res.repositories[0];
      if (target) {
        setSelectedRepoId(target.id);
        setAllowedRules(target.allowedRules);
        setExcludedText(target.excludedPaths.join(', '));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load repositories.');
    } finally {
      setLoading(false);
    }
  }, [params]);

  useEffect(() => {
    void loadRepos();
  }, [loadRepos]);

  const toggleRule = (rule: string) => {
    setAllowedRules((prev) =>
      prev.includes(rule) ? prev.filter((r) => r !== rule) : [...prev, rule],
    );
  };

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const excludedFiles = excludedText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await apiRequest<{
        shiftId: string;
        queuedTasks: number;
        safeToCloseTab: boolean;
      }>('/api/shifts', {
        method: 'POST',
        body: JSON.stringify({
          repositoryId: selectedRepoId,
          windowMinutes,
          budgetLimitUsd,
          maxPullRequests,
          allowedRules,
          excludedFiles,
          isDryRun,
        }),
      });

      await refreshSession();
      setStartedShift({ shiftId: res.shiftId, queuedTasks: res.queuedTasks });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start night shift.');
    } finally {
      setSubmitting(false);
    }
  };

  const activeRepo = repos.find((r) => r.id === selectedRepoId);

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <div className="mb-6">
        <span className="font-mono-tabular text-[11px] uppercase tracking-[0.2em] text-[#8F703B]">
          Night Shift Launcher &amp; Guardrails
        </span>
        <h1 className="font-display mt-1 text-2xl tracking-[0.14em] text-[#F5F2EB]">
          Start a Night Shift
        </h1>
      </div>

      <StatePanel
        loading={loading}
        error={error}
        onRetry={loadRepos}
        empty={repos.length === 0}
        emptyTitle="No repository connected"
        emptyDescription="Connect a GitHub repository in Setup before launching a night shift."
        emptyAction={
          <Link
            to="/setup"
            className="chamfer-sm gold-btn inline-block px-5 py-2.5 text-xs uppercase tracking-[0.14em]"
          >
            Open Setup Wizard
          </Link>
        }
      >
        {startedShift ? (
          <div className="hud-panel chamfer-box p-8">
            <div className="flex items-center gap-2 text-[#34D399]">
              <Moon className="h-5 w-5" />
              <span className="font-mono-tabular text-xs uppercase tracking-[0.18em]">
                {isDryRun ? 'Dry run running on server' : 'Night shift running on server'}
              </span>
            </div>
            <h2 className="font-display mt-3 text-xl tracking-[0.12em] text-[#F5F2EB]">
              It is safe to close this tab
            </h2>
            <p className="mt-2 text-sm text-[#9A968E]">
              Omega queued {startedShift.queuedTasks} safe task(s) on {activeRepo?.fullName}. All
              execution state persists on the server and resumes automatically across restarts.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => navigate(`/night-shifts/${startedShift.shiftId}`)}
                className="chamfer-sm gold-btn px-5 py-2.5 text-xs uppercase tracking-[0.14em]"
              >
                Watch live night view
              </button>
              <Link
                to="/dashboard"
                className="chamfer-sm obsidian-btn px-5 py-2.5 text-xs uppercase tracking-[0.14em]"
              >
                Return to dashboard
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={handleStart} className="space-y-6">
            <section className="hud-panel chamfer-box space-y-5 p-6">
              <div>
                <label htmlFor="shift-repo" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                  Target Repository
                </label>
                <select
                  id="shift-repo"
                  value={selectedRepoId}
                  onChange={(e) => setSelectedRepoId(e.target.value)}
                  className="mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2.5 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
                >
                  {repos.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.fullName} ({r.selectedBranch})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label htmlFor="shift-window" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                    Time Window (min)
                  </label>
                  <input
                    id="shift-window"
                    type="number"
                    min={15}
                    max={720}
                    value={windowMinutes}
                    onChange={(e) => setWindowMinutes(Number(e.target.value))}
                    className="font-mono-tabular mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-sm text-[#F5F2EB]"
                  />
                </div>
                <div>
                  <label htmlFor="shift-budget" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                    Budget Limit (USD)
                  </label>
                  <input
                    id="shift-budget"
                    type="number"
                    min={0.5}
                    max={500}
                    step="0.5"
                    value={budgetLimitUsd}
                    onChange={(e) => setBudgetLimitUsd(Number(e.target.value))}
                    className="font-mono-tabular mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-sm text-[#F5F2EB]"
                  />
                </div>
                <div>
                  <label htmlFor="shift-max-prs" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                    Maximum Pull Requests
                  </label>
                  <input
                    id="shift-max-prs"
                    type="number"
                    min={1}
                    max={50}
                    value={maxPullRequests}
                    onChange={(e) => setMaxPullRequests(Number(e.target.value))}
                    className="font-mono-tabular mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-sm text-[#F5F2EB]"
                  />
                </div>
              </div>

              <div>
                <span className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                  Allowed SonarQube Rules
                </span>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {DEFAULT_SAFE_SONAR_RULES.map((rule) => (
                    <label
                      key={rule}
                      className="flex items-center gap-2 border border-[#22201C] bg-[#09090B] px-3 py-2 font-mono-tabular text-xs text-[#F5F2EB]"
                    >
                      <input
                        type="checkbox"
                        checked={allowedRules.includes(rule)}
                        onChange={() => toggleRule(rule)}
                        className="accent-[#D4A24C]"
                      />
                      {rule}
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="shift-excluded" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                  Excluded Files (comma-separated)
                </label>
                <input
                  id="shift-excluded"
                  type="text"
                  value={excludedText}
                  onChange={(e) => setExcludedText(e.target.value)}
                  className="font-mono-tabular mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-xs text-[#F5F2EB]"
                />
              </div>

              {/* P2 Dry run switch */}
              <label className="flex items-start gap-3 border border-[#3F3421] bg-[#111113] p-4">
                <input
                  type="checkbox"
                  checked={isDryRun}
                  onChange={(e) => setIsDryRun(e.target.checked)}
                  className="mt-1 accent-[#D4A24C]"
                />
                <div>
                  <span className="text-sm font-semibold text-[#FFD07B]">
                    Dry run (list planned fixes without changing code or opening PRs)
                  </span>
                  <p className="mt-0.5 text-xs text-[#9A968E]">
                    Runs Omega planning and produces a morning summary with zero repository writes.
                  </p>
                </div>
              </label>
            </section>

            {/* Guardrails Summary: Exactly what WILL and WILL NOT happen */}
            <section className="hud-card chamfer-box p-6">
              <div className="flex items-center gap-2 text-[#D4A24C]">
                <ShieldCheck className="h-5 w-5" />
                <h2 className="font-heading text-base font-semibold text-[#F5F2EB]">
                  Exact Shift Contract
                </h2>
              </div>
              <div className="mt-4 grid gap-4 sm:grid-cols-2 text-xs">
                <div className="border border-[#34D399]/30 bg-[#34D399]/5 p-4">
                  <div className="font-mono-tabular uppercase tracking-wider text-[#34D399]">
                    What WILL happen
                  </div>
                  <ul className="mt-2 list-disc space-y-1.5 pl-4 text-[#F5F2EB]">
                    <li>
                      {isDryRun
                        ? 'Plan targeted fixes for allowed rules only.'
                        : `Create isolated branches from ${activeRepo?.selectedBranch || 'main'}, modifying strictly one file per task.`}
                    </li>
                    <li>Run up to 2 attempts per issue, stopping at ${budgetLimitUsd.toFixed(2)} or {windowMinutes} min.</li>
                    <li>Require passing tests, SonarQube Quality Gate OK, and issue closure before opening up to {maxPullRequests} PR(s).</li>
                  </ul>
                </div>
                <div className="border border-[#E05A5A]/30 bg-[#E05A5A]/5 p-4">
                  <div className="font-mono-tabular uppercase tracking-wider text-[#E05A5A]">
                    What WILL NOT happen
                  </div>
                  <ul className="mt-2 list-disc space-y-1.5 pl-4 text-[#F5F2EB]">
                    <li>Vigilante will NEVER merge a pull request automatically.</li>
                    <li>Tirion will NEVER touch excluded paths or disallowed rules.</li>
                    <li>API tokens and secrets will NEVER enter test environments or logs.</li>
                  </ul>
                </div>
              </div>

              <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
                <Link
                  to="/prescan"
                  className="obsidian-btn px-4 py-2.5 text-xs uppercase tracking-[0.14em]"
                >
                  Back to Pre-scan
                </Link>
                <button
                  type="submit"
                  disabled={submitting || allowedRules.length === 0}
                  className="chamfer-sm gold-btn px-6 py-3 text-xs uppercase tracking-[0.16em]"
                >
                  {submitting
                    ? 'Launching…'
                    : isDryRun
                    ? 'Start dry run'
                    : 'Start night shift'}
                </button>
              </div>
            </section>
          </form>
        )}
      </StatePanel>
    </div>
  );
};
