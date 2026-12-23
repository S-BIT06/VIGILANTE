import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '../context/AuthContext';

const answer = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
let online = true;
let refresh: () => Promise<void> = async () => undefined;

const Probe: React.FC = () => {
  const { user, loading, refreshSession } = useAuth();
  refresh = refreshSession;
  return <p>{loading ? 'loading' : user ? 'dashboard' : 'unreachable'}</p>;
};

const show = async () => {
  await act(async () => {
    render(<AuthProvider><Probe /></AuthProvider>);
    await vi.advanceTimersByTimeAsync(0);
  });
};

describe('session check when the server cannot be reached', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((path: string) => {
      if (!online) return Promise.reject(new TypeError('Failed to fetch'));
      return path === '/api/auth/me'
        ? answer({ user: { id: 'u1' }, csrfToken: 'c', globalStatus: 'running' })
        : answer({ unreadCount: 0 });
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('keeps the dashboard on screen when a later check fails', async () => {
    online = true;
    await show();
    expect(screen.getByText('dashboard')).toBeInTheDocument();
    online = false;
    await act(async () => { await refresh(); });
    expect(screen.getByText('dashboard')).toBeInTheDocument();
  });

  it('keeps trying by itself until the server answers', async () => {
    online = false;
    await show();
    expect(screen.getByText('unreachable')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(screen.getByText('unreachable')).toBeInTheDocument();
    online = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByText('dashboard')).toBeInTheDocument();
  });
});
