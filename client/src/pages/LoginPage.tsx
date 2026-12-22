import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Eye, EyeOff, Github } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';

export const LoginPage: React.FC = () => {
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
    <div className="mx-auto max-w-md px-4 py-12 sm:px-6">
      <div className="hud-panel chamfer-box p-6 sm:p-8">
        <span className="font-mono-tabular text-[11px] uppercase tracking-[0.2em] text-[#8F703B]">
          Mission Control Access
        </span>
        <h1 className="font-display mt-2 text-2xl tracking-[0.14em] text-[#F5F2EB]">
          Log In
        </h1>

        <a
          href="/api/auth/github"
          className="chamfer-sm obsidian-btn mt-6 flex w-full items-center justify-center gap-2.5 px-4 py-3 text-xs font-semibold uppercase tracking-[0.14em]"
        >
          <Github className="h-4 w-4 text-[#FFD07B]" />
          Login with GitHub
        </a>
        <p className="mt-2 text-center text-[11px] text-[#9A968E]">
          Automatically sets your default analysis repository to your GitHub account (editable anytime).
        </p>

        <div className="my-6 flex items-center gap-3">
          <div className="h-px flex-1 bg-[#22201C]" />
          <span className="font-mono-tabular text-[10px] uppercase tracking-[0.2em] text-[#8F703B]">
            Or Email
          </span>
          <div className="h-px flex-1 bg-[#22201C]" />
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div role="alert" className="border border-[#E05A5A]/50 bg-[#E05A5A]/10 px-4 py-3 text-xs text-[#E05A5A]">
              {error}
            </div>
          )}

          <div>
            <label htmlFor="login-email" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
              Email
            </label>
            <input
              id="login-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2.5 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="login-password" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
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
                className="w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2.5 pr-10 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
              />
              <button
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#9A968E] hover:text-[#FFD07B]"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between text-xs">
            <label className="flex items-center gap-2 text-[#9A968E]">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
                className="accent-[#D4A24C]"
              />
              Remember me
            </label>
            <Link to="/forgot-password" className="text-[#D4A24C] hover:text-[#FFD07B]">
              Forgot password?
            </Link>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="chamfer-sm gold-btn w-full px-5 py-3 text-xs uppercase tracking-[0.16em]"
          >
            {submitting ? 'Signing in…' : 'Log in'}
          </button>
        </form>

        <p className="mt-6 text-center text-xs text-[#9A968E]">
          Need an account?{' '}
          <Link to="/signup" className="text-[#D4A24C] hover:text-[#FFD07B]">
            Get started
          </Link>
        </p>
      </div>
    </div>
  );
};
