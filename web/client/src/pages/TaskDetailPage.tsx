import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, ExternalLink, MinusCircle, XCircle } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { Wave } from '../components/ui/Motion';
import { PageHead } from '../components/layout/PageHead';
import { fileName, money, statusLabel } from '../lib/nightShift';
import { StatePanel } from '../components/ui/StatePanel';
import { useNightFeed } from '../lib/NightFeed';
import { ruleCode, ruleMeaning } from '../lib/rules';
import '../styles/review.css';
import { DiffViewer } from '../components/ui/DiffViewer';
import { TraceTree, type TraceNode } from '../components/ui/TraceTree';

interface TaskDetailRecord {
  id: string;
  shiftId: string;
  filePath: string;
  lineNumber: number;
  sonarRule: string;
  sonarMessage: string;
  status: string;
  attemptCount: number;
  modelUsed: string | null;
  assignedWorkerId: string | null;
  tokensUsed: number;
  costUsd: number;
  diffText: string | null;
  testOutput: string | null;
  qualityGateStatus: string | null;
  issueGone: boolean;
  failureReason: string | null;
  userActionHint: string | null;
  prId: string | null;
  resolvedAt: string | null;
  trace: TraceNode[];
}

const Gate: React.FC<{ label: string; state: 'pass' | 'fail' | 'unknown'; words: [string, string, string] }> = ({ label, state, words }) => (
  <li>
    {state === 'pass' ? <CheckCircle2 className="h-4 w-4 text-good" /> : state === 'fail' ? <XCircle className="h-4 w-4 text-bad" /> : <MinusCircle className="h-4 w-4 text-mute" />}
    <span>{label}</span>
    <b data-state={state}>{words[state === 'pass' ? 0 : state === 'fail' ? 1 : 2]}</b>
  </li>
);

