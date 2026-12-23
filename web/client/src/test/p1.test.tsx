import React from 'react';
import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { OwlPasswordMeter } from '../components/brand/OwlPasswordMeter';
import { Intro, introPlayed, shouldPlayIntro } from '../components/layout/Intro';
import { DemoVideoPlayer } from '../components/brand/DemoVideoPlayer';
import { LandingPage } from '../pages/LandingPage';

describe('Vigilante UI Components & Landing Guarantees', () => {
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

  it('renders streamlined centered Landing Page with removed hero/gate/real-run/footer clutter', () => {
    render(
      <MemoryRouter>
        <LandingPage introCompleted={true} />
      </MemoryRouter>,
    );

    expect(
      screen.getByText('Clock out with tech debt. Wake up to clean PRs.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Get started' })).toBeInTheDocument();

    // Requested removals must not be present
    expect(screen.queryByText(/Watch how it works/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/ZERO-TRUST GUARDRAILS/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Scroll to travel forward/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Real Run Example/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Gate 0/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Licence: MIT/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/security@vigilante\.local/i)).not.toBeInTheDocument();

    // Core sections remain present
    expect(screen.getByText('Four Surgical Steps')).toBeInTheDocument();
    expect(screen.getByText('Safety Promises')).toBeInTheDocument();
    expect(screen.getByText('Feature Highlights')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'FAQ' })).toBeInTheDocument();
  });

  it('renders clean DemoVideoPlayer with plain copy, DEMO label, hover speaker icon, and unnumbered chapters', async () => {
    const user = userEvent.setup();
    render(<DemoVideoPlayer introCompleted={true} />);

    expect(screen.getByText('DEMO')).toBeInTheDocument();
    expect(screen.queryByText(/Interactive Screen Recording Preview/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pause/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /fullscreen/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();

    // Chapters have no numbering or timestamps
    expect(screen.getByRole('tab', { name: 'Log in' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Pre-scan' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Open PR' })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Pre-scan' }));
    expect(screen.getByText('Safety Pre-Scan')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Open PR' }));
    expect(screen.getByText('Cleaned up unused helper code')).toBeInTheDocument();

    const speakerBtn = screen.getByRole('button', { name: 'Turn sound on' });
    await user.click(speakerBtn);
    expect(screen.getByRole('button', { name: 'Mute' })).toBeInTheDocument();
  });
});
