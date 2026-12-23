import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Bell, CalendarClock, KeyRound, Lock, Shield, Sparkles } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { Wave } from '../components/ui/Motion';
import { PageHead } from '../components/layout/PageHead';
import { useAuth } from '../context/AuthContext';
import { OwlPasswordMeter } from '../components/brand/OwlPasswordMeter';
import { usePasswordStrength } from '../lib/usePasswordStrength';
import { duration } from '../lib/nightShift';
import { cronToTime, timeToCron } from '../lib/schedule';
import { StatePanel } from '../components/ui/StatePanel';

interface PreferencesRecord {
  emailNightFinished: boolean;
  emailNeedsYou: boolean;
  emailBudgetReached: boolean;
  scheduleEnabled: boolean;
  scheduleCron: string;
  scheduleWindowMinutes: number;
}

export const SettingsPage: React.FC<{ onReplayTour: () => void }> = ({ onReplayTour }) => {
  const { user, refreshSession, logoutAll } = useAuth();
  const navigate = useNavigate();

  const [prefs, setPrefs] = useState<PreferencesRecord | null>(null);
  const [displayName, setDisplayName] = useState(user?.displayName || '');
  const [defaultOwner, setDefaultOwner] = useState(user?.defaultGithubOwner || '');
  const [devPassword, setDevPassword] = useState('');
  const [devGithubHandle, setDevGithubHandle] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ preferences: PreferencesRecord }>('/api/settings/preferences');
      setPrefs(res.preferences);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleSavePreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prefs) return;
    setNotice(null);
    try {
      await apiRequest('/api/settings/preferences', {
        method: 'PUT',
        body: JSON.stringify({
          ...prefs,
          displayName,
          defaultGithubOwner: defaultOwner,
        }),
      });
      await refreshSession();
      setNotice('Preferences saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save preferences.');
    }
  };

  const handleUnlockDeveloperMode = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setError(null);
    try {
      await apiRequest('/api/developer-mode/unlock', {
        method: 'POST',
        body: JSON.stringify({
          enable: !user?.developerModeEnabled,
          password: devPassword || undefined,
          githubUsernameConfirm: devGithubHandle || undefined,
        }),
      });
      setDevPassword('');
      setDevGithubHandle('');
      await refreshSession();
      setNotice(
        !user?.developerModeEnabled
          ? 'Developer mode enabled.'
          : 'Developer mode disabled.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    }
  };

  const pwdStrength = usePasswordStrength(newPassword);

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pwdStrength.submittable) return;
    setNotice(null);
    setError(null);
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: currentPassword || 'oauth-setup',
          newPassword,
        }),
      });
      setCurrentPassword('');
      setNewPassword('');
      await refreshSession();
      setNotice('Password updated cleanly.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password change failed.');
    }
  };

  const handleReplayGuidedTour = async () => {
    await apiRequest('/api/settings/tour-reset', { method: 'POST', body: '{}' });
    await refreshSession();
    onReplayTour();
  };

  const handleRevokeIntegration = async (kind: 'github' | 'sonarqube' | 'llm') => {
    await apiRequest(`/api/integrations/${kind}`, { method: 'DELETE' });
    setNotice(`Revoked ${kind} credentials.`);
  };

  return (
    <div className="page">
      <PageHead>
        <div>
          <h1 className="page-title"><Wave>Settings</Wave></h1>
        </div>
        <button
          type="button"
          onClick={handleReplayGuidedTour}
          className="btn btn-quiet"
        >
          <Sparkles className="h-3.5 w-3.5 text-brand-hi" /> Replay guided tour
        </button>
      </PageHead>

      {notice && (
        <div role="status" className="mb-5 border border-good/40 bg-good/10 px-4 py-3 text-xs text-good rounded-xl">
          {notice}
        </div>
      )}

      <StatePanel loading={loading} error={error} onRetry={loadSettings}>
        {prefs && (
          <div className="space-y-6">
            {/* Profile, Email me when & Schedule */}
            <form onSubmit={handleSavePreferences} className="card space-y-6 p-6">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="set-name" className="block text-xs text-mute">
                    Display name
                  </label>
                  <input
                    id="set-name"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="mt-1.5 w-full border border-line bg-well px-3.5 py-2 text-sm text-ink rounded-xl"
                  />
                </div>
                <div>
                  <label htmlFor="set-gh-owner" className="block text-xs text-mute">
                    Default GitHub owner
                  </label>
                  <input
                    id="set-gh-owner"
                    type="text"
                    value={defaultOwner}
                    onChange={(e) => setDefaultOwner(e.target.value)}
                    placeholder="your-github-username"
                    className="mt-1.5 w-full border border-line bg-well px-3.5 py-2 text-sm text-ink rounded-xl"
                  />
                </div>
              </div>

              <div className="border-t border-line pt-5">
                <div className="flex items-center gap-2 text-brand-hi">
                  <Bell className="h-4 w-4" />
                  <h2 className="text-sm font-semibold text-ink">
                    Email me when
                  </h2>
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-3 text-xs">
                  <label className="flex items-center gap-2 border border-line bg-well p-3 rounded-xl">
                    <input
                      type="checkbox"
                      checked={prefs.emailNightFinished}
                      onChange={(e) =>
                        setPrefs({ ...prefs, emailNightFinished: e.target.checked })
                      }
                      className="accent-brand"
                    />
                    Night finished
                  </label>
                  <label className="flex items-center gap-2 border border-line bg-well p-3 rounded-xl">
                    <input
                      type="checkbox"
                      checked={prefs.emailNeedsYou}
                      onChange={(e) => setPrefs({ ...prefs, emailNeedsYou: e.target.checked })}
                      className="accent-brand"
                    />
                    Needs you
                  </label>
                  <label className="flex items-center gap-2 border border-line bg-well p-3 rounded-xl">
                    <input
                      type="checkbox"
                      checked={prefs.emailBudgetReached}
                      onChange={(e) =>
                        setPrefs({ ...prefs, emailBudgetReached: e.target.checked })
                      }
                      className="accent-brand"
                    />
                    Budget reached
                  </label>
                </div>
              </div>

              <div className="border-t border-line pt-5">
                <div className="flex items-center gap-2 text-brand-hi">
                  <CalendarClock className="h-4 w-4" />
                  <h2 className="text-sm font-semibold text-ink">
                    Repeat every night
                  </h2>
                </div>
                <p className="mt-2 max-w-[70ch] text-sm text-warn">
                  Automatic starts aren’t running yet. You can save your preferred time, but for now you still start each shift yourself.
                </p>
                <div className="mt-3 grid items-end gap-3 sm:grid-cols-3">
                  <label className="flex min-h-11 items-center gap-2.5 text-sm">
                    <input type="checkbox" checked={prefs.scheduleEnabled} onChange={(e) => setPrefs({ ...prefs, scheduleEnabled: e.target.checked })} />
                    Start a shift every night
                  </label>
                  <label className="text-xs text-mute">
                    Start at
                    <input
                      type="time"
                      value={cronToTime(prefs.scheduleCron) ?? ''}
                      onChange={(e) => e.target.value && setPrefs({ ...prefs, scheduleCron: timeToCron(e.target.value) })}
                      className="mt-1.5 w-full border bg-well px-3 text-sm text-ink rounded-xl"
                    />
                    {cronToTime(prefs.scheduleCron) === null && <span className="mt-1 block">Custom schedule: {prefs.scheduleCron}</span>}
                  </label>
                  <label className="text-xs text-mute">
                    Run for
                    <select
                      value={prefs.scheduleWindowMinutes}
                      onChange={(e) => setPrefs({ ...prefs, scheduleWindowMinutes: Number(e.target.value) })}
                      className="mt-1.5 w-full border bg-well px-3 text-sm text-ink rounded-xl"
                    >
                      {[...new Set([60, 120, 180, 240, 300, 360, 420, 480, 540, 600, 660, 720, prefs.scheduleWindowMinutes])].sort((x, y) => x - y).map((m) => <option key={m} value={m}>{duration(m * 60_000)}</option>)}
                    </select>
                  </label>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  className="btn btn-primary"
                >
                  Save preferences
                </button>
              </div>
            </form>

            {/* Connected Accounts & Policy */}
            <section className="card p-6">
              <div className="flex items-center gap-2 text-brand-hi">
                <Shield className="h-4 w-4" />
                <h2 className="text-base font-semibold text-ink">
                  Connected accounts
                </h2>
              </div>
              <div className="mt-4 flex flex-wrap gap-3">
                <Link
                  to="/repositories"
                  className="btn btn-quiet"
                >
                  Edit repository and accounts
                </Link>
                <button
                  type="button"
                  onClick={() => handleRevokeIntegration('github')}
                  className="border border-bad/50 px-3 py-2 text-xs text-bad rounded-xl"
                >
                  Revoke GitHub token
                </button>
                <button
                  type="button"
                  onClick={() => handleRevokeIntegration('sonarqube')}
                  className="border border-bad/50 px-3 py-2 text-xs text-bad rounded-xl"
                >
                  Revoke SonarQube token
                </button>
              </div>
            </section>

            {/* Developer mode Gate */}
            <section className="card p-6">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-brand-hi">
                  <Lock className="h-4 w-4" />
                  <h2 className="text-base font-semibold text-ink">
                    Developer mode
                  </h2>
                </div>
                <span className="text-xs text-brand-hi">
                  {user?.developerModeEnabled ? 'On' : 'Off'}
                </span>
              </div>
              <form onSubmit={handleUnlockDeveloperMode} className="mt-4 flex flex-col gap-3 sm:flex-row">
                {!user?.developerModeEnabled &&
                  (user?.hasPassword ? (
                    <input
                      type="password"
                      required
                      value={devPassword}
                      onChange={(e) => setDevPassword(e.target.value)}
                      placeholder="Re-enter password to enable Developer mode"
                      className="flex-1 border border-line bg-well px-3.5 py-2 text-xs text-ink rounded-xl"
                    />
                  ) : (
                    <input
                      type="text"
                      required
                      value={devGithubHandle}
                      onChange={(e) => setDevGithubHandle(e.target.value)}
                      placeholder={`Confirm GitHub handle (@${user?.githubUsername || ''})`}
                      className="flex-1 border border-line bg-well px-3.5 py-2 text-xs text-ink rounded-xl"
                    />
                  ))}
                <button
                  type="submit"
                  className="btn btn-primary"
                >
                  {user?.developerModeEnabled ? 'Turn off' : 'Turn on'}
                </button>
              </form>
            </section>

            {/* Change password (with OwlPasswordMeter) */}
            <section className="card p-6">
              <div className="flex items-center gap-2 text-brand-hi">
                <KeyRound className="h-4 w-4" />
                <h2 className="text-base font-semibold text-ink">
                  {user?.hasPassword ? 'Change password' : 'Set a password'}
                </h2>
              </div>
              <form onSubmit={handleChangePassword} className="mt-4 space-y-4">
                {user?.hasPassword && (
                  <input
                    type="password"
                    required
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Current password"
                    className="w-full border border-line bg-well px-3.5 py-2 text-sm text-ink rounded-xl"
                  />
                )}
                <input
                  type="password"
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="New password"
                  className="w-full border border-line bg-well px-3.5 py-2 text-sm text-ink rounded-xl"
                />
                <OwlPasswordMeter
                  password={newPassword}
                  userInputs={[user?.email || '', user?.displayName || '']}
                />
                <button
                  type="submit"
                  disabled={!pwdStrength.submittable}
                  className="btn btn-primary"
                >
                  Update password
                </button>
              </form>
            </section>

            {/* Session & Account Deletion */}
            <section className="card-in border-bad/40 p-6">
              <h2 className="text-sm font-semibold text-bad">
                Sign out or delete
              </h2>
              <div className="mt-4 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={async () => {
                    await logoutAll();
                    navigate('/');
                  }}
                  className="btn btn-quiet"
                >
                  Log out of all devices
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (
                      window.confirm(
                        'Delete your Vigilante account and permanently erase all data?',
                      )
                    ) {
                      await apiRequest('/api/auth/account', { method: 'DELETE' });
                      await refreshSession();
                      navigate('/');
                    }
                  }}
                  className="border border-bad bg-bad/10 px-4 py-2 text-xs font-semibold text-bad rounded-xl"
                >
                  Delete account &amp; data
                </button>
              </div>
            </section>
          </div>
        )}
      </StatePanel>
    </div>
  );
};
