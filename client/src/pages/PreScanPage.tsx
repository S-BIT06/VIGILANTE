import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import type { PreScanCheckItem, PreScanIssueBucket } from '@vigilante/shared';
import { apiRequest } from '../lib/api';
import { StatePanel } from '../components/ui/StatePanel';

interface PreScanRecord {
  id: string;
  repositoryId: string;
  status: string;
  checks: PreScanCheckItem[];
  issuesSummary: {
    totalIssues: number;
    buckets: PreScanIssueBucket[];
  };
  estimatedMinutes: number;
  estimatedCostUsd: number;
  clarifications: string[];
  createdAt: string;
}

export const PreScanPage: React.FC = () => {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const repoIdParam = params.get('repoId');

  const [repoId, setRepoId] = useState<string | null>(repoIdParam);
  const [repoFullName, setRepoFullName] = useState<string>('');
  const [scan, setScan] = useState<PreScanRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadLatest = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const reposRes = await apiRequest<{
        repositories: Array<{ id: string; fullName: string }>;
      }>('/api/repositories');
      const target =
        reposRes.repositories.find((r) => r.id === repoIdParam) ?? reposRes.repositories[0];
      if (!target) {
        setRepoId(null);
        setScan(null);
        setLoading(false);
        return;
      }
      setRepoId(target.id);
      setRepoFullName(target.fullName);

      const latest = await apiRequest<{ prescan: PreScanRecord | null }>(
        `/api/prescans/latest?repositoryId=${encodeURIComponent(target.id)}`,
      );
      setScan(latest.prescan);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load pre-scan status.');
    } finally {
      setLoading(false);
    }
  }, [repoIdParam]);

  useEffect(() => {
    void loadLatest();
  }, [loadLatest]);

  const runCheckAgain = async () => {
    if (!repoId) return;
    setRunning(true);
    setError(null);
    try {
      const res = await apiRequest<{ prescan: PreScanRecord }>(
        `/api/repositories/${repoId}/prescan`,
        { method: 'POST', body: '{}' },
      );
      setScan(res.prescan);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pre-scan execution failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="font-mono-tabular text-[11px] uppercase tracking-[0.2em] text-[#8F703B]">
            Pre-Flight Diagnostics
          </span>
          <h1 className="font-display mt-1 text-2xl tracking-[0.14em] text-[#F5F2EB]">
            Pre-Scan {repoFullName ? `· ${repoFullName}` : ''}
          </h1>
        </div>
        {repoId && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={runCheckAgain}
              disabled={running}
              className="chamfer-sm obsidian-btn flex items-center gap-2 px-4 py-2 text-xs uppercase tracking-[0.14em]"
            >
              <RefreshCw className={`h-3.5 w-3.5 text-[#D4A24C] ${running ? 'animate-spin' : ''}`} />
              {running ? 'Checking…' : 'Check again'}
            </button>
            <button
              type="button"
              onClick={() => navigate(`/night-shifts/new?repoId=${repoId}`)}
              className="chamfer-sm gold-btn px-5 py-2 text-xs uppercase tracking-[0.14em]"
            >
              Configure Night Shift
            </button>
          </div>
        )}
      </div>

      <StatePanel
        loading={loading}
        error={error}
        onRetry={loadLatest}
        empty={!repoId}
        emptyTitle="No repository selected"
        emptyDescription="Connect a GitHub repository first so Vigilante can run the 7-point pre-scan checklist."
        emptyAction={
          <Link
            to="/setup"
            className="chamfer-sm gold-btn inline-block px-5 py-2.5 text-xs uppercase tracking-[0.14em]"
          >
            Go to Setup Wizard
          </Link>
        }
      >
        {!scan ? (
          <div className="hud-panel chamfer-box p-8 text-center">
            <h2 className="font-heading text-lg font-semibold text-[#F5F2EB]">
              Ready to scan {repoFullName}
            </h2>
            <p className="mt-2 text-sm text-[#9A968E]">
              Run the live checklist to verify access, tokens, tests, CI, branch protection,
              workers, and exact safe SonarQube issues.
            </p>
            <button
              type="button"
              onClick={runCheckAgain}
              disabled={running}
              className="chamfer-sm gold-btn mt-5 px-6 py-3 text-xs uppercase tracking-[0.16em]"
            >
              {running ? 'Scanning…' : 'Run live pre-scan'}
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            {/* 7-Item Checklist */}
            <section className="hud-panel chamfer-box p-6">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="font-heading text-base font-semibold uppercase tracking-[0.12em] text-[#F5F2EB]">
                  Readiness Checklist
                </h2>
                <span className="font-mono-tabular text-xs text-[#8F703B]">
                  {new Date(scan.createdAt).toLocaleString()}
                </span>
              </div>

              <div className="divide-y divide-[#22201C]">
                {scan.checks.map((item) => (
                  <div
                    key={item.key}
                    className="flex flex-col gap-2 py-3.5 sm:flex-row sm:items-start sm:justify-between"
                  >
                    <div className="flex items-start gap-3">
                      {item.status === 'pass' ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#34D399]" />
                      ) : item.status === 'warning' ? (
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#F5A642]" />
                      ) : (
                        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#E05A5A]" />
                      )}
                      <div>
                        <div className="text-sm font-medium text-[#F5F2EB]">{item.label}</div>
                        <p className="mt-0.5 text-xs text-[#9A968E]">{item.detail}</p>
                        {item.status !== 'pass' && (
                          <p className="mt-1 font-mono-tabular text-[11px] text-[#FFD07B]">
                            Fix: {item.fixGuidance}
                          </p>
                        )}
                      </div>
                    </div>
                    <span
                      className="shrink-0 self-start border px-2 py-0.5 font-mono-tabular text-[10px] uppercase tracking-wider"
                      style={{
                        borderColor:
                          item.status === 'pass'
                            ? '#34D399'
                            : item.status === 'warning'
                            ? '#F5A642'
                            : '#E05A5A',
                        color:
                          item.status === 'pass'
                            ? '#34D399'
                            : item.status === 'warning'
                            ? '#F5A642'
                            : '#E05A5A',
                      }}
                    >
                      {item.status}
                    </span>
                  </div>
                ))}
              </div>
            </section>

            {/* Safe Issues Found & Cost Estimate */}
            <section className="grid gap-4 sm:grid-cols-3">
              <div className="hud-card chamfer-sm p-5">
                <div className="font-mono-tabular text-[11px] uppercase tracking-[0.16em] text-[#8F703B]">
                  Safe Issues Found
                </div>
                <div className="font-mono-tabular mt-2 text-3xl font-semibold text-[#FFD07B]">
                  {scan.issuesSummary.totalIssues}
                </div>
              </div>
              <div className="hud-card chamfer-sm p-5">
                <div className="font-mono-tabular text-[11px] uppercase tracking-[0.16em] text-[#8F703B]">
                  Estimated Time
                </div>
                <div className="font-mono-tabular mt-2 text-3xl font-semibold text-[#F5F2EB]">
                  {scan.estimatedMinutes} min
                </div>
              </div>
              <div className="hud-card chamfer-sm p-5">
                <div className="font-mono-tabular text-[11px] uppercase tracking-[0.16em] text-[#8F703B]">
                  Estimated Cost
                </div>
                <div className="font-mono-tabular mt-2 text-3xl font-semibold text-[#D4A24C]">
                  ${scan.estimatedCostUsd.toFixed(3)}
                </div>
              </div>
            </section>

            {/* Breakdown by Rule & File */}
            <section className="hud-panel chamfer-box p-6">
              <h2 className="font-heading text-base font-semibold text-[#F5F2EB]">
                Safe Issues by Rule &amp; File
              </h2>
              {scan.issuesSummary.buckets.length === 0 ? (
                <p className="mt-3 text-sm text-[#9A968E]">
                  Zero open issues matched your allowed rules (or SonarQube has not analyzed this
                  branch yet).
                </p>
              ) : (
                <div className="mt-4 space-y-3">
                  {scan.issuesSummary.buckets.map((b) => (
                    <div key={b.rule} className="border border-[#22201C] bg-[#09090B] p-4">
                      <div className="flex items-center justify-between">
                        <span className="font-mono-tabular text-xs font-semibold text-[#D4A24C]">
                          {b.rule}
                        </span>
                        <span className="font-mono-tabular text-xs text-[#F5F2EB]">
                          {b.count} issue{b.count === 1 ? '' : 's'}
                        </span>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {b.files.map((f) => (
                          <span
                            key={f}
                            className="border border-[#22201C] bg-[#111113] px-2 py-0.5 font-mono-tabular text-[11px] text-[#9A968E]"
                          >
                            {f}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {scan.clarifications.length > 0 && (
                <div className="mt-5 border border-[#F5A642]/40 bg-[#F5A642]/10 p-4">
                  <div className="font-mono-tabular text-[11px] uppercase tracking-[0.16em] text-[#F5A642]">
                    Pre-Shift Clarifications (Resolved before sleep)
                  </div>
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-[#F5F2EB]">
                    {scan.clarifications.map((c, idx) => (
                      <li key={idx}>{c}</li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          </div>
        )}
      </StatePanel>
    </div>
  );
};
