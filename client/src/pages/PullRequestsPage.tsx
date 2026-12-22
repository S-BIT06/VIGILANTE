import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, ExternalLink, RefreshCw, ShieldAlert } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { StatePanel } from '../components/ui/StatePanel';

interface PullRequestItem {
  id: string;
  repoFullName: string;
  branchName: string;
  title: string;
  status: string;
  githubUrl: string | null;
  rejectionReason: string | null;
  evidence: {
    whatChanged: string;
    whySafe: string;
    testsPassed: boolean;
    qualityGate: string;
    issueGone: boolean;
  };
}

export const PullRequestsPage: React.FC = () => {
  const [filter, setFilter] = useState<'all' | 'ready' | 'needs_you' | 'merged' | 'closed'>('all');
  const [prs, setPrs] = useState<PullRequestItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [reasonInput, setReasonInput] = useState('');

  const loadPrs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ pullRequests: PullRequestItem[] }>(
        `/api/pull-requests?status=${filter}`,
      );
      setPrs(res.pullRequests);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load pull requests.');
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void loadPrs();
  }, [loadPrs]);

  const handleSync = async (id: string) => {
    await apiRequest(`/api/pull-requests/${id}/sync`, { method: 'POST', body: '{}' });
    await loadPrs();
  };

  const handleRejectSubmit = async (id: string) => {
    if (!reasonInput.trim()) return;
    await apiRequest(`/api/pull-requests/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason: reasonInput }),
    });
    setRejectingId(null);
    setReasonInput('');
    await loadPrs();
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="font-mono-tabular text-[11px] uppercase tracking-[0.2em] text-[#8F703B]">
            Morning Handoff &amp; Evidence
          </span>
          <h1 className="font-display mt-1 text-2xl tracking-[0.14em] text-[#F5F2EB]">
            Pull Requests
          </h1>
          <p className="mt-1 text-xs text-[#9A968E]">
            Vigilante never merges automatically. Review evidence below and approve directly on GitHub.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Pull request status filter">
          {[
            { key: 'all', label: 'All' },
            { key: 'ready', label: 'Ready' },
            { key: 'needs_you', label: 'Needs you' },
            { key: 'merged', label: 'Merged' },
            { key: 'closed', label: 'Closed' },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={filter === tab.key}
              onClick={() => setFilter(tab.key as typeof filter)}
              className={`px-3 py-1.5 font-mono-tabular text-xs uppercase ${
                filter === tab.key
                  ? 'border border-[#D4A24C] bg-[#D4A24C]/15 text-[#FFD07B]'
                  : 'border border-[#22201C] bg-[#09090B] text-[#9A968E] hover:text-[#F5F2EB]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <StatePanel
        loading={loading}
        error={error}
        onRetry={loadPrs}
        empty={prs.length === 0}
        emptyTitle="No pull requests in this view"
        emptyDescription="Verified pull requests opened by Omega & Tirion will appear here with full test & quality-gate evidence."
        emptyAction={
          <Link
            to="/night-shifts/new"
            className="chamfer-sm gold-btn inline-block px-5 py-2.5 text-xs uppercase tracking-[0.14em]"
          >
            Start night shift
          </Link>
        }
      >
        <div className="space-y-4">
          {prs.map((pr) => (
            <article key={pr.id} className="hud-panel chamfer-box p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-xs">
                    <span className="text-[#D4A24C]">{pr.repoFullName}</span>
                    <span className="text-[#8F703B]">·</span>
                    <span className="text-[#9A968E]">{pr.branchName}</span>
                    <span className="border border-[#3F3421] px-2 py-0.5 text-[10px] uppercase text-[#FFD07B]">
                      {pr.status}
                    </span>
                  </div>
                  <h2 className="font-heading mt-2 text-lg font-semibold text-[#F5F2EB]">
                    {pr.title}
                  </h2>
                </div>

                <div className="flex flex-wrap gap-2">
                  {pr.githubUrl && (
                    <a
                      href={pr.githubUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="chamfer-sm gold-btn flex items-center gap-1.5 px-4 py-2 text-xs uppercase tracking-[0.14em]"
                    >
                      Approve on GitHub <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => handleSync(pr.id)}
                    className="obsidian-btn flex items-center gap-1.5 px-3 py-2 font-mono-tabular text-xs"
                  >
                    <RefreshCw className="h-3.5 w-3.5 text-[#D4A24C]" /> Sync
                  </button>
                  {pr.status !== 'rejected' && (
                    <button
                      type="button"
                      onClick={() => setRejectingId(rejectingId === pr.id ? null : pr.id)}
                      className="border border-[#E05A5A]/50 bg-[#E05A5A]/10 px-3 py-2 font-mono-tabular text-xs text-[#E05A5A] hover:bg-[#E05A5A]/20"
                    >
                      Reject with reason
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-4 grid gap-4 border-t border-[#22201C] pt-4 md:grid-cols-2 text-xs">
                <div>
                  <span className="font-mono-tabular uppercase tracking-wider text-[#8F703B]">
                    What Changed
                  </span>
                  <p className="mt-1 text-[#F5F2EB]">{pr.evidence.whatChanged}</p>
                </div>
                <div>
                  <span className="font-mono-tabular uppercase tracking-wider text-[#8F703B]">
                    Why It Is Safe
                  </span>
                  <p className="mt-1 text-[#9A968E]">{pr.evidence.whySafe}</p>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap gap-3 font-mono-tabular text-xs">
                <span className="flex items-center gap-1 text-[#34D399]">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Tests:{' '}
                  {pr.evidence.testsPassed ? 'Pass' : 'Fail'}
                </span>
                <span className="flex items-center gap-1 text-[#34D399]">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Quality Gate: {pr.evidence.qualityGate}
                </span>
                <span className="flex items-center gap-1 text-[#34D399]">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Issue Gone:{' '}
                  {pr.evidence.issueGone ? 'Verified' : 'No'}
                </span>
              </div>

              {pr.rejectionReason && (
                <div className="mt-4 flex items-center gap-2 border border-[#E05A5A]/40 bg-[#E05A5A]/10 p-3 text-xs text-[#E05A5A]">
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                  <span>Suppressed for this repository: {pr.rejectionReason}</span>
                </div>
              )}

              {rejectingId === pr.id && (
                <div className="mt-4 border border-[#3F3421] bg-[#09090B] p-4">
                  <label className="block font-mono-tabular text-[11px] uppercase tracking-wider text-[#F5A642]">
                    Why should Vigilante stop proposing this kind of fix on {pr.repoFullName}?
                  </label>
                  <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      value={reasonInput}
                      onChange={(e) => setReasonInput(e.target.value)}
                      placeholder="e.g., Intentional side-effect or rule noisy in legacy files"
                      className="flex-1 border border-[#22201C] bg-[#000000] px-3 py-2 text-xs text-[#F5F2EB]"
                    />
                    <button
                      type="button"
                      onClick={() => handleRejectSubmit(pr.id)}
                      className="border border-[#E05A5A] bg-[#E05A5A]/20 px-4 py-2 text-xs font-semibold text-[#E05A5A]"
                    >
                      Confirm rejection
                    </button>
                  </div>
                </div>
              )}
            </article>
          ))}
        </div>
      </StatePanel>
    </div>
  );
};
