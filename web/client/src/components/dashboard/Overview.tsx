import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp, CircleDollarSign, Tag, Timer, Wrench, type LucideIcon } from 'lucide-react';
import { Roll } from '../ui/Motion';
import { allBlocked, change, duration, fileName, isActive, money, nightSpan, pct, plural, shortDate, weekStats, type PullRequestItem, type ShiftSummary } from '../../lib/nightShift';

const MINI = 3;

/** The one number that matters in the morning, what to press, and the files behind it. */
export const WaitingCard: React.FC<{ shifts: ShiftSummary[]; readyPrs: PullRequestItem[]; active: boolean }> = ({ shifts, readyPrs, active }) => {
  const [all, setAll] = useState(false);
  const blocked = allBlocked(shifts);
  const total = blocked.length + readyPrs.length;
  const minis = blocked.length
    ? blocked.map((b) => ({ id: b.id, to: `/night-shifts/${b.shiftId}/tasks/${b.id}`, name: fileName(b.filePath), date: b.night, title: b.reason }))
    : readyPrs.map((p) => ({ id: p.id, to: `/pull-requests#${p.id}`, name: p.filePath ? fileName(p.filePath) : p.repoFullName, date: p.createdAt, title: p.title }));
  return (
    <section className="w w-wait" aria-labelledby="w-wait">
      <h2 id="w-wait">Waiting for you</h2>
      <p className="ov-big"><Roll value={total} /></p>
      <p className="ov-sub">
        {total === 0 ? (active ? 'Nothing yet. It’s safe to close this tab.' : 'You’re caught up.') : (
          <>{blocked.length > 0 && <b className="tag" data-tone="coral">{blocked.length} blocked</b>}{plural(readyPrs.length, 'fix', 'fixes')} ready to review</>
        )}
      </p>
      <div className="ov-actions">
        <Link to="/pull-requests" className={`btn ${readyPrs.length ? 'btn-primary' : 'btn-quiet'}`}>{readyPrs.length ? 'Start reviewing' : 'Pull requests'}</Link>
        {blocked.length > 0 ? <Link to={minis[0].to} className="btn btn-quiet">Unblock a file</Link> : <Link to="/reports" className="btn btn-quiet">Morning brief</Link>}
      </div>
      {minis.length > 0 && (
        <div className="tray">
          <div>
            <h3>{blocked.length ? 'Blocked' : 'Ready'} <span>{plural(minis.length, 'file')}</span></h3>
            {minis.length > MINI && <button type="button" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : 'Show all'}</button>}
          </div>
          <ul>
            {(all ? minis : minis.slice(0, MINI)).map((m) => (
              <li key={m.id}><Link to={m.to}><strong>{m.name}</strong><small>{shortDate(m.date)}</small><em>{m.title}</em></Link></li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
};

const Tile: React.FC<{ label: string; icon: LucideIcon; value: string; delta: number | null; good?: 'up' | 'down'; note: string }> = ({ label, icon: Icon, value, delta, good, note }) => (
  <li>
    <h3>{label}<Icon aria-hidden="true" /></h3>
    <p><Roll value={value} /></p>
    <small>
      {delta !== null && delta !== 0 && (
        <b className="tag" data-tone={good && (delta > 0) === (good === 'up') ? 'green' : undefined}>
          {delta > 0 ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />}
          <span className="sr-only">{delta > 0 ? 'Up' : 'Down'} </span>{Math.abs(delta)}%
        </b>
      )}
      <span>{note}</span>
    </small>
  </li>
);

/** This week in four numbers. Changes compare averages with the week before, so fewer nights isn't a drop. */
export const WeekTiles: React.FC<{ shifts: ShiftSummary[]; now: number }> = ({ shifts, now }) => {
  const { current: c, before: b } = weekStats(shifts, now);
  return (
    <section className="w w-tiles" aria-label="This week compared with last week">
      <ul>
        <Tile label="Fixes this week" icon={Wrench} value={String(c.fixes)} delta={change(c.fixesPerNight, b.fixesPerNight)} good="up" note={c.fixesPerNight === null ? 'So far' : `${c.fixesPerNight.toFixed(1)} a night`} />
        <Tile label="Spent this week" icon={CircleDollarSign} value={money(c.spent)} delta={change(c.spentPerNight, b.spentPerNight)} note={c.spentPerNight === null ? 'So far' : `${money(c.spentPerNight)} a night`} />
        <Tile label="Cost per fix" icon={Tag} value={c.costPerFix === null ? '–' : money(c.costPerFix)} delta={change(c.costPerFix, b.costPerFix)} good="down" note={b.costPerFix === null ? 'This week' : `was ${money(b.costPerFix)}`} />
        <Tile label="Time per file" icon={Timer} value={c.minutesPerFile === null ? '–' : `${Math.round(c.minutesPerFile)} min`} delta={change(c.minutesPerFile, b.minutesPerFile)} good="down" note={b.minutesPerFile === null ? 'This week' : `was ${Math.round(b.minutesPerFile)} min`} />
      </ul>
    </section>
  );
};

/** Each night as a stacked bar: fixed at the bottom, everything else hatched on top. Picking one shows that night. */
export const NightsCard: React.FC<{ shifts: ShiftSummary[]; selectedId: string; onSelect: (id: string) => void }> = ({ shifts, selectedId, onSelect }) => {
  const [table, setTable] = useState(false);
  const nights = shifts.slice(0, 7).reverse();
  const rest = (s: ShiftSummary) => s.taskCounts.needsYou + s.taskCounts.handled + s.taskCounts.skipped;
  const max = Math.ceil(Math.max(1, ...nights.map((s) => s.taskCounts.done + rest(s))) / 4) * 4;
  return (
    <section className="w w-nights" aria-labelledby="w-nights">
      <div className="w-head">
        <h2 id="w-nights">Fixes by night</h2>
        <button type="button" className="chip" aria-pressed={table} onClick={() => setTable((v) => !v)}>{table ? 'Chart' : 'Table'}</button>
      </div>
      <p className="w-note">Pick a night to see its files.</p>
      {table ? (
        <div className="nights-table">
          <table>
            <thead><tr><th scope="col">Night</th><th scope="col">Fixed</th><th scope="col">Needs you</th><th scope="col">Skipped</th><th scope="col">Spent</th></tr></thead>
            <tbody>
              {shifts.map((s) => (
                <tr key={s.id} aria-current={s.id === selectedId || undefined}>
                  <th scope="row"><button type="button" onClick={() => onSelect(s.id)}>{shortDate(s.startedAt)}</button>{s.isDryRun && ' dry run'}</th>
                  <td>{s.taskCounts.done}</td><td>{s.taskCounts.needsYou}</td><td>{s.taskCounts.skipped}</td><td>{money(s.budgetSpentUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="stack-box">
          <ul className="key"><li><i style={{ background: 'var(--color-fill)' }} />Fixed</li><li><i className="hatch" />Not fixed</li></ul>
          <div className="stack">
            {[0, 0.5, 1].map((t) => <span key={t} className="stack-line" style={{ bottom: `calc(1.5rem + (100% - 1.5rem) * ${t})` }}>{max * t}</span>)}
            {nights.map((s, i) => (
              <button
                key={s.id}
                type="button"
                aria-pressed={s.id === selectedId}
                aria-label={`${shortDate(s.startedAt)}, ${s.taskCounts.done} fixed, ${rest(s)} not fixed${s.isDryRun ? ', dry run' : ''}. Show this night`}
                title={`${shortDate(s.startedAt)}: ${s.taskCounts.done} fixed, ${rest(s)} not fixed${s.isDryRun ? ' (dry run)' : ''}`}
                onClick={() => onSelect(s.id)}
                style={{ '--n': i } as React.CSSProperties}
              >
                <span>
                  {rest(s) > 0 && <i className="hatch" style={{ height: `${(rest(s) / max) * 100}%` }} />}
                  <i style={{ height: `${(s.taskCounts.done / max) * 100}%` }} />
                </span>
                <small>{new Date(s.startedAt).toLocaleDateString([], { weekday: 'short' })}</small>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};

const Limit: React.FC<{ used: string; of: string; v: number; warn?: boolean }> = ({ used, of, v, warn }) => (
  <div className="limit">
    <p><b>{used}</b><span>of {of}</span><span>{warn ? 'Nearly used up' : `${v}%`}</span></p>
    <span className="hatch" aria-hidden="true"><i data-warn={warn || undefined} style={{ width: `${v}%` }} /></span>
  </div>
);

export const LimitsCard: React.FC<{ shift: ShiftSummary; now: number; children: React.ReactNode }> = ({ shift, now, children }) => {
  const { start, end } = nightSpan(shift);
  const spent = pct(shift.budgetSpentUsd, shift.config.budgetLimitUsd);
  const ran = Math.max(0, (isActive(shift) ? now : end) - start);
  const window_ = Date.parse(shift.endsAt) - start;
  return (
    <section className="w w-limits" aria-labelledby="w-limits">
      <h2 id="w-limits">Budget and time</h2>
      <Limit used={money(shift.budgetSpentUsd)} of={money(shift.config.budgetLimitUsd)} v={spent} warn={spent >= 90} />
      <Limit used={duration(ran)} of={duration(window_)} v={pct(ran, window_)} />
      {children}
    </section>
  );
};
