import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, ExternalLink, MinusCircle, RefreshCw, ShieldAlert, XCircle } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { SlideNav, Wave } from '../components/ui/Motion';
import { PageHead } from '../components/layout/PageHead';
import { DiffViewer } from '../components/ui/DiffViewer';
import { StatePanel } from '../components/ui/StatePanel';
import { useMedia } from '../lib/useMedia';
import { useNightFeed } from '../lib/NightFeed';
import { fileName, plainPrTitle, shortDate, statusLabel, type PullRequestItem } from '../lib/nightShift';
import { ruleMeaning } from '../lib/rules';
import '../styles/review.css';

const FILTERS = [
  { key: 'ready', label: 'Ready', of: ['ready', 'needs_you'] },
  { key: 'merged', label: 'Merged', of: ['merged'] },
  { key: 'closed', label: 'Closed', of: ['closed', 'rejected'] },
  { key: 'all', label: 'All', of: null },
] as const;

type Check = { label: string; state: 'pass' | 'fail' | 'unknown'; detail: string };

/** The icon always follows the recorded value: missing evidence is never shown as a pass. */
export function prChecks(e: PullRequestItem['evidence']): Check[] {
  const flag = (v: boolean | undefined) => (v === undefined ? 'unknown' : v ? 'pass' : 'fail');
  const say = { pass: 'Passed', fail: 'Failed', unknown: 'Not recorded' };
  const gate = e.qualityGate ? (e.qualityGate === 'OK' ? 'pass' : 'fail') : 'unknown';
  return [
    { label: 'Tests', state: flag(e.testsPassed), detail: say[flag(e.testsPassed)] },
    { label: 'Quality gate', state: gate, detail: say[gate] },
    { label: 'Issue closed', state: flag(e.issueGone), detail: { pass: 'Confirmed', fail: 'Still open', unknown: 'Not recorded' }[flag(e.issueGone)] },
  ];
}

const CheckIcon: React.FC<{ state: Check['state'] }> = ({ state }) =>
  state === 'pass' ? <CheckCircle2 className="h-4 w-4 text-good" aria-hidden="true" />
    : state === 'fail' ? <XCircle className="h-4 w-4 text-bad" aria-hidden="true" />
    : <MinusCircle className="h-4 w-4 text-mute" aria-hidden="true" />;

