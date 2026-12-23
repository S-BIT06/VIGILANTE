import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Roll } from '../ui/Motion';
import { useWidth } from '../../lib/useWidth';
import { money, plural, shortDate, totals, type PullRequestItem, type ShiftSummary } from '../../lib/nightShift';

const day = (at: string) => new Date(at).toLocaleDateString([], { weekday: 'short' });

/** Smooth path through points without overshooting: control points sit level with each point. */
const curve = (pts: Array<{ x: number; y: number }>) =>
  pts.map((p, i) => {
    if (!i) return `M${p.x} ${p.y}`;
    const q = pts[i - 1];
    const mid = (q.x + p.x) / 2;
    return `C${mid} ${q.y} ${mid} ${p.y} ${p.x} ${p.y}`;
  }).join('');

export const SpendCard: React.FC<{ shifts: ShiftSummary[] }> = ({ shifts }) => {
  const [ref, width] = useWidth<HTMLDivElement>(320);
  const nights = shifts.slice(0, 7).reverse();
  const [hover, setHover] = useState<number | null>(null);
  const top = Math.max(0.01, ...nights.map((s) => s.budgetSpentUsd));
  const step = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 25, 50, 100, 250].find((n) => n * 2 >= top) ?? top / 2;
  const max = step * 2;
  const H = 150;
  const left = 42;
  const base = H - 24;
  const pts = nights.map((s, i) => ({
    x: nights.length > 1 ? left + 10 + (i * (width - left - 26)) / (nights.length - 1) : (left + width) / 2,
    y: base - (s.budgetSpentUsd / max) * (base - 34),
  }));
  const at = hover ?? nights.reduce((best, s, i) => (s.budgetSpentUsd > nights[best].budgetSpentUsd ? i : best), 0);
  const line = curve(pts);
  const last = pts[pts.length - 1];
  return (
    <section className="w" aria-labelledby="w-spend">
      <div className="w-head">
        <h2 id="w-spend">Spend by night</h2>
        <span className="w-note">Last {plural(nights.length, 'night')}</span>
      </div>
      <div
        ref={ref}
        className="spend"
        role="img"
        aria-label={nights.map((s) => `${shortDate(s.startedAt)} ${money(s.budgetSpentUsd)}`).join(', ')}
        onPointerMove={(e) => {
          const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
          setHover(pts.reduce((best, p, i) => (Math.abs(p.x - px) < Math.abs(pts[best].x - px) ? i : best), 0));
        }}
        onPointerLeave={() => setHover(null)}
      >
        <svg width={width} height={H} aria-hidden="true">
          {[0, step, max].map((v) => {
            const y = base - (v / max) * (base - 34);
            return <text key={v} x="0" y={y + 4} className="axis">{v === 0 ? '$0' : `$${v < 1 || v % 1 ? v.toFixed(2) : v}`}</text>;
          })}
          {pts.length > 1 && <path d={`${line}L${last.x} ${base}L${pts[0].x} ${base}Z`} fill="var(--color-raise)" />}
          <path d={line} fill="none" stroke="var(--color-fill)" strokeWidth="2" strokeDasharray="5 4" />
          {pts.map((p, i) => (
            <g key={nights[i].id}>
              {i !== at && <circle cx={p.x} cy={p.y} r="2.5" fill="var(--color-ink)" />}
              <text x={p.x} y={H - 4} textAnchor="middle" className="axis" style={i === at ? { fill: 'var(--color-ink)' } : undefined}>{day(nights[i].startedAt)}</text>
            </g>
          ))}
          <line x1={pts[at].x} x2={pts[at].x} y1={Math.max(26, pts[at].y - 26)} y2={pts[at].y} stroke="var(--color-ink)" />
          <circle cx={pts[at].x} cy={pts[at].y} r="4" fill="var(--color-ink)" stroke="var(--color-panel)" strokeWidth="2" />
        </svg>
        <span className="flag" style={{ left: Math.min(Math.max(pts[at].x, left + 12), width - 26), top: Math.max(0, pts[at].y - 52), transform: 'translateX(-50%)' }}>
          {money(nights[at].budgetSpentUsd)}
        </span>
      </div>
    </section>
  );
};

export const PullRequestCard: React.FC<{ prs: PullRequestItem[] }> = ({ prs }) => {
  const counts = totals([], prs).prs;
  const parts = [
    { key: 'merged', label: 'Merged', n: counts.merged, color: 'var(--mark)', text: 'var(--on-mark)' },
    { key: 'ready', label: 'Waiting', n: counts.ready, color: 'var(--color-coral)', text: 'var(--on-coral)' },
    { key: 'closed', label: 'Closed', n: counts.closed, color: 'var(--color-lift-hi)', text: 'var(--color-ink)' },
  ].filter((p) => p.n > 0);
  return (
    <section className="w w-prs" aria-labelledby="w-prs">
      <div className="w-head">
        <h2 id="w-prs">All pull requests</h2>
        <Link to="/pull-requests?show=all" className="chip">View</Link>
      </div>
      {parts.length === 0 ? (
        <p className="w-empty">None yet. Each fix that passes its checks opens one here.</p>
      ) : (
        <>
          <div className="plates">
            {parts.map((p) => (
              <Link key={p.key} to={`/pull-requests?show=${p.key}`} aria-label={`${p.label}, ${p.n}`} style={{ flex: `${p.n} 1 0`, background: p.color, color: p.text }}>{p.n}</Link>
            ))}
          </div>
          <ul className="key" aria-hidden="true">
            {parts.map((p) => <li key={p.key}><i style={{ background: p.color }} />{p.label}</li>)}
          </ul>
        </>
      )}
    </section>
  );
};

const TICKS = 27;

export const PassRateCard: React.FC<{ shifts: ShiftSummary[] }> = ({ shifts }) => {
  const { passRate, fixed, attempted } = totals(shifts, []);
  const lit = Math.round(((passRate ?? 0) / 100) * TICKS);
  return (
    <section className="w" aria-labelledby="w-rate">
      <div className="w-head">
        <h2 id="w-rate">Pass rate</h2>
        <span className="w-note">All nights</span>
      </div>
      {passRate === null ? (
        <p className="w-empty">Shows how many fixes pass their tests and quality gate, once a real shift has run.</p>
      ) : (
        <>
        <div className="gauge">
          <svg viewBox="0 0 240 128" aria-hidden="true">
            {Array.from({ length: TICKS }, (_, i) => (
              <rect
                key={i}
                x="8" y="114" width="31" height="7.5" rx="3.75"
                fill={i < lit ? 'var(--color-fill)' : 'var(--color-lift)'}
                transform={`rotate(${(i * 180) / (TICKS - 1)} 120 117.75)`}
                style={{ animationDelay: `${i * 14}ms` }}
              />
            ))}
          </svg>
          <p><span className="big"><Roll value={passRate} /></span> <small>%</small></p>
        </div>
        <p className="w-note mt-2 text-center">{fixed} of {attempted} files, not counting skipped</p>
        </>
      )}
    </section>
  );
};
