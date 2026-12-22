import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { OwlPasswordMeter } from '../components/brand/OwlPasswordMeter';
import { apiRequest } from '../lib/api';
import { evaluatePasswordStrength } from '../lib/passwordStrength';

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
    <div className="mx-auto max-w-md px-4 py-16">
      <div className="hud-panel chamfer-box p-8 text-center">
        <h1 className="font-display text-xl tracking-[0.14em] text-[#F5F2EB]">
          Email Verification
        </h1>
        <p
          className={`mt-4 text-sm ${
            status === 'ok'
              ? 'text-[#34D399]'
              : status === 'error'
              ? 'text-[#E05A5A]'
              : 'text-[#9A968E]'
          }`}
        >
          {message}
        </p>
        <Link
          to="/login"
          className="chamfer-sm gold-btn mt-6 inline-block px-5 py-2.5 text-xs uppercase tracking-[0.14em]"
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
    <div className="mx-auto max-w-md px-4 py-16">
      <div className="hud-panel chamfer-box p-8">
        <h1 className="font-display text-xl tracking-[0.14em] text-[#F5F2EB]">
          Reset Password
        </h1>
        <p className="mt-2 text-sm text-[#9A968E]">
          Enter your email to receive an expiring single-use reset link.
        </p>
        {sent ? (
          <div className="mt-5 border border-[#3F3421] bg-[#09090B] p-4 text-sm text-[#F5F2EB]">
            {sent}
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div>
              <label htmlFor="forgot-email" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                Email
              </label>
              <input
                id="forgot-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2.5 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="chamfer-sm gold-btn w-full px-5 py-3 text-xs uppercase tracking-[0.16em]"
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

  const strength = evaluatePasswordStrength(password);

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
    <div className="mx-auto max-w-xl px-4 py-12">
      <div className="hud-panel chamfer-box p-6 sm:p-8">
        <h1 className="font-display text-xl tracking-[0.14em] text-[#F5F2EB]">
          Choose New Password
        </h1>

        {done ? (
          <div className="mt-5 space-y-4">
            <p className="text-sm text-[#34D399]">Password updated and active sessions cleared.</p>
            <Link
              to="/login"
              className="chamfer-sm gold-btn inline-block px-5 py-2.5 text-xs uppercase tracking-[0.14em]"
            >
              Log in with new password
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            {error && (
              <div role="alert" className="border border-[#E05A5A]/50 bg-[#E05A5A]/10 px-4 py-3 text-xs text-[#E05A5A]">
                {error}
              </div>
            )}
            <div>
              <label htmlFor="reset-password" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                New Password
              </label>
              <div className="relative mt-1.5">
                <input
                  id="reset-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2.5 pr-10 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
                />
                <button
                  type="button"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#9A968E]"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <OwlPasswordMeter password={password} />

            <button
              type="submit"
              disabled={submitting || !strength.submittable}
              className="chamfer-sm gold-btn w-full px-5 py-3 text-xs uppercase tracking-[0.16em]"
            >
              {submitting ? 'Updating…' : 'Update password'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
