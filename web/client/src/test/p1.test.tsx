import React from 'react';
import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { OwlPasswordMeter } from '../components/brand/OwlPasswordMeter';
import { Intro, introPlayed, shouldPlayIntro } from '../components/layout/Intro';

describe('Vigilante UI Components', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('animates both outer ring and clipped owl outline synchronously for Weak / Strong / empty', async () => {
    const user = userEvent.setup();
    const Wrapper: React.FC = () => {
      const [pwd, setPwd] = React.useState('');
      return (
        <div>
          <input
            aria-label="Password"
            value={pwd}
            onChange={(e) => setPwd(e.target.value)}
          />
          <OwlPasswordMeter password={pwd} />
        </div>
      );
    };

    render(<Wrapper />);

    const input = screen.getByLabelText('Password');
    const label = () => screen.getByTestId('password-strength-label');
    const fill = () => screen.getByTestId('owl-clipped-fill');

    expect(label()).toHaveTextContent('Enter a password');
    expect(fill().getAttribute('height')).toBe('0');

    await user.type(input, '123456');
    expect(label()).toHaveTextContent('Weak');
    expect(fill().getAttribute('fill')).toBe('#FF7A68');

    await user.clear(input);
    await user.type(input, 'Obsidian#Owl!Guardrail99');
    expect(label()).toHaveTextContent('Strong');
    expect(fill().getAttribute('fill')).toBe('#16AE87');

    await user.clear(input);
    expect(label()).toHaveTextContent('Enter a password');
    expect(fill().getAttribute('height')).toBe('0');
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
