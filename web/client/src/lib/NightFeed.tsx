import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from './api';
import { isActive, type PullRequestItem, type ShiftDetail, type ShiftSummary, type WorkerRecord } from './nightShift';

interface FeedData {
  shifts: ShiftSummary[];
  workers: WorkerRecord[];
  prs: PullRequestItem[];
  repoCount: number;
  prescanStatus: string | null;
  latestDetail: ShiftDetail | null;
}

interface Feed {
  data: FeedData | null;
  error: string | null;
  stale: boolean;
  live: 'off' | 'live' | 'reconnecting';
  now: number;
  reload: () => Promise<void>;
  stopSafely: (shiftId: string) => Promise<void>;
}

const FeedContext = createContext<Feed | null>(null);
const message = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

/**
 * One live copy of the night, shared by the sidebar, quick search and dashboard. Listens to
 * server-sent events while a shift runs and refreshes when the tab regains focus. If a
 * background refresh fails, the last good data stays up and `stale` is set.
 */
export const NightFeedProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, globalStatus, refreshSession } = useAuth();
  const userId = user?.id ?? null;
  const [data, setData] = useState<FeedData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [live, setLive] = useState<Feed['live']>('off');
  const [now, setNow] = useState(() => Date.now());
  const seqRef = useRef(0);
  const lastRef = useRef('');

  const reload = useCallback(async () => {
    const seq = ++seqRef.current;
    try {
      const [shiftRes, repoRes, prRes, scanRes] = await Promise.all([
        apiRequest<{ shifts: ShiftSummary[]; workers: WorkerRecord[] }>('/api/shifts'),
        apiRequest<{ repositories: unknown[] }>('/api/repositories'),
        apiRequest<{ pullRequests: PullRequestItem[] }>('/api/pull-requests'),
        apiRequest<{ prescan: { status: string } | null }>('/api/prescans/latest'),
      ]);
      const latest = shiftRes.shifts[0];
      const latestDetail = latest ? await apiRequest<ShiftDetail>(`/api/shifts/${latest.id}`) : null;
      if (seq !== seqRef.current) return;
      const next: FeedData = {
        shifts: shiftRes.shifts,
        workers: shiftRes.workers,
        prs: prRes.pullRequests,
        repoCount: repoRes.repositories.length,
        prescanStatus: scanRes.prescan?.status ?? null,
        latestDetail,
      };
      // Coming back to the tab refreshes everything. If nothing changed, nothing is redrawn.
      const text = JSON.stringify(next);
      if (text !== lastRef.current) {
        lastRef.current = text;
        setData(next);
        setNow(Date.now());
      }
      setError(null);
      setStale(false);
    } catch (err) {
      if (seq !== seqRef.current) return;
      setError(message(err, 'The dashboard could not be loaded.'));
      setStale(true);
    }
  }, []);

  // globalStatus changes when a shift starts, stops or finishes anywhere in the app.
  useEffect(() => {
    if (!userId) {
      seqRef.current += 1;
      lastRef.current = '';
      setData(null);
      setError(null);
      setStale(false);
      return undefined;
    }
    void reload();
    // The night runs on the server whether this page is open or not. Coming back (focus, a visible
    // tab, the network returning after sleep) catches up at once, and a slow poll covers the rest.
    const onFocus = () => void reload();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    const tick = window.setInterval(() => setNow(Date.now()), 15_000);
    const poll = window.setInterval(() => {
      if (document.visibilityState === 'visible') void reload();
    }, 30_000);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(tick);
      window.clearInterval(poll);
    };
  }, [userId, globalStatus, reload]);

  const latest = data?.shifts[0];
  const activeId = latest && isActive(latest) ? latest.id : null;

  useEffect(() => {
    if (!activeId) {
      setLive('off');
      return undefined;
    }
    let timer: number | undefined;
    let retry: number | undefined;
    let es: EventSource | null = null;
    let closed = false;
    // A single fix emits several events at once; fold them into one refresh.
    const queue = () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        void reload();
      }, 400);
    };
    const connect = () => {
      if (closed) return;
      es = new EventSource(`/api/shifts/${activeId}/stream`, { withCredentials: true });
      // Every (re)connection reloads: whatever happened while away is shown at once.
      es.onopen = () => {
        setLive('live');
        queue();
      };
      es.onerror = () => {
        setLive('reconnecting');
        // The browser retries by itself unless the server answered with an error (a restart,
        // a proxy): then it gives up for good, so start again a little later.
        if (es?.readyState === EventSource.CLOSED) {
          es.close();
          window.clearTimeout(retry);
          retry = window.setTimeout(connect, 5_000);
        }
      };
      for (const type of ['task_update', 'worker_update', 'timeline_event']) es.addEventListener(type, queue);
      es.addEventListener('shift_update', () => {
        queue();
        void refreshSession();
      });
    };
    connect();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      window.clearTimeout(retry);
      es?.close();
    };
  }, [activeId, reload, refreshSession]);

  const stopSafely = useCallback(
    async (shiftId: string) => {
      await apiRequest(`/api/shifts/${shiftId}/stop-safely`, { method: 'POST', body: '{}' });
      await Promise.all([reload(), refreshSession()]);
    },
    [reload, refreshSession],
  );

  const feed = useMemo(() => ({ data, error, stale, live, now, reload, stopSafely }), [data, error, stale, live, now, reload, stopSafely]);
  return <FeedContext.Provider value={feed}>{children}</FeedContext.Provider>;
};

export function useNightFeed(): Feed {
  const feed = useContext(FeedContext);
  if (!feed) throw new Error('useNightFeed must be used inside NightFeedProvider');
  return feed;
}

/** Detail for an earlier night. Finished nights don't change, so they are cached. */
export function useNightDetail(shiftId: string | null) {
  const cache = useRef(new Map<string, ShiftDetail>());
  const [result, setResult] = useState<{ id: string; detail?: ShiftDetail; error?: string } | null>(null);
  useEffect(() => {
    if (!shiftId) return undefined;
    const hit = cache.current.get(shiftId);
    if (hit) {
      setResult({ id: shiftId, detail: hit });
      return undefined;
    }
    let cancelled = false;
    apiRequest<ShiftDetail>(`/api/shifts/${shiftId}`)
      .then((detail) => {
        cache.current.set(shiftId, detail);
        if (!cancelled) setResult({ id: shiftId, detail });
      })
      .catch((err) => {
        if (!cancelled) setResult({ id: shiftId, error: message(err, 'That night could not be loaded.') });
      });
    return () => {
      cancelled = true;
    };
  }, [shiftId]);
  return result && result.id === shiftId ? result : null;
}
