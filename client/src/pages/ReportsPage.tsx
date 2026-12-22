import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Download } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { StatePanel } from '../components/ui/StatePanel';

interface MorningReportRecord {
  id: string;
  shiftId: string;
  createdAt: string;
  summary: {
    repoFullName: string;
    branch: string;
    isDryRun: boolean;
    shiftStatus: string;
    beforeIssueCount: number;
    verifiedFixedOnBranchCount: number;
    mergedCount: number;
    afterBranchIssueCount: number;
    totalCostUsd: number;
    totalTokensUsed: number;
    attentionFirst: Array<{
      taskId: string;
      status: string;
      filePath: string;
      sonarRule: string;
      reason: string;
      userActionHint: string;
    }>;
    successes: Array<{
      taskId: string;
      filePath: string;
      sonarRule: string;
      attempts: number;
      prUrl: string | null;
      branchName: string | null;
    }>;
  };
}

export const ReportsPage: React.FC = () => {
  const [reports, setReports] = useState<MorningReportRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ reports: MorningReportRecord[] }>('/api/reports');
      setReports(res.reports);
      if (res.reports[0] && !selectedId) {
        setSelectedId(res.reports[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load morning reports.');
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const active = reports.find((r) => r.id === selectedId) ?? reports[0] ?? null;

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="font-mono-tabular text-[11px] uppercase tracking-[0.2em] text-[#8F703B]">
            Night History &amp; Exports
          </span>
          <h1 className="font-display mt-1 text-2xl tracking-[0.14em] text-[#F5F2EB]">
            Morning Reports
          </h1>
        </div>

        {active && (
          <a
            href={`/api/reports/${active.id}/markdown`}
            className="chamfer-sm gold-btn flex items-center gap-2 px-4 py-2 text-xs uppercase tracking-[0.14em]"
          >
            <Download className="h-3.5 w-3.5" /> Download Markdown
          </a>
        )}
      </div>

      <StatePanel
        loading={loading}
        error={error}
        onRetry={loadReports}
        empty={reports.length === 0}
        emptyTitle="No morning reports generated yet"
        emptyDescription="When a night shift finishes or pauses safely, Vigilante generates a failures-first report with Markdown export."
        emptyAction={
          <Link
            to="/night-shifts/new"
            className="chamfer-sm gold-btn inline-block px-5 py-2.5 text-xs uppercase tracking-[0.14em]"
          >
            Start night shift
          </Link>
        }
      >
        {active && (
          <div className="grid gap-6 lg:grid-cols-12">
            {/* Past Nights Sidebar */}
            <aside className="lg:col-span-4 space-y-2">
              <div className="font-mono-tabular text-[11px] uppercase tracking-[0.16em] text-[#8F703B]">
                History ({reports.length})
              </div>
              {reports.map((rep) => (
                <button
                  key={rep.id}
                  type="button"
                  onClick={() => setSelectedId(rep.id)}
                  className={`hud-card w-full p-4 text-left ${
                    rep.id === active.id ? 'border-[#D4A24C] bg-[#111113]' : ''
                  }`}
                >
                  <div className="flex items-center justify-between font-mono-tabular text-xs">
                    <span className="text-[#FFD07B]">{rep.summary.repoFullName}</span>
                    <span className="text-[#8F703B]">
                      {new Date(rep.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                  <div className="mt-1 font-mono-tabular text-[11px] text-[#9A968E]">
                    Fixed on branch: {rep.summary.verifiedFixedOnBranchCount} · Attention:{' '}
                    {rep.summary.attentionFirst.length} · ${rep.summary.totalCostUsd.toFixed(4)}
                  </div>
                </button>
              ))}
            </aside>

            {/* Report Content (Failures/Skips/Pauses/Takeovers FIRST) */}
            <div className="lg:col-span-8 space-y-6">
              <section className="grid gap-3 sm:grid-cols-4">
                <div className="hud-card p-4">
                  <span className="font-mono-tabular text-[10px] uppercase text-[#8F703B]">
                    Before (Targeted)
                  </span>
                  <div className="font-mono-tabular mt-1 text-2xl font-semibold text-[#F5F2EB]">
                    {active.summary.beforeIssueCount}
                  </div>
                </div>
                <div className="hud-card p-4">
                  <span className="font-mono-tabular text-[10px] uppercase text-[#8F703B]">
                    Verified on Branches
                  </span>
                  <div className="font-mono-tabular mt-1 text-2xl font-semibold text-[#34D399]">
                    {active.summary.verifiedFixedOnBranchCount}
                  </div>
                </div>
                <div className="hud-card p-4">
                  <span className="font-mono-tabular text-[10px] uppercase text-[#8F703B]">
                    Merged to Base
                  </span>
                  <div className="font-mono-tabular mt-1 text-2xl font-semibold text-[#FFD07B]">
                    {active.summary.mergedCount}
                  </div>
                </div>
                <div className="hud-card p-4">
                  <span className="font-mono-tabular text-[10px] uppercase text-[#8F703B]">
                    Cost
                  </span>
                  <div className="font-mono-tabular mt-1 text-2xl font-semibold text-[#D4A24C]">
                    ${active.summary.totalCostUsd.toFixed(4)}
                  </div>
                </div>
              </section>

              {/* 1. Failures, skips, pauses, takeovers FIRST */}
              <section className="hud-panel chamfer-box p-6">
                <div className="flex items-center gap-2 text-[#F5A642]">
                  <AlertTriangle className="h-4 w-4" />
                  <h2 className="font-heading text-base font-semibold text-[#F5F2EB]">
                    1. Failures, Skips, Pauses &amp; Takeovers
                  </h2>
                </div>
                {active.summary.attentionFirst.length === 0 ? (
                  <p className="mt-3 text-sm text-[#9A968E]">
                    None — all tasks completed without skipping or stalling.
                  </p>
                ) : (
                  <div className="mt-4 space-y-3">
                    {active.summary.attentionFirst.map((item) => (
                      <div
                        key={item.taskId}
                        className="border border-[#E05A5A]/40 bg-[#09090B] p-4 text-xs"
                      >
                        <div className="flex flex-wrap justify-between gap-2 font-mono-tabular">
                          <span className="text-[#F5F2EB]">{item.filePath}</span>
                          <span className="uppercase text-[#E05A5A]">{item.status}</span>
                        </div>
                        <p className="mt-1 text-[#9A968E]">{item.reason}</p>
                        <p className="mt-1 text-[#FFD07B]">Next: {item.userActionHint}</p>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* 2. Successes */}
              <section className="hud-panel chamfer-box p-6">
                <div className="flex items-center gap-2 text-[#34D399]">
                  <CheckCircle2 className="h-4 w-4" />
                  <h2 className="font-heading text-base font-semibold text-[#F5F2EB]">
                    2. Verified Fixes
                  </h2>
                </div>
                {active.summary.successes.length === 0 ? (
                  <p className="mt-3 text-sm text-[#9A968E]">
                    No verified fixes produced in this run.
                  </p>
                ) : (
                  <div className="mt-4 space-y-2.5">
                    {active.summary.successes.map((s) => (
                      <div
                        key={s.taskId}
                        className="flex flex-wrap items-center justify-between gap-2 border border-[#22201C] bg-[#09090B] px-4 py-3 text-xs"
                      >
                        <div>
                          <div className="font-mono-tabular text-[#F5F2EB]">{s.filePath}</div>
                          <div className="font-mono-tabular text-[11px] text-[#8F703B]">
                            {s.sonarRule} · {s.attempts} attempt{s.attempts === 1 ? '' : 's'}
                          </div>
                        </div>
                        {s.prUrl ? (
                          <a
                            href={s.prUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono-tabular text-[#D4A24C] hover:text-[#FFD07B]"
                          >
                            Open PR →
                          </a>
                        ) : (
                          <span className="font-mono-tabular text-[#9A968E]">
                            {s.branchName || 'Dry-run validated'}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}
      </StatePanel>
    </div>
  );
};
