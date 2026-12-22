import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check, CheckCircle2, Edit3, Github, KeyRound, Loader2, Shield } from 'lucide-react';
import { DEFAULT_MODEL_CATALOG, DEFAULT_SAFE_SONAR_RULES } from '@vigilante/shared';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { StatePanel } from '../components/ui/StatePanel';

interface RepoRecord {
  id: string;
  githubOwner: string;
  githubName: string;
  fullName: string;
  selectedBranch: string;
  sonarProjectKey: string | null;
  allowedRules: string[];
  excludedPaths: string[];
  isDefaultFromGithub: boolean;
}

interface IntegrationsState {
  github: { connected: boolean; username?: string; last4?: string };
  sonarqube: { connected: boolean; last4?: string };
  llmDefault: { connected: boolean; provider?: string; modelName?: string; last4?: string };
}

interface GitHubRepoOption {
  id: number;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
}

export const SetupAndReposPage: React.FC<{ mode: 'setup' | 'repositories' }> = ({ mode }) => {
  const { user, refreshSession } = useAuth();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [integrations, setIntegrations] = useState<IntegrationsState | null>(null);
  const [repos, setRepos] = useState<RepoRecord[]>([]);
  const [ghRepos, setGhRepos] = useState<GitHubRepoOption[]>([]);
  const [suggestedDefault, setSuggestedDefault] = useState<string | null>(null);

  // Resumable wizard step (1..5) persisted per user in localStorage
  const stepStorageKey = user ? `vigilante_setup_step_${user.id}` : 'vigilante_setup_step';
  const [step, setStep] = useState<number>(() => {
    const saved = Number(window.localStorage.getItem(stepStorageKey) || '1');
    return saved >= 1 && saved <= 5 ? saved : 1;
  });

  // Form states
  const [ghPat, setGhPat] = useState('');
  const [sonarToken, setSonarToken] = useState('');
  const [sonarProjectKey, setSonarProjectKey] = useState('');
  const [ownerInput, setOwnerInput] = useState('');
  const [repoInput, setRepoInput] = useState('');
  const [branchInput, setBranchInput] = useState('main');
  const [modelProvider, setModelProvider] = useState<'openai' | 'anthropic' | 'gemini'>('openai');
  const [modelName, setModelName] = useState('gpt-4o-mini');
  const [modelApiKey, setModelApiKey] = useState('');

  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const setWizardStep = (next: number) => {
    setStep(next);
    window.localStorage.setItem(stepStorageKey, String(next));
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [intRes, repoRes, ghRes] = await Promise.all([
        apiRequest<IntegrationsState>('/api/integrations'),
        apiRequest<{ repositories: RepoRecord[] }>('/api/repositories'),
        apiRequest<{
          connected: boolean;
          defaultGithubOwner: string | null;
          suggestedDefaultRepo?: string | null;
          repos: GitHubRepoOption[];
        }>('/api/github/repos').catch(() => ({
          connected: false,
          defaultGithubOwner: user?.defaultGithubOwner ?? null,
          suggestedDefaultRepo: null,
          repos: [],
        })),
      ]);

      setIntegrations(intRes);
      setRepos(repoRes.repositories);
      setGhRepos(ghRes.repos || []);
      setSuggestedDefault(ghRes.suggestedDefaultRepo ?? null);

      const primary = repoRes.repositories[0];
      if (primary) {
        setOwnerInput(primary.githubOwner);
        setRepoInput(primary.githubName);
        setBranchInput(primary.selectedBranch);
        setSonarProjectKey(primary.sonarProjectKey || '');
      } else if (ghRes.repos?.[0]) {
        setOwnerInput(ghRes.repos[0].owner);
        setRepoInput(ghRes.repos[0].name);
        setBranchInput(ghRes.repos[0].defaultBranch || 'main');
      } else if (user?.defaultGithubOwner) {
        setOwnerInput(user.defaultGithubOwner);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load repository configuration.');
    } finally {
      setLoading(false);
    }
  }, [user?.defaultGithubOwner]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSaveGithubToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyMsg('Verifying GitHub access…');
    setFeedback(null);
    try {
      await apiRequest('/api/integrations/github-token', {
        method: 'POST',
        body: JSON.stringify({ token: ghPat }),
      });
      setGhPat('');
      await refreshSession();
      await loadData();
      setFeedback({ kind: 'ok', text: 'GitHub connected and encrypted.' });
      if (mode === 'setup') setWizardStep(2);
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'GitHub check failed.' });
    } finally {
      setBusyMsg(null);
    }
  };

  const handleSaveSonar = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyMsg('Validating SonarQube Cloud token…');
    setFeedback(null);
    try {
      await apiRequest('/api/integrations/sonarqube', {
        method: 'POST',
        body: JSON.stringify({ token: sonarToken, projectKey: sonarProjectKey || undefined }),
      });
      setSonarToken('');
      await loadData();
      setFeedback({ kind: 'ok', text: 'SonarQube Cloud token verified & saved.' });
      if (mode === 'setup') setWizardStep(3);
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'SonarQube check failed.' });
    } finally {
      setBusyMsg(null);
    }
  };

  const handleSaveRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyMsg('Saving target repository…');
    setFeedback(null);
    try {
      const primary = repos[0];
      if (primary) {
        await apiRequest(`/api/repositories/${primary.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            githubOwner: ownerInput,
            githubName: repoInput,
            selectedBranch: branchInput,
            sonarProjectKey: sonarProjectKey || null,
          }),
        });
      } else {
        await apiRequest('/api/repositories', {
          method: 'POST',
          body: JSON.stringify({
            githubOwner: ownerInput,
            githubName: repoInput,
            selectedBranch: branchInput,
            defaultBranch: branchInput,
            sonarProjectKey: sonarProjectKey || undefined,
            allowedRules: [...DEFAULT_SAFE_SONAR_RULES],
            isDefaultFromGithub:
              Boolean(user?.defaultGithubOwner) &&
              ownerInput.toLowerCase() === user?.defaultGithubOwner?.toLowerCase(),
          }),
        });
      }
      await loadData();
      setFeedback({ kind: 'ok', text: `Target repository updated to ${ownerInput}/${repoInput} (${branchInput}).` });
      if (mode === 'setup') setWizardStep(4);
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Could not save repository.' });
    } finally {
      setBusyMsg(null);
    }
  };

  const handleSaveModel = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyMsg('Running tool-calling handshake…');
    setFeedback(null);
    try {
      await apiRequest('/api/integrations/llm', {
        method: 'POST',
        body: JSON.stringify({
          provider: modelProvider,
          modelName,
          apiKey: modelApiKey,
        }),
      });
      setModelApiKey('');
      await loadData();
      setFeedback({ kind: 'ok', text: `Model ${modelName} verified and encrypted.` });
      if (mode === 'setup') setWizardStep(5);
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Model connection failed.' });
    } finally {
      setBusyMsg(null);
    }
  };

  const stepsMeta = [
    { num: 1, label: 'Connect GitHub', done: Boolean(integrations?.github.connected) },
    { num: 2, label: 'SonarQube Cloud', done: Boolean(integrations?.sonarqube.connected) },
    { num: 3, label: 'Repo & Branch', done: repos.length > 0 },
    { num: 4, label: 'Choose Model', done: Boolean(integrations?.llmDefault.connected) },
    { num: 5, label: 'Pre-Scan', done: false },
  ];

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="font-mono-tabular text-[11px] uppercase tracking-[0.2em] text-[#8F703B]">
            {mode === 'setup' ? 'First-Time Setup Wizard' : 'Repository Target & Integrations'}
          </span>
          <h1 className="font-display mt-1 text-2xl tracking-[0.14em] text-[#F5F2EB]">
            {mode === 'setup' ? 'Configure Night Shift' : 'Repositories'}
          </h1>
        </div>
        {repos[0] && (
          <Link
            to={`/prescan?repoId=${repos[0].id}`}
            className="chamfer-sm gold-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
          >
            Run Pre-scan
          </Link>
        )}
      </div>

      <StatePanel loading={loading} error={error} onRetry={loadData}>
        {/* Wizard Progress Bar */}
        <div className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {stepsMeta.map((s) => {
            const active = mode === 'setup' && step === s.num;
            return (
              <button
                key={s.num}
                type="button"
                onClick={() => (mode === 'setup' ? setWizardStep(s.num) : undefined)}
                className={`hud-card flex items-center gap-2 px-3 py-2.5 text-left ${
                  active ? 'border-[#D4A24C] bg-[#111113]' : ''
                }`}
              >
                <span
                  className={`flex h-5 w-5 shrink-0 items-center justify-center font-mono-tabular text-[11px] ${
                    s.done
                      ? 'bg-[#34D399]/20 text-[#34D399]'
                      : active
                      ? 'bg-[#D4A24C] text-[#000000] font-bold'
                      : 'bg-[#22201C] text-[#9A968E]'
                  }`}
                >
                  {s.done ? <Check className="h-3 w-3" /> : s.num}
                </span>
                <span className="truncate text-xs text-[#F5F2EB]">{s.label}</span>
              </button>
            );
          })}
        </div>

        {feedback && (
          <div
            role="status"
            className={`mb-5 border px-4 py-3 text-xs ${
              feedback.kind === 'ok'
                ? 'border-[#34D399]/40 bg-[#34D399]/10 text-[#34D399]'
                : 'border-[#E05A5A]/50 bg-[#E05A5A]/10 text-[#E05A5A]'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {busyMsg && (
          <div className="mb-5 flex items-center gap-2 border border-[#3F3421] bg-[#09090B] px-4 py-3 font-mono-tabular text-xs text-[#FFD07B]">
            <Loader2 className="h-4 w-4 animate-spin" />
            {busyMsg}
          </div>
        )}

        <div className="space-y-6">
          {/* Step 1: GitHub */}
          {(mode === 'repositories' || step === 1) && (
            <section className="hud-panel chamfer-box p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Github className="h-5 w-5 text-[#D4A24C]" />
                  <h2 className="font-heading text-lg font-semibold text-[#F5F2EB]">
                    1. Connect GitHub
                  </h2>
                </div>
                {integrations?.github.connected && (
                  <span className="flex items-center gap-1.5 font-mono-tabular text-xs text-[#34D399]">
                    <CheckCircle2 className="h-4 w-4" /> Connected as @{integrations.github.username}
                  </span>
                )}
              </div>
              <p className="mt-2 text-sm text-[#9A968E]">
                Least-privilege access to inspect repository checks and open verified pull requests.
              </p>

              <div className="mt-4 flex flex-wrap gap-3">
                <a
                  href="/api/auth/github"
                  className="chamfer-sm obsidian-btn inline-flex items-center gap-2 px-4 py-2 text-xs uppercase tracking-[0.14em]"
                >
                  <Github className="h-4 w-4 text-[#FFD07B]" />
                  {integrations?.github.connected ? 'Reconnect via GitHub OAuth' : 'Connect with GitHub OAuth'}
                </a>
                {mode === 'setup' && integrations?.github.connected && (
                  <button
                    type="button"
                    onClick={() => setWizardStep(2)}
                    className="chamfer-sm gold-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
                  >
                    Continue to Step 2
                  </button>
                )}
              </div>

              <form onSubmit={handleSaveGithubToken} className="mt-5 border-t border-[#22201C] pt-4">
                <label htmlFor="gh-pat" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#8F703B]">
                  Or paste a fine-grained GitHub token
                </label>
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <input
                    id="gh-pat"
                    type="password"
                    value={ghPat}
                    onChange={(e) => setGhPat(e.target.value)}
                    placeholder="github_pat_..."
                    className="flex-1 border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!ghPat.trim()}
                    className="obsidian-btn px-4 py-2 text-xs uppercase tracking-[0.14em] disabled:opacity-40"
                  >
                    Save token
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* Step 2: SonarQube Cloud */}
          {(mode === 'repositories' || step === 2) && (
            <section className="hud-panel chamfer-box p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Shield className="h-5 w-5 text-[#D4A24C]" />
                  <h2 className="font-heading text-lg font-semibold text-[#F5F2EB]">
                    2. Connect SonarQube Cloud
                  </h2>
                </div>
                {integrations?.sonarqube.connected && (
                  <span className="font-mono-tabular text-xs text-[#34D399]">
                    Token saved (••••{integrations.sonarqube.last4})
                  </span>
                )}
              </div>

              <form onSubmit={handleSaveSonar} className="mt-4 space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="sonar-token" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                      SonarQube Cloud Token
                    </label>
                    <input
                      id="sonar-token"
                      type="password"
                      required={!integrations?.sonarqube.connected}
                      value={sonarToken}
                      onChange={(e) => setSonarToken(e.target.value)}
                      placeholder="squ_..."
                      className="mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="sonar-key" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                      SonarQube Project Key
                    </label>
                    <input
                      id="sonar-key"
                      type="text"
                      value={sonarProjectKey}
                      onChange={(e) => setSonarProjectKey(e.target.value)}
                      placeholder="owner_repository"
                      className="mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
                    />
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="chamfer-sm gold-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
                  >
                    Verify &amp; Save SonarQube
                  </button>
                  {mode === 'setup' && integrations?.sonarqube.connected && (
                    <button
                      type="button"
                      onClick={() => setWizardStep(3)}
                      className="obsidian-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
                    >
                      Next step
                    </button>
                  )}
                </div>
              </form>
            </section>
          )}

          {/* Step 3: Repository & Branch (Defaults to logged-in GitHub account, 100% editable!) */}
          {(mode === 'repositories' || step === 3) && (
            <section className="hud-panel chamfer-box p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Edit3 className="h-5 w-5 text-[#D4A24C]" />
                  <h2 className="font-heading text-lg font-semibold text-[#F5F2EB]">
                    3. Target Repository &amp; Branch
                  </h2>
                </div>
                {user?.githubUsername && (
                  <span className="border border-[#3F3421] bg-[#09090B] px-2.5 py-1 font-mono-tabular text-[11px] text-[#FFD07B]">
                    Defaulted from GitHub (@{user.githubUsername}) · Editable
                  </span>
                )}
              </div>

              {ghRepos.length > 0 && (
                <div className="mt-4">
                  <label htmlFor="gh-repo-picker" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                    Pick from your GitHub repositories {suggestedDefault ? `(Default: ${suggestedDefault})` : ''}
                  </label>
                  <select
                    id="gh-repo-picker"
                    value={`${ownerInput}/${repoInput}`}
                    onChange={(e) => {
                      const picked = ghRepos.find((r) => r.fullName === e.target.value);
                      if (picked) {
                        setOwnerInput(picked.owner);
                        setRepoInput(picked.name);
                        setBranchInput(picked.defaultBranch || 'main');
                      }
                    }}
                    className="mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2.5 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
                  >
                    <option value="/">— Select or edit manually below —</option>
                    {ghRepos.map((r) => (
                      <option key={r.id} value={r.fullName}>
                        {r.fullName} ({r.defaultBranch}) {r.private ? '[private]' : '[public]'}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <form onSubmit={handleSaveRepo} className="mt-4 space-y-4">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label htmlFor="repo-owner" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                      GitHub Owner / Org
                    </label>
                    <input
                      id="repo-owner"
                      type="text"
                      required
                      value={ownerInput}
                      onChange={(e) => setOwnerInput(e.target.value)}
                      placeholder={user?.defaultGithubOwner || 'octocat'}
                      className="mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="repo-name" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                      Repository Name
                    </label>
                    <input
                      id="repo-name"
                      type="text"
                      required
                      value={repoInput}
                      onChange={(e) => setRepoInput(e.target.value)}
                      placeholder="my-service"
                      className="mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="repo-branch" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                      Base Branch
                    </label>
                    <input
                      id="repo-branch"
                      type="text"
                      required
                      value={branchInput}
                      onChange={(e) => setBranchInput(e.target.value)}
                      placeholder="main"
                      className="mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="repo-sonar-key" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                    SonarQube Project Key
                  </label>
                  <input
                    id="repo-sonar-key"
                    type="text"
                    value={sonarProjectKey}
                    onChange={(e) => setSonarProjectKey(e.target.value)}
                    placeholder={`${ownerInput || 'owner'}_${repoInput || 'repo'}`}
                    className="mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
                  />
                </div>

                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="chamfer-sm gold-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
                  >
                    Save Repository Target
                  </button>
                  {mode === 'setup' && repos[0] && (
                    <button
                      type="button"
                      onClick={() => setWizardStep(4)}
                      className="obsidian-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
                    >
                      Next step
                    </button>
                  )}
                </div>
              </form>
            </section>
          )}

          {/* Step 4: Model Selection */}
          {(mode === 'repositories' || step === 4) && (
            <section className="hud-panel chamfer-box p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <KeyRound className="h-5 w-5 text-[#D4A24C]" />
                  <h2 className="font-heading text-lg font-semibold text-[#F5F2EB]">
                    4. Choose Model &amp; Key
                  </h2>
                </div>
                {integrations?.llmDefault.connected && (
                  <span className="font-mono-tabular text-xs text-[#34D399]">
                    {integrations.llmDefault.modelName} (••••{integrations.llmDefault.last4})
                  </span>
                )}
              </div>

              <form onSubmit={handleSaveModel} className="mt-4 space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="model-preset" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                      Model Preset (Default Preselected)
                    </label>
                    <select
                      id="model-preset"
                      value={`${modelProvider}:${modelName}`}
                      onChange={(e) => {
                        const [p, m] = e.target.value.split(':');
                        setModelProvider(p as 'openai' | 'anthropic' | 'gemini');
                        setModelName(m);
                      }}
                      className="mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
                    >
                      {DEFAULT_MODEL_CATALOG.map((m) => (
                        <option key={m.id} value={`${m.provider}:${m.id}`}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="model-api-key" className="block font-mono-tabular text-[11px] uppercase tracking-[0.14em] text-[#9A968E]">
                      Provider API Key (Encrypted at rest)
                    </label>
                    <input
                      id="model-api-key"
                      type="password"
                      required={!integrations?.llmDefault.connected}
                      value={modelApiKey}
                      onChange={(e) => setModelApiKey(e.target.value)}
                      placeholder="sk-..."
                      className="mt-1.5 w-full border border-[#22201C] bg-[#09090B] px-3.5 py-2 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="chamfer-sm gold-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
                  >
                    Test &amp; Save Model Key
                  </button>
                  {mode === 'setup' && integrations?.llmDefault.connected && (
                    <button
                      type="button"
                      onClick={() => setWizardStep(5)}
                      className="obsidian-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
                    >
                      Continue to Pre-scan
                    </button>
                  )}
                </div>
              </form>
            </section>
          )}

          {/* Step 5: Launch Pre-Scan */}
          {mode === 'setup' && step === 5 && (
            <section className="hud-panel chamfer-box p-6">
              <h2 className="font-heading text-lg font-semibold text-[#F5F2EB]">
                5. Run Pre-Scan Readiness Check
              </h2>
              <p className="mt-2 text-sm text-[#9A968E]">
                Before launching a night shift, Vigilante verifies repository access, SonarQube,
                model quota, CI, branch protection, workers, and exact safe issues.
              </p>
              <div className="mt-5">
                {repos[0] ? (
                  <button
                    type="button"
                    onClick={() => navigate(`/prescan?repoId=${repos[0].id}`)}
                    className="chamfer-sm gold-btn px-6 py-3 text-xs uppercase tracking-[0.16em]"
                  >
                    Open Pre-Scan for {repos[0].fullName}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setWizardStep(3)}
                    className="obsidian-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
                  >
                    Choose a repository in Step 3 first
                  </button>
                )}
              </div>
            </section>
          )}
        </div>
      </StatePanel>
    </div>
  );
};
