import { describe, expect, it, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import { Intro, introPlayed, shouldPlayIntro } from '../components/layout/Intro';

describe('Vigilante UI Components', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('opens with the owl and the name once per session, on the very first visit too', () => {
    window.sessionStorage.clear();
    expect(shouldPlayIntro()).toBe(true);
    const { container } = render(<Intro />);
    expect(container.querySelector('.intro svg')).toBeTruthy();
    expect(container.querySelector('.intro b')?.textContent).toBe('Vigilante');
    expect(container.querySelector('video')).toBeNull();
    introPlayed();
    expect(shouldPlayIntro()).toBe(false);
  });
});
