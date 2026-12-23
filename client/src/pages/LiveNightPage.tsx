import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { PauseOctagon, Radio, WifiOff } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { StatePanel } from '../components/ui/StatePanel';

interface ShiftTaskItem {
  id: string;
  filePath: string;
  sonarRule: string;
  sonarMessage: string;
  status: 'queued' | 'fixing' | 'verifying' | 'done' | 'skipped' | 'needs_you';
  attemptCount: number;
  modelUsed: string | null;
}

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
}

interface MainEngineState {
  postgresConnected: boolean;
  mode: string;
  activeMainJob: {
    id: string;
    repo: string;
    status: string;
    windowStart: string;
    windowEnd: string;
    budgetUsd: number;
    stopReason: string | null;
    createdAt: string;
  } | null;
  workers: Array<{
    id: string;
    host: string | null;
    lastSeen: string;
    tirionOk: boolean;
    vortexOk: boolean;
  }>;
  recentTasks: Array<{
    id: string;
    file: string;
    status: string;
    step: string | null;
    attempts: number;
    prUrl: string | null;
    costUsd: number | null;
  }>;
  recentEvents: Array<{
    id: string;
    kind: string;
    worker: string | null;
    at: string;
  }>;
  note: string;
}

const COLUMNS: Array<{ key: ShiftTaskItem['status']; label: string }> = [
  { key: 'queued', label: 'Queued' },
  { key: 'fixing', label: 'Fixing' },
  { key: 'verifying', label: 'Verifying' },
  { key: 'done', label: 'Done' },
  { key: 'skipped', label: 'Skipped' },
  { key: 'needs_you', label: 'Needs you' },
];

