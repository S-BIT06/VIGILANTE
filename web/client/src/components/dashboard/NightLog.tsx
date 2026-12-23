import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Clock3, Hand, Minus, TriangleAlert, Wrench, type LucideIcon } from 'lucide-react';
import { clock, duration, hourTicks, isActive, nightBars, nightSpan, plural, type BarKind, type NightBar, type ShiftSummary, type ShiftTask } from '../../lib/nightShift';
import { ruleMeaning } from '../../lib/rules';
import '../../styles/dashboard.css';

/** In the order a reader needs them: what is waiting, what is happening, then what is over. */
const KINDS: Array<{ kind: BarKind; label: string; color: string; icon: LucideIcon }> = [
  { kind: 'needs_you', label: 'Needs you', color: 'var(--color-coral)', icon: TriangleAlert },
  { kind: 'working', label: 'In progress', color: 'var(--color-info)', icon: Wrench },
  { kind: 'fixed', label: 'Fixed', color: 'var(--color-fill)', icon: Check },
  { kind: 'handled', label: 'Handled by you', color: 'var(--color-handled)', icon: Hand },
  { kind: 'skipped', label: 'Skipped', color: 'var(--color-skipped)', icon: Minus },
  { kind: 'queued', label: 'Queued, estimated', color: 'var(--color-hatch-a)', icon: Clock3 },
];
const rank = (kind: BarKind) => KINDS.findIndex((k) => k.kind === kind);
const SHORT = 10;

const times = (b: NightBar) =>
  b.kind === 'queued' ? `expected around ${clock(b.start)}` : `${clock(b.start)} to ${clock(b.end)}, ${duration(b.end - b.start)}`;

/** The night as one strip, to scale, over a list that says what happened to each file. Pointing at either lights up the other. */
export const NightLog: React.FC<{ shift: Pick<ShiftSummary, 'id' | 'status' | 'startedAt' | 'endsAt' | 'completedAt'>; tasks: ShiftTask[]; now: number; full?: boolean }> = ({ shift, tasks, now, full = false }) => {
  const [hotId, setHotId] = useState<string | null>(null);
  const [all, setAll] = useState(full);
  const bars = nightBars(shift, tasks, now);
  const active = isActive(shift);
  const { start, end } = nightSpan(shift);
  const at = (t: number) => ((Math.min(end, Math.max(start, t)) - start) / (end - start)) * 100;
  const href = (id: string) => `/night-shifts/${shift.id}/tasks/${id}`;

  if (bars.length === 0) return <p className="w-empty">{active ? 'Choosing the first file.' : 'No files were worked on this night.'}</p>;

  const hot = bars.find((b) => b.id === hotId);
  const rows = [...bars].sort((a, b) => rank(a.kind) - rank(b.kind) || a.start - b.start);
  const light = (id: string) => ({ onPointerEnter: () => setHotId(id), onPointerLeave: () => setHotId(null) });
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const note = (b: NightBar) => {
    const t = byId.get(b.id);
    if (b.kind === 'needs_you' && t?.failureReason) return t.failureReason;
    const plain = t ? ruleMeaning(t.sonarRule) : b.message;
    return plain === t?.sonarRule ? b.message : plain;
  };
  const left = tasks.length - bars.length;

  return (
    <div className="log">
      <div className="log-strip">
        <p>{hot ? <><strong>{hot.label}</strong> {times(hot)}</> : `${clock(start)} to ${clock(end)}, ${duration(end - start)}`}</p>
        <div className="log-track" data-hot={hot ? true : undefined}>
          {bars.map((b, i) => (
            <Link
              key={b.id}
              to={href(b.id)}
              tabIndex={-1}
              aria-hidden="true"
              className={b.kind === 'queued' ? 'hatch' : undefined}
              data-on={b.id === hotId || undefined}
              style={{ left: `${at(b.start)}%`, width: `max(6px, calc(${at(b.end) - at(b.start)}% - 3px))`, backgroundColor: KINDS[rank(b.kind)].color, '--n': i } as React.CSSProperties}
              {...light(b.id)}
            />
          ))}
          {active && <i className="log-now" style={{ left: `${at(now)}%` }} />}
        </div>
        <div className="log-ticks" aria-hidden="true">
          {hourTicks(start, end, 6).map((t) => (
            <span key={t} data-edge={at(t) < 4 ? 'start' : at(t) > 94 ? 'end' : undefined} style={{ left: `${at(t)}%` }}>{new Date(t).toLocaleTimeString([], { hour: 'numeric' })}</span>
          ))}
        </div>
      </div>
      <ul className="key">
        {KINDS.map((k) => ({ ...k, n: bars.filter((b) => b.kind === k.kind).length })).filter((k) => k.n > 0).map((k) => (
          <li key={k.kind}><i style={{ background: k.color }} />{k.label} <b>{k.n}</b></li>
        ))}
      </ul>
      <ul className="log-rows">
        {(all || rows.length <= SHORT + 2 ? rows : rows.slice(0, SHORT)).map((b) => {
          const { icon: Icon, label } = KINDS[rank(b.kind)];
          return (
            <li key={b.id}>
              <Link to={href(b.id)} data-kind={b.kind} data-on={b.id === hotId || undefined} onFocus={() => setHotId(b.id)} onBlur={() => setHotId(null)} {...light(b.id)}>
                <span className="log-mark"><Icon aria-hidden="true" /><span className="sr-only">{label}: </span></span>
                <span className="log-what"><strong>{b.label}</strong><small title={b.message}>{note(b)}</small></span>
                <span className="log-when">{b.kind === 'queued' ? `~${clock(b.start)}` : duration(b.end - b.start)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      {left > 0 && <p className="w-note">{plural(left, 'more file')} in the queue{active ? ', which may not fit tonight.' : ' when the night ended.'}</p>}
      {!full && rows.length > SHORT + 2 && <button type="button" className="chip self-start" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length} files`}</button>}
    </div>
  );
};
