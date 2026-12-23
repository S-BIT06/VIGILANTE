import React, { useState } from 'react';
import { CircleStop } from 'lucide-react';
import { useNightFeed } from '../../lib/NightFeed';
import type { ShiftSummary } from '../../lib/nightShift';

/** Labelled stop control, the same on the dashboard and the night's own page. */
export const StopSafely: React.FC<{ shift: Pick<ShiftSummary, 'id' | 'status'>; onStopped?: () => void }> = ({ shift, onStopped }) => {
  const { stopSafely } = useNightFeed();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stop = async () => {
    setBusy(true);
    setError(null);
    try {
      await stopSafely(shift.id);
      onStopped?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The shift could not be stopped. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const stopping = busy || shift.status === 'pausing';
  return (
    <span className="relative">
      <button type="button" className="btn btn-stop" disabled={stopping} onClick={stop} title="Finishes the current step first. Nothing already fixed is lost.">
        <CircleStop className="h-4 w-4" aria-hidden="true" />
        {stopping ? 'Stopping' : 'Stop safely'}
      </button>
      {error && <span role="alert" className="absolute right-0 top-full z-10 mt-2 w-64 rounded-xl bg-raise p-3 text-xs text-bad">{error}</span>}
    </span>
  );
};
