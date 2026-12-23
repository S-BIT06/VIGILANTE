import React from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { duration, isActive, money, moonPath, moonPhase, nightSpan, shortDate } from '../../lib/nightShift';
import { useNightFeed } from '../../lib/NightFeed';

const R = 62;

/** Tonight at a glance: the real moon phase, ringed by how far through the shift we are. */
export const MoonRing: React.FC<{ phase: number; progress: number}> = ({ phase, progress }) => {
  const angle = progress * 2 * Math.PI - Math.PI / 2;
  const len = 2 * Math.PI * R;
  return (
    <svg viewBox="-72 -72 144 144" aria-hidden="true">
      <circle r={R} fill="none" stroke="var(--color-line-hi)" strokeWidth="1.25" />
      <circle r={R} fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray={`${progress * len} ${len}`} transform="rotate(-90)" />
      <circle r="50" fill="#14130f" />
      <g transform="rotate(-18)">
        <circle r="36" fill="#454238" />
        <path d={moonPath(phase, 36)} style={{ fill: 'var(--moon)' }} />
      </g>
      <circle cx={R * Math.cos(angle)} cy={R * Math.sin(angle)} r="4.5" fill="currentColor" />
    </svg>
  );
};

export const MoonCard: React.FC = () => {
  const { data, now } = useNightFeed();
  if (!data) return null;
  const shift = data.shifts[0];
  if (!shift) {
    return (
      <Link to={data.repoCount ? '/night-shifts/new' : '/setup'} className="moon-card">
        <header>
          <div>
            <h2>Tonight’s moon</h2>
            <p>No shifts yet</p>
          </div>
          <ChevronRight aria-hidden="true" />
        </header>
        <MoonRing phase={moonPhase(now)} progress={0} />
      </Link>
    );
  }
  const active = isActive(shift);
  const { start, end } = nightSpan(shift);
  return (
    <Link to={`/night-shifts/${shift.id}`} className="moon-card">
      <header>
        <div>
          <h2>{active ? 'On shift now' : 'Latest shift'}</h2>
          <p>{active ? shift.repoFullName.split('/').pop() : shortDate(shift.startedAt)}</p>
        </div>
        <ChevronRight aria-hidden="true" />
      </header>
      <MoonRing phase={moonPhase(active ? now : end)} progress={active ? Math.min(1, Math.max(0, (now - start) / (end - start))) : 1} />
      <dl>
        <div>
          <dt>{active ? 'Time left' : 'Worked'}</dt>
          <dd>{duration(active ? end - now : end - start)}</dd>
        </div>
        <div>
          <dt>Spent</dt>
          <dd>{money(shift.budgetSpentUsd)}</dd>
        </div>
      </dl>
    </Link>
  );
};
