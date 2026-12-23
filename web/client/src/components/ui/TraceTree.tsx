import React from 'react';
import { Check, CircleDot, XCircle } from 'lucide-react';

export interface TraceNode {
  step: string;
  status: string;
  detail: string;
  at: string;
}

export const TraceTree: React.FC<{ nodes: TraceNode[] }> = ({ nodes }) => {
  if (!nodes || nodes.length === 0) {
    return (
      <p className="text-xs text-mute">
        No trace checkpoints recorded yet.
      </p>
    );
  }

  return (
    <ol className="relative ml-3 border-l border-line-hi pl-6">
      {nodes.map((node, idx) => {
        const passed = node.status === 'passed';
        const failed = node.status === 'failed';
        return (
          <li key={idx} className="mb-5 last:mb-0">
            <span
              className="absolute -left-[9px] flex h-4 w-4 items-center justify-center rounded-full border bg-well"
              style={{
                borderColor: passed ? 'var(--color-good)' : failed ? 'var(--color-bad)' : 'var(--color-brand)',
              }}
            >
              {passed ? (
                <Check className="h-2.5 w-2.5 text-good" />
              ) : failed ? (
                <XCircle className="h-2.5 w-2.5 text-bad" />
              ) : (
                <CircleDot className="h-2.5 w-2.5 text-warn" />
              )}
            </span>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-ink">
                {node.step}
              </span>
              <span className="text-xs text-mute">
                {new Date(node.at).toLocaleTimeString()}
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-mute">{node.detail}</p>
          </li>
        );
      })}
    </ol>
  );
};
