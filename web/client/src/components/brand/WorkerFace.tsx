import React from 'react';

/** Omega checks (watchful, round eyes). Tirion fixes (focused, half-closed eyes). */
export const WorkerFace: React.FC<{ who: 'omega' | 'tirion'; size?: number }> = ({ who, size = 44 }) => {
  const omega = who === 'omega';
  const ink = omega ? '#221e18' : '#050606';
  return (
    <svg width={size} height={size} viewBox="0 0 44 44" className="shrink-0" aria-hidden="true">
      <circle cx="22" cy="22" r="22" style={{ fill: omega ? 'var(--owl)' : 'var(--color-coral)' }} />
      <path d="M9 9C15 9 20 12 22 17C24 12 29 9 35 9V25A13 13 0 0 1 9 25Z" fill={ink} />
      {[15.5, 28.5].map((x) => (
        <g key={x}>
          <circle cx={x} cy="23" r="5.25" fill="#fff" />
          <circle cx={x} cy={omega ? 23 : 24} r="2.25" fill={ink} />
          {!omega && <path d={`M${x - 5.5} 17H${x + 5.5}V22H${x - 5.5}Z`} fill={ink} />}
        </g>
      ))}
      <path d="M20 28H24L22 32Z" style={{ fill: omega ? 'var(--beak)' : '#ffffff' }} />
    </svg>
  );
};