export const TaskDetailPage: React.FC = () => {
  const { shiftId, taskId } = useParams();
  const [task, setTask] = useState<TaskDetailRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadTask = useCallback(async () => {
    if (!shiftId || !taskId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ task: TaskDetailRecord }>(
        `/api/shifts/${shiftId}/tasks/${taskId}`,
      );
      setTask(res.task);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load task.');
    } finally {
      setLoading(false);
    }
  }, [shiftId, taskId]);

  useEffect(() => {
    void loadTask();
  }, [loadTask]);

  const { data, reload } = useNightFeed();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [actError, setActError] = useState<string | null>(null);
  const shift = data?.shifts.find((s) => s.id === shiftId);
  const githubFile = task && shift?.repoFullName.includes('/')
    ? `https://github.com/${shift.repoFullName}/blob/${encodeURIComponent(shift.branch)}/${task.filePath.split('/').map(encodeURIComponent).join('/')}#L${task.lineNumber}`
    : null;
  // The hint often starts by repeating the reason; only show what it adds.
  const hint = task?.userActionHint?.replace(task.failureReason ?? '', '').trim() || null;

  const resolve = async (resolved: boolean) => {
    setBusy(true);
    setActError(null);
    try {
      const res = await apiRequest<{ resolvedAt: string | null }>(`/api/shifts/${shiftId}/tasks/${taskId}/resolve`, { method: 'POST', body: JSON.stringify({ resolved }) });
      setTask((t) => t && { ...t, resolvedAt: res.resolvedAt });
      await reload();
    } catch (err) {
      setActError(err instanceof Error ? err.message : 'That didn’t work. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    if (!task) return;
    try {
      await navigator.clipboard.writeText([`${task.filePath}:${task.lineNumber}`, `${task.sonarRule}: ${task.sonarMessage}`, task.failureReason, hint, task.testOutput].filter(Boolean).join('\n'));
      setCopied(true);
    } catch {
      setActError('Your browser blocked copying.');
    }
  };

  return (
    <div className="page">
      <PageHead>
        <div>
      <h1 className="page-title"><Wave>{task ? fileName(task.filePath) : 'File'}</Wave></h1>
      <Link
        to={shiftId ? `/night-shifts/${shiftId}` : '/night-shifts'}
        className="mt-1 inline-flex items-center gap-1.5 text-xs text-brand-hi hover:text-brand-hi"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> Back to the night
      </Link>
        </div>
      </PageHead>

      <StatePanel loading={loading} error={error} onRetry={loadTask} empty={!task}>
        {task && (
          <div className="space-y-5">
            {task.failureReason && (
              <section className="rounded-3xl p-6" style={{ background: task.resolvedAt ? 'var(--color-panel)' : 'color-mix(in srgb, var(--color-coral) 14%, transparent)' }} aria-labelledby="why">
                <h2 id="why" className="text-lg font-medium">{task.resolvedAt ? 'You marked this as handled' : task.status === 'needs_you' ? 'This one needs you' : 'Why this stopped'}</h2>
                <p className="mt-1 max-w-[70ch]">{task.failureReason}</p>
                {hint && <p className="mt-1 max-w-[70ch] text-mute">{hint}</p>}
                <div className="mt-4 flex flex-wrap gap-2">
                  {githubFile && <a href={githubFile} target="_blank" rel="noreferrer" className="btn btn-light">Open file on GitHub <ExternalLink className="h-4 w-4" aria-hidden="true" /></a>}
                  <button type="button" className="btn btn-quiet" onClick={copy}>{copied ? 'Copied' : 'Copy details'}</button>
                  {task.status === 'needs_you' && (
                    <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => resolve(!task.resolvedAt)}>{task.resolvedAt ? 'Move back to waiting' : 'Mark as handled'}</button>
                  )}
                </div>
                {actError && <p role="alert" className="mt-3 text-sm text-bad">{actError}</p>}
                {task.status === 'needs_you' && !task.resolvedAt && <p className="mt-3 text-sm text-mute">If the issue is still in SonarQube, the next night shift will try this file again.</p>}
              </section>
            )}
            <header className="card p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <span className="text-xs text-brand-hi">
                    {ruleMeaning(task.sonarRule)} ({ruleCode(task.sonarRule)}), line {task.lineNumber}
                  </span>
                  <h2 className="mt-1 text-xl font-medium text-ink [overflow-wrap:anywhere]">
                    {task.filePath}
                  </h2>
                  <p className="mt-2 text-sm text-mute">{task.sonarMessage}</p>
                </div>
                {task.prId && (
                  <Link
                    to={`/pull-requests#${task.prId}`}
                    className="btn btn-primary"
                  >
                    View pull request
                  </Link>
                )}
              </div>

              {/* Telemetry Strip */}
              <div className="mt-5 grid gap-3 border-t border-line pt-4 sm:grid-cols-5 text-xs">
                <div>
                  <span className="block text-xs text-mute">Status</span>
                  <span className="text-ink">{statusLabel(task.status)}</span>
                </div>
                <div>
                  <span className="block text-xs text-mute">Attempts</span>
                  <span className="text-ink">{task.attemptCount} of 2</span>
                </div>
                <div>
                  <span className="block text-xs text-mute">Model</span>
                  <span className="text-ink">{task.modelUsed || 'None yet'}</span>
                </div>
                <div>
                  <span className="block text-xs text-mute">Worker</span>
                  <span className="text-ink">{task.assignedWorkerId?.includes('omega') ? 'Omega' : task.assignedWorkerId ? 'Tirion' : 'None yet'}</span>
                </div>
                <div>
                  <span className="block text-xs text-mute">Cost</span>
                  <span className="text-ink">
                    {money(task.costUsd)} ({task.tokensUsed.toLocaleString()} tokens)
                  </span>
                </div>
              </div>
            </header>

            <ul className="review-checks" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(15rem, 1fr))' }}>
              <Gate label="Quality gate" state={task.qualityGateStatus ? (task.qualityGateStatus === 'OK' ? 'pass' : 'fail') : 'unknown'} words={['Passed', 'Failed', 'Didn’t get this far']} />
              <Gate label="Issue closed" state={task.issueGone ? 'pass' : task.qualityGateStatus ? 'fail' : 'unknown'} words={['Confirmed', 'Still open', 'Didn’t get this far']} />
            </ul>

            {/* Code Diff */}
            <section>
              <h2 className="mb-3 text-sm font-semibold text-ink">
                Code change
              </h2>
              <DiffViewer diffText={task.diffText || ''} filePath={task.filePath} />
            </section>

            {/* Test output & Nested Trace Tree */}
            <div className="grid gap-6 lg:grid-cols-2">
              <section className="card p-5">
                <h2 className="mb-3 text-sm font-semibold text-ink">
                  Test output
                </h2>
                <pre className="max-h-72 overflow-auto border border-line bg-well p-3 text-xs text-mute rounded-xl">
                  {task.testOutput || 'No test output recorded.'}
                </pre>
              </section>

              <section className="card p-5">
                <h2 className="mb-4 text-sm font-semibold text-ink">
                  Steps taken
                </h2>
                <TraceTree nodes={task.trace} />
              </section>
            </div>
          </div>
        )}
      </StatePanel>
    </div>
  );
};
