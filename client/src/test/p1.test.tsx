import React from 'react';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { OwlPasswordMeter } from '../components/brand/OwlPasswordMeter';
import { INTRO_SEEN_KEY, OwlIntroOverlay, shouldPlayIntro } from '../components/brand/OwlIntroOverlay';
import { DemoVideoPlayer } from '../components/brand/DemoVideoPlayer';
import { LandingPage } from '../pages/LandingPage';
import { OAuthButtons } from '../components/auth/OAuthButtons';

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
    expect(fill().getAttribute('fill')).toBe('#E05A5A');

    await user.clear(input);
    await user.type(input, 'Obsidian#Owl!Guardrail99');
    expect(label()).toHaveTextContent('Strong');
    expect(fill().getAttribute('fill')).toBe('#FFD07B');

    await user.clear(input);
    expect(label()).toHaveTextContent('Enter a password');
    expect(fill().getAttribute('height')).toBe('0');
  });

  it('plays the owl intro once, supports Skip intro and Escape, sets persistent flag, and has zero Replay intro controls', () => {
    vi.useFakeTimers();
    expect(shouldPlayIntro()).toBe(true);

    const onDone = vi.fn();
    render(<OwlIntroOverlay onDone={onDone} />);

    expect(screen.getByRole('button', { name: /Skip intro/i })).toBeInTheDocument();
    expect(screen.queryByText(/Replay intro/i)).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    vi.advanceTimersByTime(350);

    expect(onDone).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(INTRO_SEEN_KEY)).toBe('1');
    expect(shouldPlayIntro()).toBe(false);
    vi.useRealTimers();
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

  it('renders both GitHub and Google OAuth options and displays setup hint on unconfigured redirect', () => {
    render(
      <MemoryRouter>
        <OAuthButtons mode="login" initialErrorCode="google_not_configured" />
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: /Login with GitHub/i })).toHaveAttribute(
      'href',
      '/api/auth/github',
    );
    expect(screen.getByRole('link', { name: /Login with Google/i })).toHaveAttribute(
      'href',
      '/api/auth/google',
    );
    expect(screen.getByText(/OAuth Setup Required/i)).toBeInTheDocument();
    expect(screen.getByText(/GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET/i)).toBeInTheDocument();
    expect(screen.getByText(/\/api\/auth\/google\/callback/i)).toBeInTheDocument();
  });
});
