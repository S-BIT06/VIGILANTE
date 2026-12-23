import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Bell, CalendarClock, KeyRound, Lock, Shield, Sparkles } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { OwlPasswordMeter } from '../components/brand/OwlPasswordMeter';
import { evaluatePasswordStrength } from '../lib/passwordStrength';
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
  const [devEmailConfirm, setDevEmailConfirm] = useState('');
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
      setNotice('Profile, notifications, and recurring schedule saved.');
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
          emailConfirm: devEmailConfirm || undefined,
        }),
      });
      setDevPassword('');
      setDevGithubHandle('');
      setDevEmailConfirm('');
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

  const pwdStrength = evaluatePasswordStrength(newPassword);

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
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="font-mono-tabular text-[11px] uppercase tracking-[0.2em] text-[#8F703B]">
            Workspace Controls
          </span>
          <h1 className="font-display mt-1 text-2xl tracking-[0.14em] text-[#F5F2EB]">
            Settings
          </h1>
        </div>
        <button
          type="button"
          onClick={handleReplayGuidedTour}
          className="obsidian-btn flex items-center gap-2 px-4 py-2 text-xs uppercase tracking-[0.14em]"
        >
          <Sparkles className="h-3.5 w-3.5 text-[#D4A24C]" /> Replay guided tour
        </button>
      </div>

      {notice && (
        <div role="status" className="mb-5 border border-[#34D399]/40 bg-[#34D399]/10 px-4 py-3 text-xs text-[#34D399]">
          {notice}
        </div>
      )}

      <StatePanel loading={loading} error={error} onRetry={loadSettings}>
        {prefs && (
          <div className="space-y-6">
            {/* Profile, Email Notifications & Schedule */}
            <form onSubmit={handleSavePreferences} className="hud-panel chamfer-box space-y-6 p-6">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="set-name" className="block font-mono-tabular text-[11px] uppercase tracking-wider text-[#9A968E]">
                    Display Name
                  </label>
                  <input
                    id="set-name"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-sm text-[#F5F2EB]"
                  />
                </div>
                <div>
                  <label htmlFor="set-gh-owner" className="block font-mono-tabular text-[11px] uppercase tracking-wider text-[#9A968E]">
                    Default GitHub Owner (Editable)
                  </label>
                  <input
                    id="set-gh-owner"
                    type="text"
                    value={defaultOwner}
                    onChange={(e) => setDefaultOwner(e.target.value)}
                    placeholder="your-github-username"
                    className="mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-sm text-[#F5F2EB]"
                  />
                </div>
              </div>

              <div className="border-t border-[#22201C] pt-5">
                <div className="flex items-center gap-2 text-[#D4A24C]">
                  <Bell className="h-4 w-4" />
                  <h2 className="font-heading text-sm font-semibold uppercase tracking-wider text-[#F5F2EB]">
                    Email Notifications
                  </h2>
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-3 text-xs">
                  <label className="flex items-center gap-2 border border-[#22201C] bg-[#09090B] p-3">
                    <input
                      type="checkbox"
                      checked={prefs.emailNightFinished}
                      onChange={(e) =>
                        setPrefs({ ...prefs, emailNightFinished: e.target.checked })
                      }
                      className="accent-[#D4A24C]"
                    />
                    Night finished
                  </label>
                  <label className="flex items-center gap-2 border border-[#22201C] bg-[#09090B] p-3">
                    <input
                      type="checkbox"
                      checked={prefs.emailNeedsYou}
                      onChange={(e) => setPrefs({ ...prefs, emailNeedsYou: e.target.checked })}
                      className="accent-[#D4A24C]"
                    />
                    Needs you
                  </label>
                  <label className="flex items-center gap-2 border border-[#22201C] bg-[#09090B] p-3">
                    <input
                      type="checkbox"
                      checked={prefs.emailBudgetReached}
                      onChange={(e) =>
                        setPrefs({ ...prefs, emailBudgetReached: e.target.checked })
                      }
                      className="accent-[#D4A24C]"
                    />
                    Budget reached
                  </label>
                </div>
              </div>

              <div className="border-t border-[#22201C] pt-5">
                <div className="flex items-center gap-2 text-[#D4A24C]">
                  <CalendarClock className="h-4 w-4" />
                  <h2 className="font-heading text-sm font-semibold uppercase tracking-wider text-[#F5F2EB]">
                    Recurring Night Schedule
                  </h2>
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  <label className="flex items-center gap-2 border border-[#22201C] bg-[#09090B] p-3 text-xs">
                    <input
                      type="checkbox"
                      checked={prefs.scheduleEnabled}
                      onChange={(e) => setPrefs({ ...prefs, scheduleEnabled: e.target.checked })}
                      className="accent-[#D4A24C]"
                    />
                    Enable recurring nights
                  </label>
                  <input
                    type="text"
                    aria-label="Schedule cron expression"
                    value={prefs.scheduleCron}
                    onChange={(e) => setPrefs({ ...prefs, scheduleCron: e.target.value })}
                    className="font-mono-tabular border border-[#22201C] bg-[#09090B] px-3 py-2 text-xs text-[#F5F2EB]"
                  />
                  <input
                    type="number"
                    aria-label="Schedule window minutes"
                    value={prefs.scheduleWindowMinutes}
                    onChange={(e) =>
                      setPrefs({ ...prefs, scheduleWindowMinutes: Number(e.target.value) })
                    }
                    className="font-mono-tabular border border-[#22201C] bg-[#09090B] px-3 py-2 text-xs text-[#F5F2EB]"
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  className="chamfer-sm gold-btn px-5 py-2.5 text-xs uppercase tracking-[0.14em]"
                >
                  Save preferences
                </button>
              </div>
            </form>

            {/* Connected Accounts & Policy */}
            <section className="hud-panel chamfer-box p-6">
              <div className="flex items-center gap-2 text-[#D4A24C]">
                <Shield className="h-4 w-4" />
                <h2 className="font-heading text-base font-semibold text-[#F5F2EB]">
                  Connected Accounts &amp; Repository Policy
                </h2>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div className="hud-card flex items-center justify-between p-3 text-xs">
                  <div>
                    <div className="font-mono-tabular text-[11px] uppercase text-[#8F703B]">
                      GitHub OAuth
                    </div>
                    <div className="mt-0.5 text-[#F5F2EB]">
                      {user?.githubUsername ? `@${user.githubUsername}` : 'Not linked'}
                    </div>
                  </div>
                  <a
                    href="/api/auth/github"
                    className="obsidian-btn px-3 py-1.5 text-[11px] uppercase tracking-wider"
                  >
                    {user?.githubUsername ? 'Relink' : 'Connect'}
                  </a>
                </div>

                <div className="hud-card flex items-center justify-between p-3 text-xs">
                  <div>
                    <div className="font-mono-tabular text-[11px] uppercase text-[#8F703B]">
                      Google OAuth
                    </div>
                    <div className="mt-0.5 text-[#F5F2EB]">
                      {user?.googleConnected ? user.email || 'Connected' : 'Not linked'}
                    </div>
                  </div>
                  <a
                    href="/api/auth/google"
                    className="obsidian-btn px-3 py-1.5 text-[11px] uppercase tracking-wider"
                  >
                    {user?.googleConnected ? 'Relink' : 'Connect'}
                  </a>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap gap-3">
                <Link
                  to="/repositories"
                  className="obsidian-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
                >
                  Edit Repo &amp; Reconnect Accounts
                </Link>
                <button
                  type="button"
                  onClick={() => handleRevokeIntegration('github')}
                  className="border border-[#E05A5A]/50 px-3 py-2 text-xs text-[#E05A5A]"
                >
                  Revoke GitHub Token
                </button>
                <button
                  type="button"
                  onClick={() => handleRevokeIntegration('sonarqube')}
                  className="border border-[#E05A5A]/50 px-3 py-2 text-xs text-[#E05A5A]"
                >
                  Revoke SonarQube Token
                </button>
              </div>
            </section>

            {/* Developer Mode Gate */}
            <section className="hud-panel chamfer-box p-6">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-[#D4A24C]">
                  <Lock className="h-4 w-4" />
                  <h2 className="font-heading text-base font-semibold text-[#F5F2EB]">
                    Developer Mode
                  </h2>
                </div>
                <span className="font-mono-tabular text-xs text-[#FFD07B]">
                  {user?.developerModeEnabled ? 'UNLOCKED' : 'OFF BY DEFAULT'}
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
                      placeholder="Re-enter password to enable Developer Mode"
                      className="flex-1 border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-xs text-[#F5F2EB]"
                    />
                  ) : user?.githubUsername ? (
                    <input
                      type="text"
                      required
                      value={devGithubHandle}
                      onChange={(e) => setDevGithubHandle(e.target.value)}
                      placeholder={`Confirm GitHub handle (@${user.githubUsername})`}
                      className="flex-1 border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-xs text-[#F5F2EB]"
                    />
                  ) : (
                    <input
                      type="email"
                      required
                      value={devEmailConfirm}
                      onChange={(e) => setDevEmailConfirm(e.target.value)}
                      placeholder={`Confirm signed-in email (${user?.email || ''})`}
                      className="flex-1 border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-xs text-[#F5F2EB]"
                    />
                  ))}
                <button
                  type="submit"
                  className="chamfer-sm gold-btn px-5 py-2 text-xs uppercase tracking-[0.14em]"
                >
                  {user?.developerModeEnabled ? 'Disable Developer Mode' : 'Unlock Developer Mode'}
                </button>
              </form>
            </section>

            {/* Change Password (with OwlPasswordMeter) */}
            <section className="hud-panel chamfer-box p-6">
              <div className="flex items-center gap-2 text-[#D4A24C]">
                <KeyRound className="h-4 w-4" />
                <h2 className="font-heading text-base font-semibold text-[#F5F2EB]">
                  {user?.hasPassword ? 'Change Password' : 'Set Local Password'}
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
                    className="w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-sm text-[#F5F2EB]"
                  />
                )}
                <input
                  type="password"
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="New password"
                  className="w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-sm text-[#F5F2EB]"
                />
                <OwlPasswordMeter
                  password={newPassword}
                  userInputs={[user?.email || '', user?.displayName || '']}
                />
                <button
                  type="submit"
                  disabled={!pwdStrength.submittable}
                  className="chamfer-sm gold-btn px-5 py-2 text-xs uppercase tracking-[0.14em]"
                >
                  Update password
                </button>
              </form>
            </section>

            {/* Session & Account Deletion */}
            <section className="hud-card border-[#E05A5A]/40 p-6">
              <h2 className="font-heading text-sm font-semibold uppercase tracking-wider text-[#E05A5A]">
                Session &amp; Account Termination
              </h2>
              <div className="mt-4 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={async () => {
                    await logoutAll();
                    navigate('/');
                  }}
                  className="obsidian-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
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
                  className="border border-[#E05A5A] bg-[#E05A5A]/15 px-4 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-[#E05A5A]"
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
