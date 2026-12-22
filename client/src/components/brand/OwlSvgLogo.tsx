import React, { useId } from 'react';

interface OwlSvgLogoProps {
  className?: string;
  /** Fill progress from 0 to 1 for the password strength meter clip-fill */
  fillProgress?: number;
  /** Active fill color (crimson / amber / gold) */
  fillColor?: string;
  /** Whether to animate fill transitions smoothly */
  animateFill?: boolean;
  /** Base silhouette opacity when empty */
  baseOpacity?: number;
}

/**
 * Renders the supplied Vigilante spread-wing owl SVG geometry adapted strictly
 * to the pure obsidian & burnished gold theme, with optional silhouette-clipped
 * vertical fill for the password strength meter.
 */
export const OwlSvgLogo: React.FC<OwlSvgLogoProps> = ({
  className = 'w-40 h-32',
  fillProgress,
  fillColor = '#D4A24C',
  animateFill = true,
  baseOpacity = 1,
}) => {
  const uid = useId().replace(/:/g, '');
  const bodyGradId = `${uid}-body`;
  const plateGradId = `${uid}-plate`;
  const goldGradId = `${uid}-gold`;
  const glowId = `${uid}-glow`;
  const clipId = `${uid}-silhouette`;

  const hasMeter = typeof fillProgress === 'number';
  const clamped = hasMeter ? Math.max(0, Math.min(1, fillProgress)) : 0;
  // Owl geometry spans vertically roughly y=52..568 inside 0..600 viewBox
  const fillTopY = 568 - clamped * (568 - 52);
  const fillHeight = clamped <= 0 ? 0 : Math.max(0, 568 - fillTopY);

  const renderLeftWing = () => (
    <g>
      <path d="M230 220 L55 52 L98 128 L205 235 Z" fill="#0B0B0D" stroke="#000000" strokeWidth="3.5" />
      <path d="M215 245 L32 95 L82 162 L198 258 Z" fill="#111113" stroke="#000000" strokeWidth="3.5" />
      <path d="M205 268 L28 152 L88 205 L195 280 Z" fill="#0B0B0D" stroke="#000000" strokeWidth="3.5" />
      <path d="M202 292 L42 212 L105 250 L200 302 Z" fill="#111113" stroke="#000000" strokeWidth="3.5" />
      <path d="M210 312 L72 268 L130 296 L215 322 Z" fill="#0B0B0D" stroke="#000000" strokeWidth="3.5" />
      <path d="M225 330 L108 318 L160 338 L235 342 Z" fill="#111113" stroke="#000000" strokeWidth="3.5" />
      <path d="M245 344 L148 362 L195 372 L258 355 Z" fill="#0B0B0D" stroke="#000000" strokeWidth="3.5" />
      <path d="M270 352 L196 392 L238 394 L285 362 Z" fill="#111113" stroke="#000000" strokeWidth="3.5" />
      <path d="M295 352 L246 404 L280 398 L312 360 Z" fill="#0B0B0D" stroke="#000000" strokeWidth="3.5" />
      <path d="M342 272 L245 190 L165 148 L195 215 L278 282 L338 318 Z" fill={`url(#${plateGradId})`} stroke="#000000" strokeWidth="3.5" />
      <path d="M325 305 L240 245 L178 228 L215 278 L295 330 Z" fill="#151412" stroke="#000000" strokeWidth="3" />
      <circle cx="212" cy="196" r="15" fill="#09090B" stroke="#8F703B" strokeWidth="3" />
      <circle cx="212" cy="196" r="6.5" fill="#F5A642" filter={`url(#${glowId})`} />
      <g stroke="#D4A24C" strokeWidth="2.2" fill="none" strokeLinecap="round" filter={`url(#${glowId})`}>
        <polyline points="195,180 120,115 92,92" /><circle cx="92" cy="92" r="3" fill="#09090B" />
        <polyline points="185,205 105,152 72,130" /><circle cx="72" cy="130" r="3" fill="#09090B" />
        <polyline points="182,232 108,195 68,175" /><circle cx="68" cy="175" r="3" fill="#09090B" />
        <polyline points="190,262 124,242 84,230" /><circle cx="84" cy="230" r="3" fill="#09090B" />
        <polyline points="208,292 148,284 112,280" /><circle cx="112" cy="280" r="3" fill="#09090B" />
        <polyline points="235,318 182,326 146,330" /><circle cx="146" cy="330" r="3" fill="#09090B" />
        <polyline points="262,338 222,364 192,374" /><circle cx="192" cy="374" r="3" fill="#09090B" />
        <polyline points="325,288 265,240 232,212" />
      </g>
    </g>
  );

  const renderLeftTail = () => (
    <g>
      <path d="M400 410 L355 530 L378 555 L400 530 Z" fill="#0B0B0D" stroke="#000000" strokeWidth="3" />
      <path d="M385 410 L315 515 L342 542 L380 485 Z" fill="#111113" stroke="#000000" strokeWidth="3" />
      <path d="M370 405 L278 488 L308 515 L360 465 Z" fill="#0B0B0D" stroke="#000000" strokeWidth="3" />
      <path d="M358 395 L252 452 L280 482 L348 440 Z" fill="#111113" stroke="#000000" strokeWidth="3" />
      <g stroke="#D4A24C" strokeWidth="2.2" fill="none" strokeLinecap="round" filter={`url(#${glowId})`}>
        <line x1="382" y1="445" x2="368" y2="518" /><circle cx="368" cy="518" r="3" fill="#09090B" />
        <line x1="365" y1="442" x2="332" y2="502" /><circle cx="332" cy="502" r="3" fill="#09090B" />
        <line x1="348" y1="432" x2="298" y2="480" /><circle cx="298" cy="480" r="3" fill="#09090B" />
      </g>
    </g>
  );

  const renderLeftLeg = () => (
    <g>
      <path d="M344 385 Q332 418 345 452 L374 446 Q378 415 368 388 Z" fill={`url(#${plateGradId})`} stroke="#000000" strokeWidth="3" />
      <path d="M346 446 L332 468 L345 478 L368 468 L374 446 Z" fill="#151412" stroke="#000000" strokeWidth="3" />
      <path d="M336 462 C314 468 308 492 318 506 C322 490 328 482 340 476 Z" fill="#3F3421" stroke="#000000" strokeWidth="2.5" />
      <path d="M348 470 C338 490 342 516 355 526 C354 508 358 494 364 476 Z" fill="#8F703B" stroke="#000000" strokeWidth="2.5" />
      <path d="M364 468 C374 484 378 504 372 518 C366 502 362 490 356 476 Z" fill="#2A241A" stroke="#000000" strokeWidth="2.5" />
    </g>
  );

  const renderLeftHead = () => (
    <g>
      <path
        d="M400 172 C372 172 348 184 335 198 L302 152 L314 190 L292 184 L322 216 C306 238 304 268 312 292 L326 280 L332 308 L350 296 L364 322 L400 342 Z"
        fill={`url(#${bodyGradId})`}
        stroke="#000000"
        strokeWidth="3.5"
        strokeLinejoin="round"
      />
      <path d="M312 168 L352 215 L400 250 L400 264 L344 226 L318 194 Z" fill={`url(#${plateGradId})`} stroke="#000000" strokeWidth="2.5" />
      <path d="M326 226 L382 254 L374 282 L336 276 L320 252 Z" fill="#050506" stroke="#3F3421" strokeWidth="2" />
      <circle cx="356" cy="254" r="18" fill={`url(#${goldGradId})`} filter={`url(#${glowId})`} />
      <circle cx="357" cy="251" r="10.5" fill="#09090B" />
      <circle cx="352" cy="247" r="3" fill="#FFD07B" />
      <path d="M324 222 L386 254 L388 242 L332 212 Z" fill="#0B0B0D" />
      <g stroke="#F5A642" strokeWidth="2" fill="none" strokeLinecap="round" filter={`url(#${glowId})`}>
        <polyline points="315,174 348,214 378,236" /><circle cx="315" cy="174" r="2.5" fill="#F5A642" />
        <polyline points="334,218 320,250 338,284 362,286" /><circle cx="362" cy="286" r="2.5" fill="#09090B" />
        <polyline points="366,306 384,324" /><circle cx="384" cy="324" r="2.5" fill="#09090B" />
      </g>
    </g>
  );

  // Direct <path> d-strings so <clipPath> never relies on a <g> wrapper (which Chromium ignores inside clipPath)
  const halfSilhouettePaths = [
    'M400 410 L355 530 L378 555 L400 530 Z',
    'M385 410 L315 515 L342 542 L380 485 Z',
    'M370 405 L278 488 L308 515 L360 465 Z',
    'M358 395 L252 452 L280 482 L348 440 Z',
    'M230 220 L55 52 L98 128 L205 235 Z',
    'M215 245 L32 95 L82 162 L198 258 Z',
    'M205 268 L28 152 L88 205 L195 280 Z',
    'M202 292 L42 212 L105 250 L200 302 Z',
    'M210 312 L72 268 L130 296 L215 322 Z',
    'M225 330 L108 318 L160 338 L235 342 Z',
    'M245 344 L148 362 L195 372 L258 355 Z',
    'M270 352 L196 392 L238 394 L285 362 Z',
    'M295 352 L246 404 L280 398 L312 360 Z',
    'M342 272 L245 190 L165 148 L195 215 L278 282 L338 318 Z',
    'M344 385 Q332 418 345 452 L374 446 Q378 415 368 388 Z',
    'M346 446 L332 468 L345 478 L368 468 L374 446 Z',
    'M336 462 C314 468 308 492 318 506 C322 490 328 482 340 476 Z',
    'M348 470 C338 490 342 516 355 526 C354 508 358 494 364 476 Z',
    'M400 172 C372 172 348 184 335 198 L302 152 L314 190 L292 184 L322 216 C306 238 304 268 312 292 L326 280 L332 308 L350 296 L364 322 L400 342 Z',
  ];

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 800 600"
      className={className}
      role="img"
      aria-label="Vigilante Owl Emblem"
    >
      <defs>
        <linearGradient id={bodyGradId} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#1A1815" />
          <stop offset="100%" stopColor="#09090B" />
        </linearGradient>
        <linearGradient id={plateGradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#2B261E" />
          <stop offset="100%" stopColor="#111113" />
        </linearGradient>
        <linearGradient id={goldGradId} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#FFD07B" />
          <stop offset="50%" stopColor="#F5A642" />
          <stop offset="100%" stopColor="#8F703B" />
        </linearGradient>
        <filter id={glowId} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="2.5" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <clipPath id={clipId}>
          {halfSilhouettePaths.map((d, i) => (
            <path key={`l-${i}`} d={d} />
          ))}
          {halfSilhouettePaths.map((d, i) => (
            <path key={`r-${i}`} d={d} transform="translate(800, 0) scale(-1, 1)" />
          ))}
          <path d="M400 420 L382 542 L400 568 L418 542 Z" />
          <path d="M332 270 Q320 355 348 430 L400 462 L452 430 Q480 355 468 270 Z" />
        </clipPath>
      </defs>

      {/* Base obsidian & gold owl */}
      <g opacity={baseOpacity}>
        {renderLeftTail()}
        <g transform="translate(800, 0) scale(-1, 1)">{renderLeftTail()}</g>
        <path d="M400 420 L382 542 L400 568 L418 542 Z" fill="#151412" stroke="#000000" strokeWidth="3" />
        <line x1="400" y1="445" x2="400" y2="538" stroke="#D4A24C" strokeWidth="2.2" filter={`url(#${glowId})`} />
        <circle cx="400" cy="538" r="3.5" fill="#09090B" stroke="#D4A24C" strokeWidth="2" />

        {renderLeftWing()}
        <g transform="translate(800, 0) scale(-1, 1)">{renderLeftWing()}</g>

        <path
          d="M332 270 Q320 355 348 430 L400 462 L452 430 Q480 355 468 270 Z"
          fill={`url(#${bodyGradId})`}
          stroke="#000000"
          strokeWidth="4"
        />
        <path d="M342 292 L400 330 L458 292 L450 328 L400 362 L350 328 Z" fill={`url(#${plateGradId})`} stroke="#000000" strokeWidth="2.5" />
        <path d="M346 338 L400 374 L454 338 L446 372 L400 404 L354 372 Z" fill="#111113" stroke="#000000" strokeWidth="2.5" />
        <path d="M356 384 L400 414 L444 384 L436 416 L400 442 L364 416 Z" fill="#181613" stroke="#000000" strokeWidth="2.5" />

        <g stroke="#D4A24C" strokeWidth="2.2" fill="none" strokeLinecap="round" filter={`url(#${glowId})`}>
          <polyline points="348,308 372,326 372,344" /><circle cx="372" cy="344" r="3" fill="#09090B" />
          <polyline points="354,354 382,374 382,394" /><circle cx="382" cy="394" r="3" fill="#09090B" />
        </g>
        <g transform="translate(800, 0) scale(-1, 1)" stroke="#D4A24C" strokeWidth="2.2" fill="none" strokeLinecap="round" filter={`url(#${glowId})`}>
          <polyline points="348,308 372,326 372,344" /><circle cx="372" cy="344" r="3" fill="#09090B" />
          <polyline points="354,354 382,374 382,394" /><circle cx="382" cy="394" r="3" fill="#09090B" />
        </g>

        {renderLeftLeg()}
        <g transform="translate(800, 0) scale(-1, 1)">{renderLeftLeg()}</g>

        {renderLeftHead()}
        <g transform="translate(800, 0) scale(-1, 1)">{renderLeftHead()}</g>

        {/* Forehead < > code brackets */}
        <g stroke="#FFD07B" strokeWidth="2.5" fill="none" strokeLinecap="round" strokeLinejoin="round" filter={`url(#${glowId})`}>
          <polyline points="394,208 386,216 394,224" />
          <polyline points="406,208 414,216 406,224" />
        </g>
        <polygon points="400,258 388,274 400,308 412,274" fill={`url(#${goldGradId})`} stroke="#000000" strokeWidth="2.5" />
        <polygon points="400,258 400,308 412,274" fill="#8F703B" opacity="0.55" />
      </g>

      {/* Clipped internal fill for password strength meter */}
      {hasMeter && (
        <g clipPath={`url(#${clipId})`}>
          <rect
            data-testid="owl-clipped-fill"
            x="0"
            y={fillTopY}
            width="800"
            height={fillHeight}
            fill={fillColor}
            fillOpacity="0.62"
            style={{
              transition: animateFill ? 'y 320ms cubic-bezier(0.22, 1, 0.36, 1), height 320ms cubic-bezier(0.22, 1, 0.36, 1), fill 260ms ease' : 'none',
            }}
          />
        </g>
      )}
    </svg>
  );
};
