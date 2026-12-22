import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Eye, EyeOff, Github } from 'lucide-react';
import { OwlPasswordMeter } from '../components/brand/OwlPasswordMeter';
import { apiRequest } from '../lib/api';
import { evaluatePasswordStrength } from '../lib/passwordStrength';

export const SignupPage: React.FC = () => {
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const strength = evaluatePasswordStrength(password, [email, displayName]);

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
    <div className="mx-auto max-w-xl px-4 py-6 sm:px-6">
      <div className="hud-panel chamfer-box p-5 sm:p-6">
        <span className="font-mono-tabular text-[11px] uppercase tracking-[0.2em] text-[#8F703B]">
          Operator Enrollment
        </span>
        <h1 className="font-display mt-1 text-2xl tracking-[0.14em] text-[#F5F2EB]">
          Create Account
        </h1>
        <p className="mt-1.5 text-xs text-[#9A968E]">
          Continue with GitHub to auto-default your repository, or register with a Gmail address.
        </p>

        <a
          href="/api/auth/github"
          className="chamfer-sm obsidian-btn mt-4 flex w-full items-center justify-center gap-2.5 px-4 py-2.5 text-xs font-semibold uppercase tracking-[0.14em]"
        >
          <Github className="h-4 w-4 text-[#FFD07B]" />
          Continue with GitHub
        </a>

        <div className="my-4 flex items-center gap-3">
          <div className="h-px flex-1 bg-[#22201C]" />
          <span className="font-mono-tabular text-[10px] uppercase tracking-[0.2em] text-[#8F703B]">
            Or Gmail signup
          </span>
          <div className="h-px flex-1 bg-[#22201C]" />
        </div>

        {successMsg ? (
          <div role="status" className="border border-[#34D399]/50 bg-[#34D399]/10 p-4 text-sm text-[#F5F2EB]">
            <p className="font-semibold text-[#34D399]">Verification link dispatched</p>
            <p className="mt-1 text-xs text-[#9A968E]">{successMsg}</p>
            <Link
              to="/login"
              className="mt-3 inline-block font-mono-tabular text-xs text-[#FFD07B] underline"
            >
              Return to Log in
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3">
            {error && (
              <div role="alert" className="border border-[#E05A5A]/50 bg-[#E05A5A]/10 px-4 py-2.5 text-xs text-[#E05A5A]">
                {error}
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="signup-name" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                  Name (optional)
                </label>
                <input
                  id="signup-name"
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Ada Lovelace"
                  className="mt-1 w-full border border-[#22201C] bg-[#09090B] px-3 py-2 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="signup-email" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                  Gmail Address
                </label>
                <input
                  id="signup-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@gmail.com"
                  className="mt-1 w-full border border-[#22201C] bg-[#09090B] px-3 py-2 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="signup-password" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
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

            <OwlPasswordMeter password={password} userInputs={[email, displayName]} />

            <button
              type="submit"
              disabled={submitting || !strength.submittable}
              className="chamfer-sm gold-btn w-full px-5 py-3 text-xs uppercase tracking-[0.16em]"
            >
              {submitting ? 'Creating account…' : 'Create account'}
            </button>
          </form>
        )}

        <p className="mt-6 text-center text-xs text-[#9A968E]">
          Already registered?{' '}
          <Link to="/login" className="text-[#D4A24C] hover:text-[#FFD07B]">
            Log in
          </Link>
        </p>
      </div>
    </div>
  );
};
