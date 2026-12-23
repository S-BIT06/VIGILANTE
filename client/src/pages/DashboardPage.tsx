import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  GitPullRequest,
  Moon,
  PauseOctagon,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { StatePanel } from '../components/ui/StatePanel';

interface ShiftSummary {
  id: string;
  status: string;
  isDryRun: boolean;
  repoFullName: string;
  branch: string;
  budgetSpentUsd: number;
  config: { budgetLimitUsd: number; maxPullRequests: number };
  startedAt: string;
  endsAt: string;
  completedAt: string | null;
  taskCounts: {
    total: number;
    queued: number;
    fixing: number;
    verifying: number;
    done: number;
    skipped: number;
    needsYou: number;
  };
}

interface WorkerRecord {
  id: string;
  slotName: string;
  status: string;
  currentTaskId: string | null;
  lastHeartbeatAt: string;
}

interface MainEngineSummary {
  engineDir: string | null;
  engineSource: string;
  scriptsPresent: boolean;
  databaseConfigured: boolean;
  postgresConnected: boolean;
  migrationsApplied: string[];
  mode: 'main_postgres_live' | 'sqlite_omega_fallback';
  activeMainJob: {
    id: string;
    repo: string;
    status: string;
    budgetUsd: number;
  } | null;
  workers: Array<{ id: string; tirionOk: boolean; host?: string | null }>;
  recentTasks: Array<{ id: string; file: string; status: string }>;
  recentEvents?: Array<{ id: string; kind: string; worker: string | null; at: string }>;
  runLogs: string[];
  note: string;
}

