import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Eye, EyeOff, Github } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useGithubOAuth } from '../lib/useGithubOAuth';

export const LoginPage: React.FC = () => {
  const githubOAuth = useGithubOAuth();
  const { refreshSession } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const oauthError = searchParams.get('error');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(
    oauthError ? 'GitHub sign-in could not be completed. Please try again.' : null,
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await apiRequest('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password, rememberMe }),
      });
      await refreshSession();
      navigate('/dashboard');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid email or password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-form">
      <div className="card p-6 sm:p-8">
        <h1 className="page-title">
          Log in
        </h1>

        {githubOAuth && (
          <>
        <a
          href="/api/auth/github"
          className="btn btn-quiet mt-6 w-full"
        >
          <Github className="h-4 w-4 text-brand-hi" />
          Log in with GitHub
        </a>
        <p className="mt-2 text-center text-xs text-mute">
          Automatically sets your default analysis repository to your GitHub account (editable anytime).
        </p>

        <div className="my-6 flex items-center gap-3">
          <div className="h-px flex-1 bg-line" />
          <span className="text-xs text-mute">
            or with email
          </span>
          <div className="h-px flex-1 bg-line" />
        </div>
          </>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div role="alert" className="border border-bad/50 bg-bad/10 px-4 py-3 text-xs text-bad rounded-xl">
              {error}
            </div>
          )}

          <div>
            <label htmlFor="login-email" className="block text-xs text-mute">
              Email
            </label>
            <input
              id="login-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1.5 w-full border border-line bg-well px-3.5 py-2.5 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
            />
          </div>

          <div>
            <label htmlFor="login-password" className="block text-xs text-mute">
              Password
            </label>
            <div className="relative mt-1.5">
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full border border-line bg-well px-3.5 py-2.5 pr-10 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
              />
              <button
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-mute hover:text-brand-hi"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between text-xs">
            <label className="flex items-center gap-2 text-mute">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
                className="accent-brand"
              />
              Remember me
            </label>
            <Link to="/forgot-password" className="text-brand-hi hover:text-brand-hi">
              Forgot password?
            </Link>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="btn btn-primary w-full"
          >
            {submitting ? 'Signing in…' : 'Log in'}
          </button>
        </form>

        <p className="mt-6 text-center text-xs text-mute">
          Need an account?{' '}
          <Link to="/signup" className="text-brand-hi hover:text-brand-hi">
            Get started
          </Link>
        </p>
      </div>
    </div>
  );
};
