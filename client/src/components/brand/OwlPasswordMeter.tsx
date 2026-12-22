import React, { useMemo } from 'react';
import { OwlSvgLogo } from './OwlSvgLogo';
import { evaluatePasswordStrength } from '../../lib/passwordStrength';

interface OwlPasswordMeterProps {
  password: string;
  userInputs?: string[];
}

/**
 * Displays the supplied Vigilante owl SVG surrounded by a circular progress ring.
 * Both the ring and the clipped interior of the owl fill synchronously as the
 * password strength increases (Weak = red 1/3, Not bad = amber 2/3, Strong = gold 3/3).
 * Never logs or transmits the password.
 */
export const OwlPasswordMeter: React.FC<OwlPasswordMeterProps> = ({
  password,
  userInputs = [],
}) => {
  const reducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const strength = useMemo(
    () => evaluatePasswordStrength(password, userInputs),
    [password, userInputs],
  );

  const size = 168;
  const strokeWidth = 5;
  const radius = (size - strokeWidth * 2) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - strength.progress);

  return (
    <div
      className="hud-card chamfer-sm flex flex-col items-center gap-3 p-4 sm:flex-row sm:items-center sm:gap-5"
      aria-live="polite"
    >
      <div className="relative flex h-[168px] w-[168px] shrink-0 items-center justify-center">
        {/* Outer circular strength meter */}
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="absolute inset-0 -rotate-90"
          aria-hidden="true"
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="#22201C"
            strokeWidth={strokeWidth}
          />
          <circle
            data-testid="password-ring-progress"
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={strength.color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            style={{
              transition: reducedMotion
                ? 'none'
                : 'stroke-dashoffset 320ms cubic-bezier(0.22, 1, 0.36, 1), stroke 260ms ease',
            }}
          />
        </svg>

        {/* Inner Owl SVG clipped to logo outline */}
        <div className="relative z-10 flex items-center justify-center p-4">
          <OwlSvgLogo
            className="h-28 w-28"
            fillProgress={strength.progress}
            fillColor={strength.color}
            animateFill={!reducedMotion}
            baseOpacity={strength.level === 'empty' ? 0.45 : 0.95}
          />
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-1.5 text-center sm:text-left">
        <div className="flex items-center justify-center gap-2 sm:justify-start">
          <span className="text-[11px] font-mono-tabular uppercase tracking-[0.2em] text-[#8F703B]">
            Strength
          </span>
          <span
            data-testid="password-strength-label"
            className="text-xs font-mono-tabular font-semibold uppercase tracking-[0.14em]"
            style={{ color: strength.level === 'empty' ? '#9A968E' : strength.color }}
          >
            {strength.label}
          </span>
        </div>

        {/* Minimal 3-segment calibration bar */}
        <div className="flex gap-1.5" aria-hidden="true">
          {[1 / 3, 2 / 3, 1].map((threshold, idx) => {
            const active = strength.progress >= threshold - 0.01;
            return (
              <span
                key={idx}
                className="h-1 flex-1 transition-colors duration-200"
                style={{
                  backgroundColor: active ? strength.color : '#22201C',
                }}
              />
            );
          })}
        </div>

        <p className="text-xs leading-relaxed text-[#9A968E]">{strength.tip}</p>
      </div>
    </div>
  );
};