export const DashboardPage: React.FC = () => {
  const { user, refreshSession } = useAuth();
  const [shifts, setShifts] = useState<ShiftSummary[]>([]);
  const [workers, setWorkers] = useState<WorkerRecord[]>([]);
  const [mainEngine, setMainEngine] = useState<MainEngineSummary | null>(null);
  const [migrating, setMigrating] = useState(false);
  const [repoCount, setRepoCount] = useState(0);
  const [prReadyCount, setPrReadyCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [shiftsRes, reposRes, prsRes, engineRes] = await Promise.all([
        apiRequest<{ shifts: ShiftSummary[]; workers: WorkerRecord[] }>('/api/shifts'),
        apiRequest<{ repositories: unknown[] }>('/api/repositories'),
        apiRequest<{ pullRequests: Array<{ status: string }> }>('/api/pull-requests'),
        apiRequest<{ engine: MainEngineSummary }>('/api/engine/status').catch(() => null),
      ]);
      setShifts(shiftsRes.shifts);
      setWorkers(shiftsRes.workers);
      setRepoCount(reposRes.repositories.length);
      setPrReadyCount(prsRes.pullRequests.filter((p) => p.status === 'ready').length);
      setMainEngine(engineRes?.engine ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const latestShift = shifts[0] ?? null;
  const runningShift = shifts.find((s) => s.status === 'running' || s.status === 'pausing');

  const handleStopSafely = async (shiftId: string) => {
    setStopping(true);
    try {
      await apiRequest(`/api/shifts/${shiftId}/stop-safely`, { method: 'POST', body: '{}' });
      await loadDashboard();
      await refreshSession();
    } finally {
      setStopping(false);
    }
  };

  const handleRunMainMigrations = async () => {
    setMigrating(true);
    setError(null);
    try {
      const res = await apiRequest<{ engine: MainEngineSummary }>('/api/engine/migrate', {
        method: 'POST',
        body: '{}',
      });
      setMainEngine(res.engine);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Migration failed.');
    } finally {
      setMigrating(false);
    }
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="font-mono-tabular text-[11px] uppercase tracking-[0.2em] text-[#8F703B]">
            Command Center
          </span>
          <h1 className="font-display mt-1 text-2xl tracking-[0.14em] text-[#F5F2EB]">
            Dashboard
          </h1>
        </div>

        <div className="flex flex-wrap gap-2">
          <Link
            to="/setup"
            className="obsidian-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
          >
            Setup Wizard
          </Link>
          <Link
            to="/night-shifts/new"
            className="chamfer-sm gold-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
          >
            Start night shift
          </Link>
        </div>
      </div>

      {/* Default GitHub Repo Callout */}
      {user?.githubUsername && repoCount > 0 && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border border-[#3F3421] bg-[#09090B] px-4 py-3 text-xs">
          <span className="text-[#9A968E]">
            Signed in via GitHub <span className="text-[#FFD07B]">@{user.githubUsername}</span>.
            Default analysis target is pre-configured and editable anytime.
          </span>
          <Link to="/repositories" className="font-mono-tabular text-[#D4A24C] hover:text-[#FFD07B]">
            Edit repository →
          </Link>
        </div>
      )}

      <StatePanel loading={loading} error={error} onRetry={loadDashboard}>
        {/* Top Hero Status Card answering: "what happened and what do I do now" */}
        {runningShift ? (
          <section className="hud-panel chamfer-box mb-8 border-[#D4A24C] p-6 sm:p-8">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2 text-[#F5A642]">
                  <Activity className="h-4 w-4" />
                  <span className="font-mono-tabular text-xs uppercase tracking-[0.18em]">
                    {runningShift.status === 'pausing' ? 'Stopping safely…' : 'Night Shift Running'}
                  </span>
                </div>
                <h2 className="font-display mt-2 text-xl tracking-[0.12em] text-[#F5F2EB]">
                  {runningShift.repoFullName} ({runningShift.branch})
                </h2>
              </div>

              <div className="flex gap-2">
                <Link
                  to={`/night-shifts/${runningShift.id}`}
                  className="chamfer-sm obsidian-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
                >
                  Open Live View
                </Link>
                <button
                  type="button"
                  disabled={stopping || runningShift.status === 'pausing'}
                  onClick={() => handleStopSafely(runningShift.id)}
                  className="chamfer-sm flex items-center gap-1.5 border border-[#E05A5A] bg-[#E05A5A]/10 px-4 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-[#E05A5A] hover:bg-[#E05A5A]/20 disabled:opacity-50"
                >
                  <PauseOctagon className="h-3.5 w-3.5" />
                  Stop safely
                </button>
              </div>
            </div>

            {/* Live Progress & Metrics */}
            <div className="mt-6 grid gap-4 sm:grid-cols-4">
              <div className="hud-card p-4">
                <div className="font-mono-tabular text-[11px] uppercase text-[#8F703B]">
                  Tasks Done
                </div>
                <div className="font-mono-tabular mt-1 text-2xl font-semibold text-[#F5F2EB]">
                  {runningShift.taskCounts.done} / {runningShift.taskCounts.total}
                </div>
              </div>
              <div className="hud-card p-4">
                <div className="font-mono-tabular text-[11px] uppercase text-[#8F703B]">
                  Active Workers
                </div>
                <div className="font-mono-tabular mt-1 text-sm text-[#FFD07B]">
                  {workers.filter((w) => w.status === 'busy').length} active / {workers.length} total
                </div>
              </div>
              <div className="hud-card p-4">
                <div className="font-mono-tabular text-[11px] uppercase text-[#8F703B]">
                  Spend vs Budget
                </div>
                <div className="font-mono-tabular mt-1 text-2xl font-semibold text-[#D4A24C]">
                  ${runningShift.budgetSpentUsd.toFixed(3)}{' '}
                  <span className="text-xs text-[#9A968E]">
                    / ${runningShift.config.budgetLimitUsd.toFixed(2)}
                  </span>
                </div>
              </div>
              <div className="hud-card p-4">
                <div className="font-mono-tabular text-[11px] uppercase text-[#8F703B]">
                  Time Remaining
                </div>
                <div className="font-mono-tabular mt-1 text-2xl font-semibold text-[#F5F2EB]">
                  {Math.max(0, Math.round((Date.parse(runningShift.endsAt) - Date.now()) / 60000))}m
                </div>
              </div>
            </div>
          </section>
        ) : latestShift ? (
          <section className="hud-panel chamfer-box mb-8 p-6 sm:p-8">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2 text-[#34D399]">
                  {latestShift.taskCounts.needsYou > 0 ? (
                    <AlertTriangle className="h-4 w-4 text-[#F5A642]" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4 text-[#34D399]" />
                  )}
                  <span className="font-mono-tabular text-xs uppercase tracking-[0.18em] text-[#D4A24C]">
                    Latest Shift · {latestShift.status}
                  </span>
                </div>
                <h2 className="font-display mt-2 text-xl tracking-[0.12em] text-[#F5F2EB]">
                  {latestShift.repoFullName} ({latestShift.branch})
                </h2>
              </div>

              <div className="flex flex-wrap gap-2">
                {prReadyCount > 0 ? (
                  <Link
                    to="/pull-requests"
                    className="chamfer-sm gold-btn flex items-center gap-2 px-5 py-2.5 text-xs uppercase tracking-[0.14em]"
                  >
                    <GitPullRequest className="h-4 w-4" />
                    Review pull requests ({prReadyCount})
                  </Link>
                ) : (
                  <Link
                    to="/night-shifts/new"
                    className="chamfer-sm gold-btn flex items-center gap-2 px-5 py-2.5 text-xs uppercase tracking-[0.14em]"
                  >
                    Start night shift
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                )}
                <Link
                  to="/reports"
                  className="chamfer-sm obsidian-btn px-4 py-2.5 text-xs uppercase tracking-[0.14em]"
                >
                  Morning Report
                </Link>
              </div>
            </div>

            <div className="mt-6 grid gap-4 sm:grid-cols-4">
              <div className="hud-card p-4">
                <div className="font-mono-tabular text-[11px] uppercase text-[#8F703B]">
                  Files Fixed &amp; Verified
                </div>
                <div className="font-mono-tabular mt-1 text-2xl font-semibold text-[#34D399]">
                  {latestShift.taskCounts.done}
                </div>
              </div>
              <div className="hud-card p-4">
                <div className="font-mono-tabular text-[11px] uppercase text-[#8F703B]">
                  Pull Requests Ready
                </div>
                <div className="font-mono-tabular mt-1 text-2xl font-semibold text-[#FFD07B]">
                  {prReadyCount}
                </div>
              </div>
              <div className="hud-card p-4">
                <div className="font-mono-tabular text-[11px] uppercase text-[#8F703B]">
                  Needs You
                </div>
                <div className="font-mono-tabular mt-1 text-2xl font-semibold text-[#E05A5A]">
                  {latestShift.taskCounts.needsYou}
                </div>
              </div>
              <div className="hud-card p-4">
                <div className="font-mono-tabular text-[11px] uppercase text-[#8F703B]">
                  Total Spend
                </div>
                <div className="font-mono-tabular mt-1 text-2xl font-semibold text-[#D4A24C]">
                  ${latestShift.budgetSpentUsd.toFixed(4)}
                </div>
              </div>
            </div>
          </section>
        ) : (
          <section className="hud-panel chamfer-box mb-8 p-8">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="flex items-center gap-2 text-[#D4A24C]">
                  <Moon className="h-4 w-4" />
                  <span className="font-mono-tabular text-xs uppercase tracking-[0.18em]">
                    Idle · No Night Shifts Run Yet
                  </span>
                </div>
                <h2 className="font-display mt-2 text-xl tracking-[0.12em] text-[#F5F2EB]">
                  Ready for your first overnight shift
                </h2>
                <p className="mt-2 max-w-xl text-sm text-[#9A968E]">
                  {repoCount === 0
                    ? 'Complete the 5-step Setup Wizard to link GitHub, SonarQube Cloud, and your model key.'
                    : 'Your repository is registered. Run Pre-scan to verify tests and safe issues, then launch your first shift.'}
                </p>
              </div>
              <Link
                to={repoCount === 0 ? '/setup' : '/prescan'}
                className="chamfer-sm gold-btn shrink-0 px-6 py-3 text-xs uppercase tracking-[0.16em]"
              >
                {repoCount === 0 ? 'Complete Setup' : 'Run Pre-scan'}
              </Link>
            </div>
          </section>
        )}

        {/* Active Workers Overview */}
        <section className="hud-panel chamfer-box p-6">
          <h3 className="font-heading text-sm font-semibold uppercase tracking-[0.14em] text-[#F5F2EB]">
            Omega &amp; Tirion Worker Fleet
          </h3>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {workers.map((w) => (
              <div key={w.id} className="hud-card flex items-center justify-between p-4">
                <div>
                  <div className="font-mono-tabular text-xs font-semibold text-[#F5F2EB]">
                    {w.slotName}
                  </div>
                  <div className="mt-1 font-mono-tabular text-[11px] text-[#9A968E]">
                    Last heartbeat: {new Date(w.lastHeartbeatAt).toLocaleTimeString()}
                  </div>
                </div>
                <span
                  className="border px-2.5 py-0.5 font-mono-tabular text-[10px] uppercase tracking-wider"
                  style={{
                    borderColor: w.status === 'busy' ? '#F5A642' : '#34D399',
                    color: w.status === 'busy' ? '#F5A642' : '#34D399',
                  }}
                >
                  {w.status}
                </span>
              </div>
            ))}
          </div>
        </section>

        {/* Main Branch Omega + PostgreSQL Backend Bridge */}
        {mainEngine && (
          <section className="hud-panel chamfer-box mt-6 p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-heading text-sm font-semibold uppercase tracking-[0.14em] text-[#F5F2EB]">
                  Main Engine Bridge (Omega / Tirion / PostgreSQL)
                </h3>
                <p className="mt-1 text-xs text-[#9A968E]">{mainEngine.note}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="border px-2.5 py-1 font-mono-tabular text-[10px] uppercase tracking-wider"
                  style={{
                    borderColor: mainEngine.postgresConnected ? '#34D399' : '#D4A24C',
                    color: mainEngine.postgresConnected ? '#34D399' : '#FFD07B',
                  }}
                >
                  {mainEngine.postgresConnected ? 'MAIN POSTGRES LIVE' : 'SQLITE OMEGA MODE'}
                </span>
                {mainEngine.postgresConnected && (
                  <>
                    <button
                      type="button"
                      disabled={migrating}
                      onClick={handleRunMainMigrations}
                      className="chamfer-sm obsidian-btn px-3 py-1.5 text-[11px] uppercase tracking-wider"
                    >
                      {migrating ? 'Migrating…' : 'Sync DB Migrations'}
                    </button>
                    {mainEngine.activeMainJob && (
                      <a
                        href={`/api/engine/proof?jobId=${encodeURIComponent(mainEngine.activeMainJob.id)}&format=markdown`}
                        className="chamfer-sm obsidian-btn px-3 py-1.5 text-[11px] uppercase tracking-wider"
                      >
                        Download 6h Proof
                      </a>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-4">
              <div className="hud-card p-3">
                <div className="font-mono-tabular text-[10px] uppercase text-[#8F703B]">
                  Engine Modules
                </div>
                <div className="font-mono-tabular mt-1 text-xs text-[#F5F2EB]">
                  {mainEngine.scriptsPresent ? 'Control + Worker Ready' : 'Not detected'}
                </div>
              </div>
              <div className="hud-card p-3">
                <div className="font-mono-tabular text-[10px] uppercase text-[#8F703B]">
                  PG Migrations
                </div>
                <div className="font-mono-tabular mt-1 text-xs text-[#FFD07B]">
                  {mainEngine.migrationsApplied.length} applied
                </div>
              </div>
              <div className="hud-card p-3">
                <div className="font-mono-tabular text-[10px] uppercase text-[#8F703B]">
                  PG Active Job
                </div>
                <div className="font-mono-tabular mt-1 truncate text-xs text-[#F5F2EB]">
                  {mainEngine.activeMainJob
                    ? `#${mainEngine.activeMainJob.id} · ${mainEngine.activeMainJob.status}`
                    : 'No job submitted'}
                </div>
              </div>
              <div className="hud-card p-3">
                <div className="font-mono-tabular text-[10px] uppercase text-[#8F703B]">
                  Engine Run Logs
                </div>
                <div className="font-mono-tabular mt-1 text-xs text-[#9A968E]">
                  {mainEngine.runLogs.length} file(s)
                </div>
              </div>
            </div>

            {mainEngine.postgresConnected && (mainEngine.recentEvents?.length ?? 0) > 0 && (
              <div className="mt-4 border-t border-[#22201C] pt-4">
                <div className="font-mono-tabular text-[10px] uppercase tracking-wider text-[#8F703B]">
                  Live Main Engine Events
                </div>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {mainEngine.recentEvents!.slice(0, 4).map((ev) => (
                    <div
                      key={ev.id}
                      className="flex items-center justify-between border border-[#22201C] bg-[#09090B] px-3 py-2 font-mono-tabular text-[11px]"
                    >
                      <span className="text-[#FFD07B]">
                        {ev.kind}
                        {ev.worker ? ` · ${ev.worker}` : ''}
                      </span>
                      <span className="text-[#9A968E]">
                        {new Date(ev.at).toLocaleTimeString()}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}
      </StatePanel>
    </div>
  );
};
