import React, { useEffect, useState } from 'react';
import { Github, Info } from 'lucide-react';
import { apiRequest } from '../../lib/api';

interface ProvidersResponse {
  github: { enabled: boolean; callbackUrl: string };
  google: { enabled: boolean; callbackUrl: string };
}

const GoogleGlyph: React.FC<{ className?: string }> = ({ className = 'h-4 w-4' }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="currentColor">
    <path d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81Z" />
  </svg>
);

export function formatOAuthErrorMessage(code: string | null): string | null {
  switch (code) {
    case 'github_not_configured':
      return 'GitHub OAuth requires GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in your server .env file.';
    case 'google_not_configured':
      return 'Google OAuth requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in your server .env file.';
    case 'github_denied':
      return 'GitHub authorization was cancelled before completing login.';
    case 'google_denied':
      return 'Google authorization was cancelled before completing login.';
    case 'github_state_invalid':
    case 'google_state_invalid':
      return 'OAuth security state expired or was already used. Please try signing in again.';
    case 'github_oauth_failed':
      return 'GitHub sign-in could not be completed. Check your client credentials and callback URL.';
    case 'google_oauth_failed':
      return 'Google sign-in could not be completed. Check your client credentials and callback URL.';
    default:
      return code ? 'Authentication could not be completed. Please try again.' : null;
  }
}

export const OAuthButtons: React.FC<{
  mode: 'login' | 'signup';
  initialErrorCode?: string | null;
  onConfigNotice?: (msg: string) => void;
}> = ({ mode, initialErrorCode = null, onConfigNotice }) => {
  const [providers, setProviders] = useState<ProvidersResponse | null>(null);
  const [setupHint, setSetupHint] = useState<string | null>(
    initialErrorCode === 'github_not_configured' || initialErrorCode === 'google_not_configured'
      ? initialErrorCode
      : null,
  );

  useEffect(() => {
    let active = true;
    apiRequest<ProvidersResponse>('/api/auth/providers')
      .then((res) => {
        if (active) setProviders(res);
      })
      .catch(() => {
        // Ignore offline/test environment fetches cleanly
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (
      initialErrorCode === 'github_not_configured' ||
      initialErrorCode === 'google_not_configured'
    ) {
      setSetupHint(initialErrorCode);
    }
  }, [initialErrorCode]);

  const actionVerb = mode === 'login' ? 'Login' : 'Continue';

  const handleUnconfiguredClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    provider: 'github' | 'google',
  ) => {
    if (providers && !providers[provider].enabled) {
      e.preventDefault();
      const code = provider === 'github' ? 'github_not_configured' : 'google_not_configured';
      setSetupHint(code);
      onConfigNotice?.(formatOAuthErrorMessage(code)!);
    }
  };

  return (
    <div className="space-y-3">
      <div className="grid gap-2.5 sm:grid-cols-2">
        <a
          href="/api/auth/github"
          onClick={(e) => handleUnconfiguredClick(e, 'github')}
          className="chamfer-sm obsidian-btn flex w-full items-center justify-center gap-2 px-4 py-3 text-xs font-semibold uppercase tracking-[0.12em]"
        >
          <Github className="h-4 w-4 text-[#FFD07B]" />
          <span>{actionVerb} with GitHub</span>
        </a>

        <a
          href="/api/auth/google"
          onClick={(e) => handleUnconfiguredClick(e, 'google')}
          className="chamfer-sm obsidian-btn flex w-full items-center justify-center gap-2 px-4 py-3 text-xs font-semibold uppercase tracking-[0.12em]"
        >
          <GoogleGlyph className="h-4 w-4 text-[#FFD07B]" />
          <span>{actionVerb} with Google</span>
        </a>
      </div>

      <p className="text-center text-[11px] text-[#9A968E]">
        GitHub auto-defaults your analysis repository (editable anytime). Google signs in with verified identity.
      </p>

      {setupHint && (
        <div
          role="status"
          className="border border-[#3F3421] bg-[#09090B] p-3 text-[11px] text-[#9A968E]"
        >
          <div className="flex items-center gap-1.5 font-mono-tabular uppercase tracking-wider text-[#FFD07B]">
            <Info className="h-3.5 w-3.5" />
            <span>OAuth Setup Required</span>
          </div>
          <p className="mt-1">
            Add{' '}
            <code className="text-[#F5F2EB]">
              {setupHint === 'github_not_configured'
                ? 'GITHUB_CLIENT_ID & GITHUB_CLIENT_SECRET'
                : 'GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET'}
            </code>{' '}
            to <code className="text-[#F5F2EB]">.env</code> and register callback URI:
          </p>
          <code className="mt-1.5 block break-all border border-[#22201C] bg-black px-2.5 py-1.5 font-mono-tabular text-[10px] text-[#D4A24C]">
            {setupHint === 'github_not_configured'
              ? providers?.github.callbackUrl || 'http://localhost:3001/api/auth/github/callback'
              : providers?.google.callbackUrl || 'http://localhost:3001/api/auth/google/callback'}
          </code>
        </div>
      )}
    </div>
  );
};
