import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { apiRequest } from '../lib/api';
import { Wave } from '../components/ui/Motion';
import { PageHead } from '../components/layout/PageHead';
import { useAuth } from '../context/AuthContext';
import { WorkerFace } from '../components/brand/WorkerFace';
import { StopSafely } from '../components/dashboard/StopSafely';
import { useMedia } from '../lib/useMedia';
import '../styles/review.css';
import { NightLog } from '../components/dashboard/NightLog';
import { useNightFeed } from '../lib/NightFeed';
import { ago, clock, fileName, isActive, money, nightStatus, shortDate, type ShiftTask } from '../lib/nightShift';
import { StatePanel } from '../components/ui/StatePanel';

type ShiftTaskItem = ShiftTask;

interface ShiftEventItem {
  id: string;
  taskId: string | null;
  eventType: string;
  title: string;
  detail: string;
  createdAt: string;
}

interface WorkerItem {
  id: string;
  slotName: string;
  status: string;
  currentTaskId: string | null;
  lastHeartbeatAt: string;
}

interface ShiftDetail {
  id: string;
  status: string;
  isDryRun: boolean;
  repoFullName: string;
  branch: string;
  budgetSpentUsd: number;
  config: { budgetLimitUsd: number };
  startedAt: string;
  endsAt: string;
  completedAt: string | null;
  errorSummary: string | null;
}

const EVENT_COLOR: Record<string, string> = {
  pr_opened: 'var(--color-fill)',
  verification: 'var(--color-fill)',
  retry: 'var(--color-warn)',
  takeover: 'var(--color-warn)',
  rejection: 'var(--color-coral)',
  error: 'var(--color-coral)',
};