const Review: React.FC<{ pr: PullRequestItem }> = ({ pr }) => {
  const { reload } = useNightFeed();
  const [diff, setDiff] = useState<{ text: string | null } | { error: string } | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    apiRequest<{ task: { diffText: string | null } }>(`/api/shifts/${pr.shiftId}/tasks/${pr.taskId}`)
      .then((r) => !gone && setDiff({ text: r.task.diffText }))
      .catch((e) => !gone && setDiff({ error: e instanceof Error ? e.message : 'The change could not be loaded.' }));
    return () => {
      gone = true;
    };
  }, [pr.shiftId, pr.taskId]);

  const act = async (path: string, body: object) => {
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/pull-requests/${pr.id}/${path}`, { method: 'POST', body: JSON.stringify(body) });
      setRejecting(false);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That didn’t work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const rule = pr.title.match(/^fix\(([^)]+)\)/)?.[1];
  const open = pr.status === 'ready' || pr.status === 'needs_you';
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-xl font-medium [overflow-wrap:anywhere]">{plainPrTitle(pr.title)}</h2>
          <p className="mt-1 text-sm text-mute [overflow-wrap:anywhere]">{pr.filePath ?? pr.repoFullName} on {pr.branchName}</p>
        </div>
        {pr.githubUrl ? (
          <a href={pr.githubUrl} target="_blank" rel="noreferrer" className="btn btn-primary">
            {open ? 'Review on GitHub' : 'Open on GitHub'} <ExternalLink className="h-4 w-4" aria-hidden="true" />
          </a>
        ) : (
          <button type="button" className="btn btn-primary" disabled>No GitHub link yet</button>
        )}
      </div>
      <ul className="review-checks">
        {prChecks(pr.evidence).map((c) => (
          <li key={c.label}><CheckIcon state={c.state} /><span>{c.label}</span><b data-state={c.state}>{c.detail}</b></li>
        ))}
      </ul>
      {pr.rejectionReason && (
        <p className="notice"><span className="flex items-center gap-2"><ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />You rejected this: {pr.rejectionReason}</span></p>
      )}
      {diff === null ? <p className="py-6 text-sm text-mute">Loading the change</p>
        : 'error' in diff ? <p role="alert" className="notice">{diff.error}</p>
        : diff.text ? <DiffViewer diffText={diff.text} filePath={pr.filePath ?? ''} />
        : <p className="rounded-xl bg-raise p-4 text-sm text-mute">No code change was recorded for this fix.</p>}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Link to={`/night-shifts/${pr.shiftId}/tasks/${pr.taskId}`} className="btn btn-quiet">See every step</Link>
        {pr.githubPrNumber && (
          <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => act('sync', {})}><RefreshCw className="h-4 w-4" aria-hidden="true" />Update from GitHub</button>
        )}
        {open && !rejecting && <button type="button" className="btn text-bad hover:bg-raise" onClick={() => setRejecting(true)}>Reject</button>}
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-bad">{error}</p>}
      {rejecting && (
        <form className="mt-4 rounded-2xl bg-raise p-5" onSubmit={(e) => { e.preventDefault(); if (reason.trim()) void act('reject', { reason }); }}>
          <label htmlFor="reject-reason" className="block text-sm font-medium">Why are you rejecting this?</label>
          <p className="mt-1 text-sm text-mute">
            {rule ? `This also turns off “${ruleMeaning(rule)}” (${rule}) for ${pr.repoFullName}, so future nights won’t propose it.` : `Future nights won’t propose this fix for ${pr.repoFullName}.`}
          </p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <input id="reject-reason" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example, we keep this import on purpose" className="min-w-0 flex-1 rounded-xl border bg-well px-3 text-sm" />
            <button type="submit" className="btn btn-stop" disabled={busy || !reason.trim()}>Reject and turn off</button>
            <button type="button" className="btn btn-quiet" onClick={() => setRejecting(false)}>Cancel</button>
          </div>
        </form>
      )}
    </>
  );
};

export const PullRequestsPage: React.FC = () => {
  const { data, error, reload } = useNightFeed();
  const { hash } = useLocation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const wide = useMedia('(min-width: 1100px)');
  const prs = data?.prs ?? [];
  const linked = prs.find((p) => p.id === hash.slice(1));
  const asked = FILTERS.find((f) => f.key === params.get('show'));
  // A link to one pull request opens the group it is in.
  const filter = asked ?? (linked && FILTERS.find((f) => f.of?.some((s) => s === linked.status))) ?? FILTERS[0];
  const inGroup = (f: (typeof FILTERS)[number]) => prs.filter((p) => !f.of || f.of.some((s) => s === p.status));
  const list = inGroup(filter);
  const selected = list.find((p) => p.id === linked?.id) ?? list[0];

  // On a phone the review sits below its row, so bring the linked one into view.
  const linkedId = linked?.id;
  useEffect(() => {
    if (linkedId) document.getElementById(linkedId)?.scrollIntoView({ block: 'nearest' });
  }, [linkedId]);

  return (
    <div className="page">
      <PageHead>
        <div>
          <h1 className="page-title"><Wave>Pull requests</Wave></h1>
          <p className="sub">Vigilante never merges. That’s always your call.</p>
        </div>
        <SlideNav as="div" className="seg" label="Show" watch={filter.key}>
          {FILTERS.map((f) => (
            <button key={f.key} type="button" aria-pressed={f === filter} onClick={() => navigate(`/pull-requests?show=${f.key}`)}>
              {f.label} <span>{inGroup(f).length}</span>
            </button>
          ))}
        </SlideNav>
      </PageHead>
      <StatePanel
        loading={!data && !error}
        error={data ? null : error}
        onRetry={reload}
        empty={list.length === 0}
        emptyTitle={filter.key === 'ready' && prs.length ? 'Nothing left to review' : 'No pull requests here'}
        emptyDescription="Each fix that passes its tests and checks opens a pull request, and it shows up here."
        emptyAction={<Link to="/night-shifts/new" className="btn btn-primary">Start night shift</Link>}
      >
        <div className="review">
          <ul className="review-list" aria-label="Pull requests">
            {list.map((p) => {
              const on = p.id === selected?.id;
              const checks = prChecks(p.evidence);
              const bad = checks.filter((c) => c.state !== 'pass').length;
              return (
                <li key={p.id} id={p.id}>
                  <button type="button" className="review-row" aria-current={on || undefined} onClick={() => navigate(`/pull-requests?show=${filter.key}#${p.id}`, { replace: true })}>
                    <span>
                      <strong>{p.filePath ? fileName(p.filePath) : p.repoFullName}</strong>
                      <small>{plainPrTitle(p.title)}</small>
                    </span>
                    <span className="review-meta">
                      {filter.key === 'all' ? statusLabel(p.status) : shortDate(p.createdAt)}
                      <CheckIcon state={bad ? 'fail' : 'pass'} />
                      <span className="sr-only">{bad ? `${bad} checks not passed` : 'All checks passed'}</span>
                    </span>
                  </button>
                  {on && !wide && <div className="review-inline card"><Review key={p.id} pr={p} /></div>}
                </li>
              );
            })}
          </ul>
          {selected && wide && <section className="review-main card" aria-label="Selected pull request"><Review key={selected.id} pr={selected} /></section>}
        </div>
      </StatePanel>
    </div>
  );
};
