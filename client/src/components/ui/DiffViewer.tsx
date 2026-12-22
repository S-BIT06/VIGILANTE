import React, { useMemo, useState } from 'react';

interface DiffViewerProps {
  diffText: string;
  filePath: string;
}

interface ParsedLine {
  type: 'header' | 'hunk' | 'add' | 'del' | 'context';
  text: string;
  oldNum: number | null;
  newNum: number | null;
}

function parseUnifiedDiff(diffText: string): ParsedLine[] {
  const lines = diffText.split(/\r?\n/);
  const out: ParsedLine[] = [];
  let oldLine = 0;
  let newLine = 0;

  for (const line of lines) {
    if (line.startsWith('---') || line.startsWith('+++') || line.startsWith('Index:') || line.startsWith('===')) {
      out.push({ type: 'header', text: line, oldNum: null, newNum: null });
      continue;
    }
    const hunkMatch = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[2]);
      out.push({ type: 'hunk', text: line, oldNum: null, newNum: null });
      continue;
    }
    if (line.startsWith('+')) {
      out.push({ type: 'add', text: line.slice(1), oldNum: null, newNum: newLine++ });
    } else if (line.startsWith('-')) {
      out.push({ type: 'del', text: line.slice(1), oldNum: oldLine++, newNum: null });
    } else {
      out.push({
        type: 'context',
        text: line.startsWith(' ') ? line.slice(1) : line,
        oldNum: oldLine > 0 ? oldLine++ : null,
        newNum: newLine > 0 ? newLine++ : null,
      });
    }
  }
  return out;
}

export const DiffViewer: React.FC<DiffViewerProps> = ({ diffText, filePath }) => {
  const [mode, setMode] = useState<'unified' | 'split'>('unified');
  const parsed = useMemo(() => parseUnifiedDiff(diffText || ''), [diffText]);

  if (!diffText) {
    return (
      <div className="hud-card p-4 font-mono-tabular text-xs text-[#9A968E]">
        No patch generated for {filePath}.
      </div>
    );
  }

  return (
    <div className="hud-card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#22201C] bg-[#09090B] px-4 py-2.5">
        <span className="font-mono-tabular text-xs text-[#F5F2EB]">{filePath}</span>
        <div className="flex items-center gap-1" role="group" aria-label="Diff view mode">
          <button
            type="button"
            onClick={() => setMode('unified')}
            aria-pressed={mode === 'unified'}
            className={`px-2.5 py-1 font-mono-tabular text-[11px] uppercase tracking-wider ${
              mode === 'unified'
                ? 'border border-[#D4A24C] bg-[#D4A24C]/15 text-[#FFD07B]'
                : 'border border-[#22201C] text-[#9A968E] hover:text-[#F5F2EB]'
            }`}
          >
            Unified
          </button>
          <button
            type="button"
            onClick={() => setMode('split')}
            aria-pressed={mode === 'split'}
            className={`px-2.5 py-1 font-mono-tabular text-[11px] uppercase tracking-wider ${
              mode === 'split'
                ? 'border border-[#D4A24C] bg-[#D4A24C]/15 text-[#FFD07B]'
                : 'border border-[#22201C] text-[#9A968E] hover:text-[#F5F2EB]'
            }`}
          >
            Side-by-side
          </button>
        </div>
      </div>

      {mode === 'unified' ? (
        <div className="overflow-x-auto font-mono-tabular text-xs leading-6">
          {parsed.map((line, i) => {
            const bg =
              line.type === 'add'
                ? 'bg-[#34D399]/10 text-[#34D399]'
                : line.type === 'del'
                ? 'bg-[#E05A5A]/10 text-[#E05A5A]'
                : line.type === 'hunk'
                ? 'bg-[#111113] text-[#8F703B]'
                : line.type === 'header'
                ? 'text-[#8F703B]'
                : 'text-[#F5F2EB]/90';
            const sign = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
            return (
              <div key={i} className={`flex whitespace-pre px-3 ${bg}`}>
                <span className="w-10 shrink-0 select-none text-right pr-2 text-[#9A968E]/50">
                  {line.oldNum ?? ''}
                </span>
                <span className="w-10 shrink-0 select-none text-right pr-3 text-[#9A968E]/50">
                  {line.newNum ?? ''}
                </span>
                <span className="w-4 shrink-0 select-none">{sign}</span>
                <span>{line.text}</span>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="grid grid-cols-1 overflow-x-auto font-mono-tabular text-xs leading-6 md:grid-cols-2">
          <div className="border-b border-[#22201C] md:border-b-0 md:border-r">
            {parsed
              .filter((l) => l.type !== 'add')
              .map((line, i) => (
                <div
                  key={i}
                  className={`flex whitespace-pre px-3 ${
                    line.type === 'del'
                      ? 'bg-[#E05A5A]/10 text-[#E05A5A]'
                      : line.type === 'hunk'
                      ? 'bg-[#111113] text-[#8F703B]'
                      : 'text-[#9A968E]'
                  }`}
                >
                  <span className="w-10 shrink-0 select-none pr-3 text-right opacity-50">
                    {line.oldNum ?? ''}
                  </span>
                  <span>{line.text}</span>
                </div>
              ))}
          </div>
          <div>
            {parsed
              .filter((l) => l.type !== 'del')
              .map((line, i) => (
                <div
                  key={i}
                  className={`flex whitespace-pre px-3 ${
                    line.type === 'add'
                      ? 'bg-[#34D399]/10 text-[#34D399]'
                      : line.type === 'hunk'
                      ? 'bg-[#111113] text-[#8F703B]'
                      : 'text-[#F5F2EB]/90'
                  }`}
                >
                  <span className="w-10 shrink-0 select-none pr-3 text-right opacity-50">
                    {line.newNum ?? ''}
                  </span>
                  <span>{line.text}</span>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
};
