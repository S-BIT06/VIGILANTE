import React, { useState } from 'react';
import { apiRequest } from '../../lib/api';

const TOUR_STEPS = [
  {
    title: 'Connect a repository',
    body: 'In Setup, give your GitHub and SonarQube Cloud tokens, the fork to work on, and the model key. You can change them any time under Repositories.',
  },
  {
    title: 'Run a pre-scan',
    body: 'It checks your access and tests, and counts the issues that are safe to fix. Nothing is changed.',
  },
  {
    title: 'Start the shift and close your laptop',
    body: 'The work runs on the server. Tirion fixes one file at a time, Omega checks each fix, and they stop after two tries.',
  },
  {
    title: 'Review in the morning',
    body: 'The dashboard starts with whatever needs you. Read each change, then merge it yourself on GitHub.',
  },
];

export const GuidedTourOverlay: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [stepIdx, setStepIdx] = useState(0);
  const current = TOUR_STEPS[stepIdx];

  const completeAndClose = async () => {
    try {
      await apiRequest('/api/settings/tour-complete', { method: 'POST', body: '{}' });
    } catch {
      // Ignore transient network failures when closing tour
    }
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Guided tour"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
    >
      <div className="card w-full max-w-lg border-brand p-6 sm:p-8">
        <div className="flex items-center justify-between">
          <span className="text-xs text-brand-hi">
            Step {stepIdx + 1} of {TOUR_STEPS.length}
          </span>
          <button
            type="button"
            onClick={completeAndClose}
            className="text-xs text-mute hover:text-ink"
          >
            Skip tour
          </button>
        </div>

        <h2 className="mt-4 text-lg text-ink">
          {current.title}
        </h2>
        <p className="mt-3 text-sm leading-relaxed text-mute">{current.body}</p>

        <div className="mt-6 flex items-center justify-between">
          <button
            type="button"
            disabled={stepIdx === 0}
            onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
            className="btn btn-quiet disabled:opacity-35"
          >
            Previous
          </button>
          {stepIdx < TOUR_STEPS.length - 1 ? (
            <button
              type="button"
              onClick={() => setStepIdx((i) => i + 1)}
              className="btn btn-primary"
            >
              Next
            </button>
          ) : (
            <button
              type="button"
              onClick={completeAndClose}
              className="btn btn-primary"
            >
              Finish tour
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
