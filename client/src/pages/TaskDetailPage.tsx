import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, ExternalLink, XCircle } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { StatePanel } from '../components/ui/StatePanel';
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
  trace: TraceNode[];
}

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

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <Link
        to={shiftId ? `/night-shifts/${shiftId}` : '/night-shifts'}
        className="mb-4 inline-flex items-center gap-1.5 font-mono-tabular text-xs text-[#D4A24C] hover:text-[#FFD07B]"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> Back to Live Night View
      </Link>

      <StatePanel loading={loading} error={error} onRetry={loadTask} empty={!task}>
        {task && (
          <div className="space-y-6">
            <header className="hud-panel chamfer-box p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <span className="font-mono-tabular text-xs text-[#D4A24C]">
                    {task.sonarRule} · Line {task.lineNumber}
                  </span>
                  <h1 className="font-mono-tabular mt-1 text-xl font-semibold text-[#F5F2EB]">
                    {task.filePath}
                  </h1>
                  <p className="mt-2 text-sm text-[#9A968E]">{task.sonarMessage}</p>
                </div>
                {task.prId && (
                  <Link
                    to="/pull-requests"
                    className="chamfer-sm gold-btn flex items-center gap-1.5 px-4 py-2 text-xs uppercase tracking-[0.14em]"
                  >
                    View Pull Request <ExternalLink className="h-3.5 w-3.5" />
                  </Link>
                )}
              </div>

              {/* Telemetry Strip */}
              <div className="mt-5 grid gap-3 border-t border-[#22201C] pt-4 sm:grid-cols-5 font-mono-tabular text-xs">
                <div>
                  <span className="block text-[10px] uppercase text-[#8F703B]">Status</span>
                  <span className="text-[#F5F2EB] uppercase">{task.status}</span>
                </div>
                <div>
                  <span className="block text-[10px] uppercase text-[#8F703B]">Attempts</span>
                  <span className="text-[#F5F2EB]">{task.attemptCount} / 2</span>
                </div>
                <div>
                  <span className="block text-[10px] uppercase text-[#8F703B]">Model</span>
                  <span className="text-[#F5F2EB]">{task.modelUsed || '—'}</span>
                </div>
                <div>
                  <span className="block text-[10px] uppercase text-[#8F703B]">Worker</span>
                  <span className="text-[#F5F2EB]">{task.assignedWorkerId || '—'}</span>
                </div>
                <div>
                  <span className="block text-[10px] uppercase text-[#8F703B]">Cost</span>
                  <span className="text-[#D4A24C]">
                    ${task.costUsd.toFixed(4)} ({task.tokensUsed} tok)
                  </span>
                </div>
              </div>
            </header>

            {/* Failure guidance if applicable */}
            {task.failureReason && (
              <section className="hud-card border-[#E05A5A]/50 bg-[#E05A5A]/5 p-5">
                <h2 className="font-heading text-sm font-semibold uppercase tracking-[0.12em] text-[#E05A5A]">
                  Why this stopped &amp; what you can do
                </h2>
                <p className="mt-2 text-sm text-[#F5F2EB]">{task.failureReason}</p>
                {task.userActionHint && (
                  <p className="mt-2 font-mono-tabular text-xs text-[#FFD07B]">
                    Recommended next step: {task.userActionHint}
                  </p>
                )}
              </section>
            )}

            {/* Triple-Gate Verification Badges */}
            <section className="grid gap-4 sm:grid-cols-2">
              <div className="hud-card flex items-center justify-between p-4">
                <span className="font-mono-tabular text-xs uppercase tracking-wider text-[#9A968E]">
                  SonarQube Quality Gate
                </span>
                <span className="flex items-center gap-1.5 font-mono-tabular text-xs">
                  {task.qualityGateStatus === 'OK' ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-[#34D399]" />
                      <span className="text-[#34D399]">OK</span>
                    </>
                  ) : (
                    <>
                      <XCircle className="h-4 w-4 text-[#E05A5A]" />
                      <span className="text-[#E05A5A]">{task.qualityGateStatus || 'Pending'}</span>
                    </>
                  )}
                </span>
              </div>
              <div className="hud-card flex items-center justify-between p-4">
                <span className="font-mono-tabular text-xs uppercase tracking-wider text-[#9A968E]">
                  Issue Verified Gone
                </span>
                <span className="flex items-center gap-1.5 font-mono-tabular text-xs">
                  {task.issueGone ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-[#34D399]" />
                      <span className="text-[#34D399]">Yes — Closed</span>
                    </>
                  ) : (
                    <>
                      <XCircle className="h-4 w-4 text-[#E05A5A]" />
                      <span className="text-[#E05A5A]">Not yet verified</span>
                    </>
                  )}
                </span>
              </div>
            </section>

            {/* Code Diff */}
            <section>
              <h2 className="font-heading mb-3 text-sm font-semibold uppercase tracking-[0.14em] text-[#F5F2EB]">
                Single-File Code Diff
              </h2>
              <DiffViewer diffText={task.diffText || ''} filePath={task.filePath} />
            </section>

            {/* Test Output & Nested Trace Tree */}
            <div className="grid gap-6 lg:grid-cols-2">
              <section className="hud-panel p-5">
                <h2 className="font-heading mb-3 text-sm font-semibold uppercase tracking-[0.14em] text-[#F5F2EB]">
                  Test Output
                </h2>
                <pre className="max-h-72 overflow-auto border border-[#22201C] bg-[#000000] p-3 font-mono-tabular text-xs text-[#9A968E]">
                  {task.testOutput || 'No test output recorded.'}
                </pre>
              </section>

              <section className="hud-panel p-5">
                <h2 className="font-heading mb-4 text-sm font-semibold uppercase tracking-[0.14em] text-[#F5F2EB]">
                  Nested Execution Trace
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
