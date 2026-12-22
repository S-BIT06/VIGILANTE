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
      <p className="font-mono-tabular text-xs text-[#9A968E]">
        No trace checkpoints recorded yet.
      </p>
    );
  }

  return (
    <ol className="relative ml-3 border-l border-[#3F3421] pl-6">
      {nodes.map((node, idx) => {
        const passed = node.status === 'passed';
        const failed = node.status === 'failed';
        return (
          <li key={idx} className="mb-5 last:mb-0">
            <span
              className="absolute -left-[9px] flex h-4 w-4 items-center justify-center rounded-full border bg-[#000000]"
              style={{
                borderColor: passed ? '#34D399' : failed ? '#E05A5A' : '#D4A24C',
              }}
            >
              {passed ? (
                <Check className="h-2.5 w-2.5 text-[#34D399]" />
              ) : failed ? (
                <XCircle className="h-2.5 w-2.5 text-[#E05A5A]" />
              ) : (
                <CircleDot className="h-2.5 w-2.5 text-[#F5A642]" />
              )}
            </span>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono-tabular text-xs font-semibold text-[#F5F2EB]">
                {node.step}
              </span>
              <span className="font-mono-tabular text-[11px] text-[#8F703B]">
                {new Date(node.at).toLocaleTimeString()}
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[#9A968E]">{node.detail}</p>
          </li>
        );
      })}
    </ol>
  );
};
