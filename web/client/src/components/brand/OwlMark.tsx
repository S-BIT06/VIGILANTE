import React from 'react';

/** Flat owl mark built from quarter circles: two wings, two eyes, one beak. */
export const OwlMark: React.FC = () => (
  <svg viewBox="0 0 40 40" aria-hidden="true">
    <path d="M2 4C12 4 19 11 19 20V36C9 36 2 29 2 20Z" fill="var(--color-accent)" />
    <path d="M38 4C28 4 21 11 21 20V36C31 36 38 29 38 20Z" fill="var(--color-accent)" />
    <circle cx="11" cy="19" r="4.5" fill="var(--color-panel)" />
    <circle cx="29" cy="19" r="4.5" fill="var(--color-panel)" />
    <circle cx="12" cy="19" r="1.75" fill="var(--color-ink)" />
    <circle cx="28" cy="19" r="1.75" fill="var(--color-ink)" />
  </svg>
);

export const Wordmark: React.FC = () => (
  <>
    <OwlMark />
    <span>Vigilante</span>
  </>
);
