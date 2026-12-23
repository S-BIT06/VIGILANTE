import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Eye, EyeOff, Github } from 'lucide-react';
import { OwlPasswordMeter } from '../components/brand/OwlPasswordMeter';
import { apiRequest } from '../lib/api';
import { usePasswordStrength } from '../lib/usePasswordStrength';
import { useGithubOAuth } from '../lib/useGithubOAuth';

export const SignupPage: React.FC = () => {
  const githubOAuth = useGithubOAuth();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const strength = usePasswordStrength(password, [email, displayName]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!strength.submittable) {
      setError('Please choose a stronger password before continuing.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/signup', {
        method: 'POST',
        body: JSON.stringify({ email, password, displayName: displayName || undefined }),
      });
      setSuccessMsg(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create account.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-form">
      <div className="card p-5 sm:p-6">
        <h1 className="page-title">
          Create an account
        </h1>
        <p className="mt-1.5 text-xs text-mute">
          Register with a Gmail address.
        </p>

        {githubOAuth && (
          <>
        <a
          href="/api/auth/github"
          className="btn btn-quiet mt-4 w-full"
        >
          <Github className="h-4 w-4 text-brand-hi" />
          Continue with GitHub
        </a>

        <div className="my-4 flex items-center gap-3">
          <div className="h-px flex-1 bg-line" />
          <span className="text-xs text-mute">
            or with Gmail
          </span>
          <div className="h-px flex-1 bg-line" />
        </div>
          </>
        )}

        {successMsg ? (
          <div role="status" className="border border-brand-hi/50 bg-brand-hi/10 p-4 text-sm text-ink rounded-xl">
            <p className="font-semibold text-brand-hi">Check your email</p>
            <p className="mt-1 text-xs text-mute">{successMsg}</p>
            <Link
              to="/login"
              className="mt-3 inline-block text-xs text-brand-hi underline"
            >
              Return to Log in
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3">
            {error && (
              <div role="alert" className="border border-bad/50 bg-bad/10 px-4 py-2.5 text-xs text-bad rounded-xl">
                {error}
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="signup-name" className="block text-xs text-mute">
                  Name (optional)
                </label>
                <input
                  id="signup-name"
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Ada Lovelace"
                  className="mt-1 w-full border border-line bg-well px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
                />
              </div>

              <div>
                <label htmlFor="signup-email" className="block text-xs text-mute">
                  Gmail address
                </label>
                <input
                  id="signup-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@gmail.com"
                  className="mt-1 w-full border border-line bg-well px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
                />
              </div>
            </div>

            <div>
              <label htmlFor="signup-password" className="block text-xs text-mute">
                Password
              </label>
              <div className="relative mt-1.5">
                <input
                  id="signup-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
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

            <OwlPasswordMeter password={password} userInputs={[email, displayName]} />

            <button
              type="submit"
              disabled={submitting || !strength.submittable}
              className="btn btn-primary w-full"
            >
              {submitting ? 'Creating account…' : 'Create account'}
            </button>
          </form>
        )}

        <p className="mt-6 text-center text-xs text-mute">
          Already registered?{' '}
          <Link to="/login" className="text-brand-hi hover:text-brand-hi">
            Log in
          </Link>
        </p>
      </div>
    </div>
  );
};
