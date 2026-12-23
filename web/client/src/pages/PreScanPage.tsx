import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import type { PreScanCheckItem, PreScanIssueBucket } from '@vigilante/shared';
import { apiRequest } from '../lib/api';
import { Wave } from '../components/ui/Motion';
import { PageHead } from '../components/layout/PageHead';
import { ruleCode, ruleMeaning } from '../lib/rules';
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
    <div className="page">
      <PageHead>
        <div>
          <h1 className="page-title"><Wave>Pre-scan{repoFullName ? ` for ${repoFullName}` : ''}</Wave></h1>
        </div>
        {/* Before the first scan there is one thing to do, and it's in the page. */}
        {repoId && scan && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={runCheckAgain}
              disabled={running}
              className="btn btn-quiet"
            >
              <RefreshCw className={`h-3.5 w-3.5 text-brand-hi ${running ? 'animate-spin' : ''}`} />
              {running ? 'Checking…' : 'Check again'}
            </button>
            <button
              type="button"
              onClick={() => navigate(`/night-shifts/new?repoId=${repoId}`)}
              className="btn btn-primary"
            >
              Set up night shift
            </button>
          </div>
        )}
      </PageHead>

      <StatePanel
        loading={loading}
        error={error}
        onRetry={loadLatest}
        empty={!repoId}
        emptyTitle="No repository selected"
        emptyDescription="Connect a GitHub repository first, then check it’s ready for a night shift."
        emptyAction={
          <Link
            to="/setup"
            className="btn btn-primary"
          >
            Open setup
          </Link>
        }
      >
        {!scan ? (
          <div className="card p-8 text-center">
            <h2 className="text-lg font-semibold text-ink">
              Ready to scan {repoFullName}
            </h2>
            <p className="mt-2 text-sm text-mute">
              Checks your access, tests and branch protection, and counts the issues that are safe to fix. Nothing is changed.
            </p>
            <button
              type="button"
              onClick={runCheckAgain}
              disabled={running}
              className="btn btn-primary mt-5"
            >
              {running ? 'Scanning…' : 'Run pre-scan'}
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            {/* 7-Item Checklist */}
            <section className="card p-6">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-base font-semibold text-ink">
                  Checklist
                </h2>
                <span className="text-xs text-mute">
                  {new Date(scan.createdAt).toLocaleString()}
                </span>
              </div>

              <div className="divide-y divide-line">
                {scan.checks.map((item) => (
                  <div
                    key={item.key}
                    className="flex flex-col gap-2 py-3.5 sm:flex-row sm:items-start sm:justify-between"
                  >
                    <div className="flex items-start gap-3">
                      {item.status === 'pass' ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-good" />
                      ) : item.status === 'warning' ? (
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
                      ) : (
                        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-bad" />
                      )}
                      <div>
                        <div className="text-sm font-medium text-ink">{item.label}</div>
                        <p className="mt-0.5 text-xs text-mute">{item.detail}</p>
                        {item.status !== 'pass' && (
                          <p className="mt-1 text-xs text-brand-hi">
                            Fix: {item.fixGuidance}
                          </p>
                        )}
                      </div>
                    </div>
                    <span
                      className="shrink-0 self-start border px-2 py-0.5 text-xs rounded-full"
                      style={{
                        borderColor:
                          item.status === 'pass'
                            ? 'var(--color-good)'
                            : item.status === 'warning'
                            ? 'var(--color-warn)'
                            : 'var(--color-bad)',
                        color:
                          item.status === 'pass'
                            ? 'var(--color-good)'
                            : item.status === 'warning'
                            ? 'var(--color-warn)'
                            : 'var(--color-bad)',
                      }}
                    >
                      {{ pass: 'Passed', warning: 'Check this' }[item.status as string] ?? 'Needs fixing'}
                    </span>
                  </div>
                ))}
              </div>
            </section>

            {/* Safe issues found & Cost Estimate */}
            <section className="grid gap-4 sm:grid-cols-3">
              <div className="card-in p-5">
                <div className="text-xs text-mute">
                  Safe issues found
                </div>
                <div className="mt-2 text-3xl font-semibold text-brand-hi">
                  {scan.issuesSummary.totalIssues}
                </div>
              </div>
              <div className="card-in p-5">
                <div className="text-xs text-mute">
                  Estimated time
                </div>
                <div className="mt-2 text-3xl font-semibold text-ink">
                  {scan.estimatedMinutes} min
                </div>
              </div>
              <div className="card-in p-5">
                <div className="text-xs text-mute">
                  Estimated cost
                </div>
                <div className="mt-2 text-3xl font-semibold text-brand-hi">
                  ${scan.estimatedCostUsd.toFixed(3)}
                </div>
              </div>
            </section>

            {/* Breakdown by Rule & File */}
            <section className="card p-6">
              <h2 className="text-base font-semibold text-ink">
                Safe issues by rule
              </h2>
              {scan.issuesSummary.buckets.length === 0 ? (
                <p className="mt-3 text-sm text-mute">
                  No open issues match your rules, or SonarQube hasn’t analysed this branch yet.
                </p>
              ) : (
                <div className="mt-4 space-y-3">
                  {scan.issuesSummary.buckets.map((b) => (
                    <div key={b.rule} className="border border-line bg-well p-4 rounded-xl">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-brand-hi">
                          {ruleMeaning(b.rule)} <span className="font-normal text-mute">{ruleCode(b.rule)}</span>
                        </span>
                        <span className="text-xs text-ink">
                          {b.count} issue{b.count === 1 ? '' : 's'}
                        </span>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {b.files.map((f) => (
                          <span
                            key={f}
                            className="border border-line bg-raise px-2 py-0.5 text-xs text-mute rounded-full"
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
                <div className="mt-5 border border-warn/40 bg-warn/10 p-4 rounded-xl">
                  <div className="text-xs text-warn">
                    Settle these before you start
                  </div>
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-ink">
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