export const LiveNightPage: React.FC = () => {
  const { shiftId: routeShiftId } = useParams();
  const { refreshSession } = useAuth();

  const [shiftId, setShiftId] = useState<string | null>(routeShiftId || null);
  const [shift, setShift] = useState<ShiftDetail | null>(null);
  const [tasks, setTasks] = useState<ShiftTaskItem[]>([]);
  const [events, setEvents] = useState<ShiftEventItem[]>([]);
  const [workers, setWorkers] = useState<WorkerItem[]>([]);
  const [mainEngine, setMainEngine] = useState<MainEngineState | null>(null);
  const [eventFilter, setEventFilter] = useState<string>('all');
  const [streamState, setStreamState] = useState<'connected' | 'reconnecting' | 'idle'>('idle');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchShift = useCallback(
    async (targetId?: string) => {
      setError(null);
      try {
        const enginePromise = apiRequest<{ engine: MainEngineState }>('/api/engine/status').catch(() => null);
        let id = targetId || routeShiftId || shiftId;
        if (!id) {
          const list = await apiRequest<{ shifts: Array<{ id: string }> }>('/api/shifts');
          id = list.shifts[0]?.id ?? null;
          setShiftId(id);
        }
        const engineRes = await enginePromise;
        setMainEngine(engineRes?.engine ?? null);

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

  const handleStopSafely = async () => {
    if (!shift) return;
    await apiRequest(`/api/shifts/${shift.id}/stop-safely`, { method: 'POST', body: '{}' });
    await fetchShift(shift.id);
    await refreshSession();
  };

  const filteredEvents = events.filter((ev) => {
    if (eventFilter === 'all') return true;
    return ev.eventType === eventFilter;
  });

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="font-mono-tabular text-[11px] uppercase tracking-[0.2em] text-[#8F703B]">
            Live Night Telemetry
          </span>
          <h1 className="font-display mt-1 text-2xl tracking-[0.14em] text-[#F5F2EB]">
            {shift ? `${shift.repoFullName} (${shift.branch})` : 'Night Shifts'}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {streamState === 'connected' && (
            <span className="flex items-center gap-1.5 border border-[#34D399]/50 bg-[#34D399]/10 px-3 py-1.5 font-mono-tabular text-[11px] text-[#34D399]">
              <Radio className="h-3.5 w-3.5" /> Live SSE Connected
            </span>
          )}
          {streamState === 'reconnecting' && (
            <span className="flex items-center gap-1.5 border border-[#F5A642]/60 bg-[#F5A642]/10 px-3 py-1.5 font-mono-tabular text-[11px] text-[#F5A642]">
              <WifiOff className="h-3.5 w-3.5" /> Reconnecting…
            </span>
          )}
          {shift && ['running', 'pausing'].includes(shift.status) && (
            <button
              type="button"
              disabled={shift.status === 'pausing'}
              onClick={handleStopSafely}
              className="chamfer-sm flex items-center gap-1.5 border border-[#E05A5A] bg-[#E05A5A]/10 px-4 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-[#E05A5A] hover:bg-[#E05A5A]/20"
            >
              <PauseOctagon className="h-3.5 w-3.5" />
              {shift.status === 'pausing' ? 'Stopping safely…' : 'Stop safely'}
            </button>
          )}
          <Link
            to="/night-shifts/new"
            className="chamfer-sm gold-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
          >
            New Night Shift
          </Link>
        </div>
      </div>

      <StatePanel
        loading={loading}
        error={error}
        onRetry={() => fetchShift(shift?.id)}
        empty={!shift && !(mainEngine?.postgresConnected && mainEngine?.activeMainJob)}
        emptyTitle="No night shifts recorded yet"
        emptyDescription="Launch your first night shift to watch Omega & Tirion process SonarQube tasks in real time."
        emptyAction={
          <Link
            to="/night-shifts/new"
            className="chamfer-sm gold-btn inline-block px-5 py-2.5 text-xs uppercase tracking-[0.14em]"
          >
            Start night shift
          </Link>
        }
      >
        {mainEngine?.postgresConnected && mainEngine.activeMainJob && (
          <div className="mb-8 space-y-6">
            <section className="hud-panel chamfer-box border-[#D4A24C] p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <span className="font-mono-tabular text-[11px] uppercase tracking-[0.18em] text-[#34D399]">
                    Main Engine · Azure PostgreSQL Live · Job #{mainEngine.activeMainJob.id}
                  </span>
                  <h2 className="font-display mt-1.5 text-xl tracking-[0.12em] text-[#F5F2EB]">
                    {mainEngine.activeMainJob.repo} ({mainEngine.activeMainJob.status})
                  </h2>
                  <p className="mt-1 font-mono-tabular text-xs text-[#9A968E]">
                    Window: {new Date(mainEngine.activeMainJob.windowStart).toLocaleString()} →{' '}
                    {new Date(mainEngine.activeMainJob.windowEnd).toLocaleString()} · Budget $
                    {mainEngine.activeMainJob.budgetUsd.toFixed(2)}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void fetchShift(shift?.id)}
                    className="chamfer-sm obsidian-btn px-3 py-2 text-xs uppercase tracking-[0.14em]"
                  >
                    Refresh
                  </button>
                  <a
                    href={`/api/engine/proof?jobId=${encodeURIComponent(mainEngine.activeMainJob.id)}&format=markdown`}
                    className="chamfer-sm gold-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
                  >
                    Download 6h Proof
                  </a>
                </div>
              </div>

              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                {mainEngine.workers.map((w) => (
                  <div key={w.id} className="hud-card flex items-center justify-between p-4">
                    <div>
                      <div className="font-mono-tabular text-xs font-semibold text-[#FFD07B]">
                        {w.id} {w.host ? `(${w.host})` : ''}
                      </div>
                      <div className="font-mono-tabular mt-1 text-[11px] text-[#9A968E]">
                        Tirion: {w.tirionOk ? 'OK' : 'Offline'} · Last seen:{' '}
                        {new Date(w.lastSeen).toLocaleTimeString()}
                      </div>
                    </div>
                    <span className="border border-[#34D399]/50 px-2.5 py-1 font-mono-tabular text-[10px] uppercase text-[#34D399]">
                      VPS Active
                    </span>
                  </div>
                ))}
              </div>

              <div className="mt-5">
                <h3 className="font-heading text-xs font-semibold uppercase tracking-[0.14em] text-[#F5F2EB]">
                  Recent PostgreSQL Engine Events
                </h3>
                <div className="mt-2.5 space-y-2">
                  {mainEngine.recentEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex items-center justify-between border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-xs"
                    >
                      <span className="font-mono-tabular text-[#FFD07B]">
                        [{ev.kind}] {ev.worker ? `· ${ev.worker}` : ''}
                      </span>
                      <span className="font-mono-tabular text-[11px] text-[#8F703B]">
                        {new Date(ev.at).toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>
        )}

        {shift && (
          <div className="space-y-8">
            {/* Worker Cards */}
            <section className="grid gap-4 sm:grid-cols-2">
              {workers.map((w) => {
                const activeTask = tasks.find((t) => t.id === w.currentTaskId);
                return (
                  <div key={w.id} className="hud-panel chamfer-sm flex items-center justify-between gap-4 p-4">
                    <div>
                      <div className="font-mono-tabular text-xs font-semibold text-[#FFD07B]">
                        {w.slotName}
                      </div>
                      <div className="mt-1 text-xs text-[#9A968E]">
                        {activeTask
                          ? `Working on ${activeTask.filePath}`
                          : 'Standing by for task assignment'}
                      </div>
                      <div className="font-mono-tabular mt-1 text-[10px] text-[#8F703B]">
                        Heartbeat: {new Date(w.lastHeartbeatAt).toLocaleTimeString()}
                      </div>
                    </div>
                    <span
                      className="border px-2.5 py-0.5 font-mono-tabular text-[10px] uppercase"
                      style={{
                        borderColor: w.status === 'busy' ? '#F5A642' : '#34D399',
                        color: w.status === 'busy' ? '#F5A642' : '#34D399',
                      }}
                    >
                      {w.status}
                    </span>
                  </div>
                );
              })}
            </section>

            {/* 6-Column Task Board */}
            <section aria-label="Task Board" className="grid gap-3 md:grid-cols-3 xl:grid-cols-6">
              {COLUMNS.map((col) => {
                const colTasks = tasks.filter((t) => t.status === col.key);
                return (
                  <div key={col.key} className="hud-card flex min-h-[200px] flex-col p-3">
                    <div className="flex items-center justify-between border-b border-[#22201C] pb-2">
                      <span className="font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#D4A24C]">
                        {col.label}
                      </span>
                      <span className="font-mono-tabular text-xs text-[#9A968E]">
                        {colTasks.length}
                      </span>
                    </div>
                    <div className="mt-2.5 space-y-2">
                      {colTasks.length === 0 ? (
                        <p className="py-4 text-center font-mono-tabular text-[11px] text-[#9A968E]/60">
                          —
                        </p>
                      ) : (
                        colTasks.map((task) => (
                          <Link
                            key={task.id}
                            to={`/night-shifts/${shift.id}/tasks/${task.id}`}
                            className="block border border-[#22201C] bg-[#000000] p-2.5 transition-colors hover:border-[#D4A24C]"
                          >
                            <div className="truncate font-mono-tabular text-[11px] font-semibold text-[#F5F2EB]">
                              {task.filePath}
                            </div>
                            <div className="mt-1 font-mono-tabular text-[10px] text-[#8F703B]">
                              {task.sonarRule} · Try {task.attemptCount}/2
                            </div>
                          </Link>
                        ))
                      )}
                    </div>
                  </div>
                );
              })}
            </section>

            {/* Plain-Language Timeline with Filters */}
            <section className="hud-panel chamfer-box p-6">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#22201C] pb-4">
                <h2 className="font-heading text-base font-semibold text-[#F5F2EB]">
                  Plain-Language Timeline
                </h2>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Timeline filters">
                  {[
                    { key: 'all', label: 'All' },
                    { key: 'rejection', label: 'Rejections' },
                    { key: 'retry', label: 'Retries' },
                    { key: 'takeover', label: 'Takeovers' },
                    { key: 'pr_opened', label: 'PR Opened' },
                  ].map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => setEventFilter(f.key)}
                      aria-pressed={eventFilter === f.key}
                      className={`px-2.5 py-1 font-mono-tabular text-[11px] uppercase ${
                        eventFilter === f.key
                          ? 'border border-[#D4A24C] bg-[#D4A24C]/15 text-[#FFD07B]'
                          : 'border border-[#22201C] text-[#9A968E] hover:text-[#F5F2EB]'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-4 space-y-2.5">
                {filteredEvents.length === 0 ? (
                  <p className="text-xs text-[#9A968E]">No timeline events match this filter.</p>
                ) : (
                  filteredEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex flex-col gap-1 border border-[#22201C] bg-[#09090B] px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono-tabular text-[10px] uppercase tracking-wider text-[#D4A24C]">
                            [{ev.eventType}]
                          </span>
                          <span className="text-sm font-medium text-[#F5F2EB]">{ev.title}</span>
                        </div>
                        <p className="mt-0.5 text-xs text-[#9A968E]">{ev.detail}</p>
                      </div>
                      <span className="font-mono-tabular shrink-0 text-[11px] text-[#8F703B]">
                        {new Date(ev.createdAt).toLocaleTimeString()}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        )}
      </StatePanel>
    </div>
  );
};
