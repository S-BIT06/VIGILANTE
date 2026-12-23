import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { OwlPasswordMeter } from '../components/brand/OwlPasswordMeter';
import { apiRequest } from '../lib/api';
import { usePasswordStrength } from '../lib/usePasswordStrength';

export const VerifyEmailPage: React.FC = () => {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading');
  const [message, setMessage] = useState('Verifying your one-time token…');

  useEffect(() => {
    if (!token) {
      setStatus('error');
      setMessage('Missing verification token.');
      return;
    }
    apiRequest<{ message: string }>(`/api/auth/verify-email?token=${encodeURIComponent(token)}`)
      .then((res) => {
        setStatus('ok');
        setMessage(res.message);
      })
      .catch((err) => {
        setStatus('error');
        setMessage(err instanceof Error ? err.message : 'Verification failed.');
      });
  }, [token]);

  return (
    <div className="auth-form">
      <div className="card p-8 text-center">
        <h1 className="page-title">
          Email Verification
        </h1>
        <p
          className={`mt-4 text-sm ${
            status === 'ok'
              ? 'text-good'
              : status === 'error'
              ? 'text-bad'
              : 'text-mute'
          }`}
        >
          {message}
        </p>
        <Link
          to="/login"
          className="btn btn-primary mt-6"
        >
          Continue to Log in
        </Link>
      </div>
    </div>
  );
};

export const ForgotPasswordPage: React.FC = () => {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setSent(res.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-form">
      <div className="card p-8">
        <h1 className="page-title">
          Reset password
        </h1>
        <p className="mt-2 text-sm text-mute">
          Enter your email to receive an expiring single-use reset link.
        </p>
        {sent ? (
          <div className="mt-5 border border-line-hi bg-well p-4 text-sm text-ink rounded-xl">
            {sent}
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div>
              <label htmlFor="forgot-email" className="block text-xs text-mute">
                Email
              </label>
              <input
                id="forgot-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1.5 w-full border border-line bg-well px-3.5 py-2.5 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="btn btn-primary w-full"
            >
              {submitting ? 'Sending…' : 'Send reset link'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};

export const ResetPasswordPage: React.FC = () => {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const strength = usePasswordStrength(password);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!strength.submittable) return;
    setError(null);
    setSubmitting(true);
    try {
      await apiRequest('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token, password }),
      });
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-form">
      <div className="card p-6 sm:p-8">
        <h1 className="page-title">
          Choose a new password
        </h1>

        {done ? (
          <div className="mt-5 space-y-4">
            <p className="text-sm text-good">Password updated and active sessions cleared.</p>
            <Link
              to="/login"
              className="btn btn-primary"
            >
              Log in with new password
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            {error && (
              <div role="alert" className="border border-bad/50 bg-bad/10 px-4 py-3 text-xs text-bad rounded-xl">
                {error}
              </div>
            )}
            <div>
              <label htmlFor="reset-password" className="block text-xs text-mute">
                New password
              </label>
              <div className="relative mt-1.5">
                <input
                  id="reset-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full border border-line bg-well px-3.5 py-2.5 pr-10 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
                />
                <button
                  type="button"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-mute"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <OwlPasswordMeter password={password} />

            <button
              type="submit"
              disabled={submitting || !strength.submittable}
              className="btn btn-primary w-full"
            >
              {submitting ? 'Updating…' : 'Update password'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
