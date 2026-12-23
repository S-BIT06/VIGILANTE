import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Moon, ShieldCheck } from 'lucide-react';
import { DEFAULT_SAFE_SONAR_RULES } from '@vigilante/shared';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { Wave } from '../components/ui/Motion';
import { PageHead } from '../components/layout/PageHead';
import { clock, plural } from '../lib/nightShift';
import { useNightFeed } from '../lib/NightFeed';
import { ruleCode, ruleMeaning, rulesByLanguage } from '../lib/rules';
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
  const { now } = useNightFeed();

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
    <div className="page">
      <PageHead>
        <h1 className="page-title"><Wave>Start a night shift</Wave></h1>
      </PageHead>

      <StatePanel
        loading={loading}
        error={error}
        onRetry={loadRepos}
        empty={repos.length === 0}
        emptyTitle="No repository connected"
        emptyDescription="Connect a GitHub repository first, then come back here."
        emptyAction={
          <Link
            to="/setup"
            className="btn btn-primary"
          >
            Open setup
          </Link>
        }
      >
        {startedShift ? (
          <div className="card p-8">
            <div className="flex items-center gap-2 text-brand-hi">
              <Moon className="h-5 w-5" />
              <span className="text-xs">
                {isDryRun ? 'Dry run started' : 'Night shift started'}
              </span>
            </div>
            <h2 className="mt-3 text-xl text-ink">
              You can close this tab
            </h2>
            <p className="mt-2 text-sm text-mute">
              {plural(startedShift.queuedTasks, 'file')} queued on {activeRepo?.fullName}. The work runs on the server and picks up where it left off after a restart.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => navigate(`/night-shifts/${startedShift.shiftId}`)}
                className="btn btn-primary"
              >
                Watch it live
              </button>
              <Link
                to="/dashboard"
                className="btn btn-quiet"
              >
                Back to dashboard
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={handleStart} className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_24rem]">
            <section className="card space-y-5 p-6">
              <div>
                <label htmlFor="shift-repo" className="block text-xs text-mute">
                  Repository
                </label>
                <select
                  id="shift-repo"
                  value={selectedRepoId}
                  onChange={(e) => setSelectedRepoId(e.target.value)}
                  className="mt-1.5 w-full border border-line bg-well px-3.5 py-2.5 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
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
                  <label htmlFor="shift-window" className="block text-xs text-mute">
                    Run for
                  </label>
                  <select
                    id="shift-window"
                    value={windowMinutes}
                    onChange={(e) => setWindowMinutes(Number(e.target.value))}
                    className="mt-1.5 w-full border border-line bg-well px-3.5 py-2 text-sm text-ink rounded-xl"
                  >
                    {[30, 60, 120, 180, 240, 300, 360, 420, 480, 540, 600, 660, 720].map((m) => (
                      <option key={m} value={m}>{m < 60 ? `${m} minutes` : plural(m / 60, 'hour')}</option>
                    ))}
                  </select>
                  <p className="mt-1.5 text-xs text-mute">Stops by {clock(now + windowMinutes * 60_000)}</p>
                </div>
                <div>
                  <label htmlFor="shift-budget" className="block text-xs text-mute">
                    Budget (USD)
                  </label>
                  <input
                    id="shift-budget"
                    type="number"
                    min={0.5}
                    max={500}
                    step="0.5"
                    value={budgetLimitUsd}
                    onChange={(e) => setBudgetLimitUsd(Number(e.target.value))}
                    className="mt-1.5 w-full border border-line bg-well px-3.5 py-2 text-sm text-ink rounded-xl"
                  />
                </div>
                <div>
                  <label htmlFor="shift-max-prs" className="block text-xs text-mute">
                    Pull request limit
                  </label>
                  <input
                    id="shift-max-prs"
                    type="number"
                    min={1}
                    max={50}
                    value={maxPullRequests}
                    onChange={(e) => setMaxPullRequests(Number(e.target.value))}
                    className="mt-1.5 w-full border border-line bg-well px-3.5 py-2 text-sm text-ink rounded-xl"
                  />
                </div>
              </div>

              <div>
                <span className="block text-xs text-mute">
                  Rules to fix
                </span>
                <div className="mt-2 grid gap-5 md:grid-cols-3">
                  {rulesByLanguage(DEFAULT_SAFE_SONAR_RULES).map(([language, rules]) => (
                    <fieldset key={language} className="min-w-0 rounded-2xl bg-raise p-4">
                      <legend className="sr-only">{language}</legend>
                      <p className="font-medium" aria-hidden="true">{language}</p>
                      {rules.map((rule) => (
                        <label key={rule} className="mt-3 flex items-start gap-2.5 text-sm">
                          <input type="checkbox" className="mt-0.5" checked={allowedRules.includes(rule)} onChange={() => toggleRule(rule)} />
                          <span>{ruleMeaning(rule)} <small className="text-xs text-mute">{ruleCode(rule)}</small></span>
                        </label>
                      ))}
                    </fieldset>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="shift-excluded" className="block text-xs text-mute">
                  Files to leave alone (comma-separated)
                </label>
                <input
                  id="shift-excluded"
                  type="text"
                  value={excludedText}
                  onChange={(e) => setExcludedText(e.target.value)}
                  className="mt-1.5 w-full border border-line bg-well px-3.5 py-2 text-xs text-ink rounded-xl"
                />
              </div>

              {/* P2 Dry run switch */}
              <label className="flex items-start gap-3 border border-line-hi bg-raise p-4 rounded-xl">
                <input
                  type="checkbox"
                  checked={isDryRun}
                  onChange={(e) => setIsDryRun(e.target.checked)}
                  className="mt-1 accent-brand"
                />
                <div>
                  <span className="text-sm font-semibold text-brand-hi">
                    Dry run
                  </span>
                  <p className="mt-0.5 text-xs text-mute">
                    See what would be fixed. Nothing in your repository changes and no pull requests open.
                  </p>
                </div>
              </label>
            </section>

            {/* Guardrails Summary: Exactly what WILL and WILL NOT happen */}
            <section className="card p-6 xl:sticky xl:top-5">
              <div className="flex items-center gap-2 text-brand-hi">
                <ShieldCheck className="h-5 w-5" />
                <h2 className="text-base font-semibold text-ink">
                  What to expect
                </h2>
              </div>
              <div className="mt-4 grid gap-5 text-sm">
                <div>
                  <div className="text-brand-hi">
                    Vigilante will
                  </div>
                  <ul className="mt-2 list-disc space-y-1.5 pl-4 text-ink">
                    <li>
                      {isDryRun
                        ? 'List the fixes it would make, for the rules you chose.'
                        : `Work on separate branches from ${activeRepo?.selectedBranch || 'main'}, changing one file at a time.`}
                    </li>
                    <li>Try each issue twice at most, and stop at ${budgetLimitUsd.toFixed(2)} or {clock(now + windowMinutes * 60_000)}.</li>
                    <li>Open a pull request only when tests pass, the quality gate passes and the issue is gone. {plural(maxPullRequests, 'pull request')} at most.</li>
                  </ul>
                </div>
                <div>
                  <div className="text-bad">
                    Vigilante won’t
                  </div>
                  <ul className="mt-2 list-disc space-y-1.5 pl-4 text-ink">
                    <li>Merge a pull request for you.</li>
                    <li>Touch excluded files or rules you haven’t allowed.</li>
                    <li>Put tokens or secrets into tests or logs.</li>
                  </ul>
                </div>
              </div>

              <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
                <Link
                  to="/prescan"
                  className="btn btn-quiet"
                >
                  Pre-scan
                </Link>
                <button
                  type="submit"
                  disabled={submitting || allowedRules.length === 0}
                  className="btn btn-primary"
                >
                  {submitting
                    ? 'Starting'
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
