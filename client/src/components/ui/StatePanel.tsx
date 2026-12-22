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
  loadingLabel = 'Synchronizing telemetry…',
  children,
}) => {
  if (loading) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="hud-panel chamfer-box flex flex-col items-center justify-center gap-3 p-10 text-center"
      >
        <Loader2 className="h-6 w-6 animate-spin text-[#D4A24C]" />
        <p className="font-mono-tabular text-xs uppercase tracking-[0.18em] text-[#9A968E]">
          {loadingLabel}
        </p>
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="hud-panel chamfer-box border-[#E05A5A]/50 p-6 sm:p-8"
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#E05A5A]" />
            <div>
              <h2 className="font-heading text-sm font-semibold uppercase tracking-[0.12em] text-[#F5F2EB]">
                Unable to load this view
              </h2>
              <p className="mt-1 text-sm text-[#9A968E]">{error}</p>
            </div>
          </div>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="chamfer-sm obsidian-btn shrink-0 px-4 py-2 text-xs font-mono-tabular uppercase tracking-[0.14em]"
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
      <div className="hud-panel chamfer-box flex flex-col items-center justify-center gap-3 p-10 text-center">
        <div className="flex h-11 w-11 items-center justify-center border border-[#3F3421] bg-[#09090B]">
          <Inbox className="h-5 w-5 text-[#D4A24C]" />
        </div>
        <h2 className="font-heading text-base font-semibold tracking-wide text-[#F5F2EB]">
          {emptyTitle}
        </h2>
        {emptyDescription && (
          <p className="max-w-lg text-sm leading-relaxed text-[#9A968E]">{emptyDescription}</p>
        )}
        {emptyAction && <div className="mt-2">{emptyAction}</div>}
      </div>
    );
  }

  return <>{children}</>;
};
