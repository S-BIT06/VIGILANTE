import React from 'react';
import { AlertTriangle, Inbox, Loader2 } from 'lucide-react';

interface StatePanelProps {
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  empty?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: React.ReactNode;
  loadingLabel?: string;
  children?: React.ReactNode;
}

/**
 * Guarantees every screen exposes accessible Loading, Empty, Error, and Success states.
 */
export const StatePanel: React.FC<StatePanelProps> = ({
  loading,
  error,
  onRetry,
  empty,
  emptyTitle = 'Nothing here yet',
  emptyDescription,
  emptyAction,
  loadingLabel = 'Loading',
  children,
}) => {
  if (loading) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="card flex flex-col items-center justify-center gap-3 p-10 text-center"
      >
        <Loader2 className="h-6 w-6 animate-spin text-brand-hi" />
        <p className="text-xs text-mute">
          {loadingLabel}
        </p>
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="card border-bad/50 p-6 sm:p-8"
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-bad" />
            <div>
              <h2 className="text-sm font-semibold text-ink">
                Unable to load this view
              </h2>
              <p className="mt-1 text-sm text-mute">{error}</p>
            </div>
          </div>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="btn btn-quiet shrink-0"
            >
              Try again
            </button>
          )}
        </div>
      </div>
    );
  }

  if (empty) {
    return (
      <div className="card flex flex-col items-center justify-center gap-3 p-10 text-center">
        <div className="flex h-11 w-11 items-center justify-center border border-line-hi bg-well rounded-xl">
          <Inbox className="h-5 w-5 text-brand-hi" />
        </div>
        <h2 className="text-base font-semibold text-ink">
          {emptyTitle}
        </h2>
        {emptyDescription && (
          <p className="max-w-lg text-sm leading-relaxed text-mute">{emptyDescription}</p>
        )}
        {emptyAction && <div className="mt-2">{emptyAction}</div>}
      </div>
    );
  }

  return <>{children}</>;
};