export const LiveNightPage: React.FC = () => {
  const { shiftId: routeShiftId } = useParams();
  const { refreshSession } = useAuth();
  const { now, data } = useNightFeed();
  const navigate = useNavigate();
  const wide = useMedia('(min-width: 1100px)');
  const nights = data?.shifts ?? [];

  const [shiftId, setShiftId] = useState<string | null>(routeShiftId || null);
  const [shift, setShift] = useState<ShiftDetail | null>(null);
  const [tasks, setTasks] = useState<ShiftTaskItem[]>([]);
  const [events, setEvents] = useState<ShiftEventItem[]>([]);
  const [workers, setWorkers] = useState<WorkerItem[]>([]);
  const [eventFilter, setEventFilter] = useState<string>('all');
  const [streamState, setStreamState] = useState<'connected' | 'reconnecting' | 'idle'>('idle');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchShift = useCallback(
    async (targetId?: string) => {
      setError(null);
      try {
        let id = targetId || routeShiftId || shiftId;
        if (!id) {
          const list = await apiRequest<{ shifts: Array<{ id: string }> }>('/api/shifts');
          id = list.shifts[0]?.id ?? null;
          setShiftId(id);
        }
        if (!id) {
          setShift(null);
          setLoading(false);
          return;
        }
        const detail = await apiRequest<{
          shift: ShiftDetail;
          tasks: ShiftTaskItem[];
          events: ShiftEventItem[];
          workers: WorkerItem[];
        }>(`/api/shifts/${id}`);
        setShift(detail.shift);
        setTasks(detail.tasks);
        setEvents(detail.events);
        setWorkers(detail.workers);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load night shift.');
      } finally {
        setLoading(false);
      }
    },
    [routeShiftId, shiftId],
  );

  useEffect(() => {
    setLoading(true);
    void fetchShift(routeShiftId);
  }, [routeShiftId, fetchShift]);

  // SSE subscription for live updates without reload + automatic reconnect recovery
  useEffect(() => {
    if (!shift?.id) return;
    if (!['running', 'pausing'].includes(shift.status)) {
      setStreamState('idle');
      return;
    }

    const es = new EventSource(`/api/shifts/${shift.id}/stream`, { withCredentials: true });
    es.onopen = () => {
      setStreamState('connected');
    };
    es.onerror = () => {
      setStreamState('reconnecting');
    };

    const refreshOnEvent = () => {
      void fetchShift(shift.id);
    };

    es.addEventListener('task_update', refreshOnEvent);
    es.addEventListener('shift_update', () => {
      void fetchShift(shift.id);
      void refreshSession();
    });
    es.addEventListener('worker_update', refreshOnEvent);
    es.addEventListener('timeline_event', refreshOnEvent);

    return () => {
      es.close();
    };
  }, [shift?.id, shift?.status, fetchShift, refreshSession]);

  const filteredEvents = events.filter((ev) => {
    if (eventFilter === 'all') return true;
    return ev.eventType === eventFilter;
  });

  const needsYou = tasks.filter((t) => t.status === 'needs_you' && !t.resolvedAt).length;
  const current = tasks.find((t) => t.status === 'fixing' || t.status === 'verifying');

  return (
    <div className="page">
      <PageHead>
        <div>
          <h1 className="page-title"><Wave>{shift ? `Night of ${shortDate(shift.startedAt)}` : 'Night shifts'}</Wave></h1>
          {shift && (
            <p className="sub">
              {nightStatus(shift, needsYou)}. {shift.repoFullName}, {shift.branch}{shift.isDryRun && ', dry run'}
              {streamState !== 'idle' && <span className="live ml-3" data-state={streamState === 'connected' ? 'live' : 'reconnecting'}>{streamState === 'connected' ? 'Live' : 'Reconnecting'}</span>}
            </p>
          )}
        </div>
        {shift && isActive(shift)
          ? <StopSafely shift={shift} onStopped={() => void fetchShift(shift.id)} />
          : <Link to="/night-shifts/new" className="btn btn-primary">Start night shift</Link>}
      </PageHead>

      <StatePanel
        loading={loading}
        error={error}
        onRetry={() => fetchShift(shift?.id)}
        empty={!shift}
        emptyTitle="No nights yet"
        emptyDescription="Start a shift before you go to bed. You can watch it here, or close the tab and read about it in the morning."
        emptyAction={<Link to="/night-shifts/new" className="btn btn-primary">Start night shift</Link>}
      >
        {shift && (
          <div className="review">
            {wide ? (
              <ul className="review-list" aria-label="All nights">
                {nights.map((n) => (
                  <li key={n.id}>
                    <Link to={`/night-shifts/${n.id}`} className="review-row" aria-current={n.id === shift.id || undefined}>
                      <span>
                        <strong>{shortDate(n.startedAt)}{n.isDryRun && ' (dry run)'}</strong>
                        <small>{n.taskCounts.done} fixed, {money(n.budgetSpentUsd)}</small>
                      </span>
                      <span className="review-meta">{isActive(n) ? <span className="live">On shift</span> : !n.isDryRun && n.taskCounts.needsYou > 0 && <span className="text-bad">{n.taskCounts.needsYou} need{n.taskCounts.needsYou === 1 && 's'} you</span>}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <select className="pick" aria-label="Choose a night" value={shift.id} onChange={(e) => navigate(`/night-shifts/${e.target.value}`)}>
                {nights.map((n) => <option key={n.id} value={n.id}>{shortDate(n.startedAt)}: {n.taskCounts.done} fixed{!n.isDryRun && n.taskCounts.needsYou > 0 && `, ${n.taskCounts.needsYou} need you`}</option>)}
              </select>
            )}
            <div className="grid min-w-0 gap-5">
            <section className="w" aria-label="Files"><NightLog shift={shift} tasks={tasks} now={now} full /></section>

            {isActive(shift) && (
              <section className="grid gap-3 sm:grid-cols-2" aria-label="Workers">
                {(['omega', 'tirion'] as const).map((who) => {
                  const seen = workers.find((w) => w.slotName.toLowerCase().includes(who))?.lastHeartbeatAt;
                  const onIt = current && (who === 'omega') === (current.status === 'verifying');
                  return (
                    <div key={who} className="card flex items-center gap-4 p-4">
                      <WorkerFace who={who} />
                      <p className="min-w-0">
                        <strong className="block font-medium">{who === 'omega' ? 'Omega' : 'Tirion'}</strong>
                        <span className="block truncate text-sm text-mute">{onIt ? `${who === 'omega' ? 'Checking' : 'Fixing'} ${fileName(current.filePath)}` : who === 'omega' ? 'Waiting for the next fix to check' : 'Waiting for the next file'}</span>
                        {seen && now - Date.parse(seen) > 5 * 60_000 && <span className="block text-xs text-warn">Last heard from {ago(seen, now)}</span>}
                      </p>
                    </div>
                  );
                })}
              </section>
            )}

            {/* Night log with Filters */}
            <details className="card p-6">
              <summary className="font-medium">Activity <span className="text-mute">{events.length} entries</span></summary>
              <div className="mt-4 border-b border-line pb-4">
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Timeline filters">
                  {[
                    { key: 'all', label: 'All' },
                    { key: 'rejection', label: 'Rejections' },
                    { key: 'retry', label: 'Retries' },
                    { key: 'takeover', label: 'Takeovers' },
                    { key: 'pr_opened', label: 'Pull requests' },
                  ].map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => setEventFilter(f.key)}
                      aria-pressed={eventFilter === f.key}
                      className={`px-2.5 py-1 text-xs ${
                        eventFilter === f.key
                          ? 'border border-brand bg-lift text-ink rounded-xl'
                          : 'border border-line text-mute hover:text-ink rounded-xl'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-4 space-y-2.5">
                {filteredEvents.length === 0 ? (
                  <p className="text-xs text-mute">Nothing of that kind happened.</p>
                ) : (
                  filteredEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex flex-col gap-1 border border-line bg-well px-4 py-3 sm:flex-row sm:items-center sm:justify-between rounded-xl"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <i className="h-2 w-2 shrink-0 rounded-full" style={{ background: EVENT_COLOR[ev.eventType] ?? 'var(--color-skipped)' }} aria-hidden="true" />
                          <span className="text-sm font-medium text-ink">{ev.title}</span>
                        </div>
                        <p className="mt-0.5 text-xs text-mute">{ev.detail}</p>
                      </div>
                      <span className="shrink-0 text-xs text-mute">
                        {clock(ev.createdAt)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </details>
            </div>
          </div>
        )}
      </StatePanel>
    </div>
  );
};
