import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check, CheckCircle2, Edit3, Github, KeyRound, Loader2, Shield, Unplug } from 'lucide-react';
import { DEFAULT_MODEL_CATALOG, DEFAULT_SAFE_SONAR_RULES } from '@vigilante/shared';
import { apiRequest } from '../lib/api';
import { Wave } from '../components/ui/Motion';
import { PageHead } from '../components/layout/PageHead';
import { useAuth } from '../context/AuthContext';
import { shortDate } from '../lib/nightShift';
import { ruleLanguage, ruleMeaning } from '../lib/rules';
import { StatePanel } from '../components/ui/StatePanel';
import { useGithubOAuth } from '../lib/useGithubOAuth';

interface RepoRecord {
  id: string;
  githubOwner: string;
  githubName: string;
  fullName: string;
  selectedBranch: string;
  sonarProjectKey: string | null;
  sonarOrg: string | null;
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

const RepoSummary: React.FC<{
  repo: RepoRecord | undefined;
  integrations: IntegrationsState | null;
  lastScan: { status: string; createdAt: string } | null;
  onEdit: () => void;
}> = ({ repo, integrations, lastScan, onEdit }) => {
  if (!repo) {
    return (
      <section className="card p-8">
        <h2 className="text-lg font-medium">No repository yet</h2>
        <p className="mt-1 text-mute">Connect one and Vigilante can start fixing its small issues overnight.</p>
        <Link to="/setup" className="btn btn-primary mt-5">Open setup</Link>
      </section>
    );
  }
  const links = [
    { name: 'GitHub', on: integrations?.github.connected, detail: integrations?.github.username && `@${integrations.github.username}` },
    { name: 'SonarQube Cloud', on: integrations?.sonarqube.connected, detail: repo.sonarProjectKey },
    { name: 'Model', on: integrations?.llmDefault.connected, detail: integrations?.llmDefault.modelName },
  ];
  return (
    <section className="card p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-xl font-medium [overflow-wrap:anywhere]">{repo.fullName}</h2>
          <p className="mt-1 text-sm text-mute">
            Fixes start from {repo.selectedBranch}. {lastScan ? `Last pre-scan ${shortDate(lastScan.createdAt)}${lastScan.status === 'failed' ? ', failed' : ''}.` : 'Not pre-scanned yet.'}
          </p>
        </div>
        <button type="button" className="btn btn-quiet" onClick={onEdit}>Edit</button>
      </div>
      <ul className="mt-5 grid gap-3 sm:grid-cols-3">
        {links.map((l) => (
          <li key={l.name} className="flex items-center gap-3 rounded-2xl bg-raise p-4">
            {l.on ? <CheckCircle2 className="h-5 w-5 shrink-0 text-good" aria-hidden="true" /> : <Unplug className="h-5 w-5 shrink-0 text-warn" aria-hidden="true" />}
            <span className="min-w-0"><strong className="block font-medium">{l.name}</strong><small className="block truncate text-xs text-mute">{l.on ? l.detail || 'Connected' : 'Not connected'}</small></span>
          </li>
        ))}
      </ul>
      <h3 className="mt-6 font-medium">Allowed fixes</h3>
      <ul className="mt-2 flex flex-wrap gap-2">
        {repo.allowedRules.map((r) => <li key={r} className="rounded-xl bg-raise px-3 py-1.5 text-sm">{ruleMeaning(r)} <span className="text-xs text-mute">{ruleLanguage(r)}</span></li>)}
        {repo.allowedRules.length === 0 && <li className="text-sm text-mute">None allowed yet. Choose them when you start a shift.</li>}
      </ul>
    </section>
  );
};

export const SetupAndReposPage: React.FC<{ mode: 'setup' | 'repositories' }> = ({ mode }) => {
  const githubOAuth = useGithubOAuth();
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
  const [editing, setEditing] = useState(false);
  const [lastScan, setLastScan] = useState<{ status: string; createdAt: string } | null>(null);
  const [sonarToken, setSonarToken] = useState('');
  const [sonarProjectKey, setSonarProjectKey] = useState('');
  const [sonarOrg, setSonarOrg] = useState('');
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
      if (primary && mode === 'repositories') {
        const scan = await apiRequest<{ prescan: { status: string; createdAt: string } | null }>(`/api/prescans/latest?repositoryId=${primary.id}`).catch(() => null);
        setLastScan(scan?.prescan ?? null);
      }
      if (primary) {
        setOwnerInput(primary.githubOwner);
        setRepoInput(primary.githubName);
        setBranchInput(primary.selectedBranch);
        setSonarProjectKey(primary.sonarProjectKey || '');
        setSonarOrg(primary.sonarOrg || '');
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
  }, [user?.defaultGithubOwner, mode]);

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
            sonarOrg: sonarOrg || null,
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
            sonarOrg: sonarOrg || undefined,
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
    { num: 3, label: 'Repo and branch', done: repos.length > 0 },
    { num: 4, label: 'Model', done: Boolean(integrations?.llmDefault.connected) },
    { num: 5, label: 'Pre-scan', done: false },
  ];

  return (
    <div className="page">
      <PageHead>
        <div>
          <h1 className="page-title"><Wave>{mode === 'setup' ? 'Setup' : 'Repositories'}</Wave></h1>
        </div>
        {repos[0] && (
          <Link
            to={`/prescan?repoId=${repos[0].id}`}
            className="btn btn-primary"
          >
            Run pre-scan
          </Link>
        )}
      </PageHead>

      <StatePanel loading={loading} error={error} onRetry={loadData}>
        {mode === 'repositories' && !editing && (
          <RepoSummary repo={repos[0]} integrations={integrations} lastScan={lastScan} onEdit={() => setEditing(true)} />
        )}
        {(mode === 'setup' || editing) && (
        <>
        {mode === 'setup' && <div className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {stepsMeta.map((s) => {
            const active = mode === 'setup' && step === s.num;
            return (
              <button
                key={s.num}
                type="button"
                onClick={() => (mode === 'setup' ? setWizardStep(s.num) : undefined)}
                className={`card-in flex items-center gap-2 px-3 py-2.5 text-left ${
                  active ? 'border-brand bg-raise' : ''
                }`}
              >
                <span
                  className={`flex h-6 w-6 shrink-0 rounded-full items-center justify-center text-xs ${
                    s.done
                      ? 'bg-brand-hi/20 text-brand-hi'
                      : active
                      ? 'bg-brand text-on-brand font-bold'
                      : 'bg-line text-mute'
                  }`}
                >
                  {s.done ? <Check className="h-3 w-3" /> : s.num}
                </span>
                <span className="truncate text-xs text-ink">{s.label}</span>
              </button>
            );
          })}
        </div>}
        {editing && <button type="button" className="btn btn-quiet mb-5" onClick={() => setEditing(false)}>Done editing</button>}

        {feedback && (
          <div
            role="status"
            className={`mb-5 border px-4 py-3 text-xs rounded-xl ${
              feedback.kind === 'ok'
                ? 'border-good/40 bg-good/10 text-good'
                : 'border-bad/50 bg-bad/10 text-bad'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {busyMsg && (
          <div className="mb-5 flex items-center gap-2 border border-line-hi bg-well px-4 py-3 text-xs text-brand-hi rounded-xl">
            <Loader2 className="h-4 w-4 animate-spin" />
            {busyMsg}
          </div>
        )}

        <div className="space-y-6">
          {/* Step 1: GitHub */}
          {(mode === 'repositories' || step === 1) && (
            <section className="card p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Github className="h-5 w-5 text-brand-hi" />
                  <h2 className="text-lg font-semibold text-ink">
                    1. Connect GitHub
                  </h2>
                </div>
                {integrations?.github.connected && (
                  <span className="flex items-center gap-1.5 text-xs text-brand-hi">
                    <CheckCircle2 className="h-4 w-4" /> Connected as @{integrations.github.username}
                  </span>
                )}
              </div>
              <p className="mt-2 text-sm text-mute">
                Lets Vigilante read your repository’s checks and open pull requests. It can’t merge them.
              </p>

              <div className="mt-4 flex flex-wrap gap-3">
                {githubOAuth && (
                  <a
                    href="/api/auth/github"
                    className="btn btn-quiet inline-flex"
                  >
                    <Github className="h-4 w-4 text-brand-hi" />
                    {integrations?.github.connected ? 'Reconnect via GitHub OAuth' : 'Connect GitHub'}
                  </a>
                )}
                {mode === 'setup' && integrations?.github.connected && (
                  <button
                    type="button"
                    onClick={() => setWizardStep(2)}
                    className="btn btn-primary"
                  >
                    Continue to Step 2
                  </button>
                )}
              </div>

              <form onSubmit={handleSaveGithubToken} className="mt-5 border-t border-line pt-4">
                <label htmlFor="gh-pat" className="block text-xs text-mute">
                  {githubOAuth ? 'Or paste a fine-grained GitHub token' : 'Paste a fine-grained GitHub token'}
                </label>
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <input
                    id="gh-pat"
                    type="password"
                    value={ghPat}
                    onChange={(e) => setGhPat(e.target.value)}
                    placeholder="github_pat_..."
                    className="flex-1 border border-line bg-well px-3.5 py-2 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
                  />
                  <button
                    type="submit"
                    disabled={!ghPat.trim()}
                    className="btn btn-quiet disabled:opacity-40"
                  >
                    Save token
                  </button>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-mute">
                  Create it at github.com → Settings → Developer settings → Fine-grained tokens. Repository
                  access: only your fork of the target. Permissions: <strong>Contents</strong>,{' '}
                  <strong>Pull requests</strong> and <strong>Issues</strong>, all read and write (Issues is for
                  the label on each pull request). The night pushes fix branches to your fork and opens pull
                  requests there; it never merges.
                </p>
              </form>
            </section>
          )}

          {/* Step 2: SonarQube Cloud */}
          {(mode === 'repositories' || step === 2) && (
            <section className="card p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Shield className="h-5 w-5 text-brand-hi" />
                  <h2 className="text-lg font-semibold text-ink">
                    2. Connect SonarQube Cloud
                  </h2>
                </div>
                {integrations?.sonarqube.connected && (
                  <span className="text-xs text-brand-hi">
                    Token saved (••••{integrations.sonarqube.last4})
                  </span>
                )}
              </div>

              <form onSubmit={handleSaveSonar} className="mt-4 space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="sonar-token" className="block text-xs text-mute">
                      SonarQube Cloud token
                    </label>
                    <input
                      id="sonar-token"
                      type="password"
                      required={!integrations?.sonarqube.connected}
                      value={sonarToken}
                      onChange={(e) => setSonarToken(e.target.value)}
                      placeholder="squ_..."
                      className="mt-1.5 w-full border border-line bg-well px-3.5 py-2 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
                    />
                  </div>
                  <div>
                    <label htmlFor="sonar-key" className="block text-xs text-mute">
                      SonarQube project key
                    </label>
                    <input
                      id="sonar-key"
                      type="text"
                      value={sonarProjectKey}
                      onChange={(e) => setSonarProjectKey(e.target.value)}
                      placeholder="owner_repository"
                      className="mt-1.5 w-full border border-line bg-well px-3.5 py-2 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
                    />
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="btn btn-primary"
                  >
                    Check and save
                  </button>
                  {mode === 'setup' && integrations?.sonarqube.connected && (
                    <button
                      type="button"
                      onClick={() => setWizardStep(3)}
                      className="btn btn-quiet"
                    >
                      Next step
                    </button>
                  )}
                </div>
                <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed text-mute">
                  <li>Token: SonarQube Cloud → My Account → Security → Generate token.</li>
                  <li>
                    In the project, turn <strong>Automatic Analysis off</strong> (Administration → Analysis
                    Method): the night analyses each fix branch from GitHub Actions and waits for that exact
                    commit.
                  </li>
                  <li>
                    The repository needs <code>.github/workflows/sonar.yml</code> and a <code>SONAR_TOKEN</code>{' '}
                    Actions secret. The pre-scan tells you if either is missing.
                  </li>
                </ul>
              </form>
            </section>
          )}

          {/* Step 3: Repository & Branch (Defaults to logged-in GitHub account, 100% editable!) */}
          {(mode === 'repositories' || step === 3) && (
            <section className="card p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Edit3 className="h-5 w-5 text-brand-hi" />
                  <h2 className="text-lg font-semibold text-ink">
                    3. Repository and branch
                  </h2>
                </div>
                {user?.githubUsername && (
                  <span className="border border-line-hi bg-well px-2.5 py-1 text-xs text-brand-hi rounded-full">
                    Defaulted from GitHub (@{user.githubUsername})
                  </span>
                )}
              </div>

              {ghRepos.length > 0 && (
                <div className="mt-4">
                  <label htmlFor="gh-repo-picker" className="block text-xs text-mute">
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
                    className="mt-1.5 w-full border border-line bg-well px-3.5 py-2.5 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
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
                    <label htmlFor="repo-owner" className="block text-xs text-mute">
                      GitHub owner
                    </label>
                    <input
                      id="repo-owner"
                      type="text"
                      required
                      value={ownerInput}
                      onChange={(e) => setOwnerInput(e.target.value)}
                      placeholder={user?.defaultGithubOwner || 'octocat'}
                      className="mt-1.5 w-full border border-line bg-well px-3.5 py-2 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
                    />
                  </div>
                  <div>
                    <label htmlFor="repo-name" className="block text-xs text-mute">
                      Repository name
                    </label>
                    <input
                      id="repo-name"
                      type="text"
                      required
                      value={repoInput}
                      onChange={(e) => setRepoInput(e.target.value)}
                      placeholder="my-service"
                      className="mt-1.5 w-full border border-line bg-well px-3.5 py-2 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
                    />
                  </div>
                  <div>
                    <label htmlFor="repo-branch" className="block text-xs text-mute">
                      Base branch
                    </label>
                    <input
                      id="repo-branch"
                      type="text"
                      required
                      value={branchInput}
                      onChange={(e) => setBranchInput(e.target.value)}
                      placeholder="main"
                      className="mt-1.5 w-full border border-line bg-well px-3.5 py-2 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="repo-sonar-key" className="block text-xs text-mute">
                    SonarQube project key
                  </label>
                  <input
                    id="repo-sonar-key"
                    type="text"
                    value={sonarProjectKey}
                    onChange={(e) => setSonarProjectKey(e.target.value)}
                    placeholder={`${ownerInput || 'owner'}_${repoInput || 'repo'}`}
                    className="mt-1.5 w-full border border-line bg-well px-3.5 py-2 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
                  />
                </div>

                <div>
                  <label htmlFor="repo-sonar-org" className="block text-xs text-mute">
                    SonarQube organization key
                  </label>
                  <input
                    id="repo-sonar-org"
                    type="text"
                    value={sonarOrg}
                    onChange={(e) => setSonarOrg(e.target.value)}
                    placeholder={ownerInput || 'your-organization'}
                    className="mt-1.5 w-full border border-line bg-well px-3.5 py-2 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
                  />
                  <p className="mt-1 text-xs text-mute">
                    Shown in SonarQube Cloud under your organization's name. Leave empty to use the repository owner.
                  </p>
                </div>

                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="btn btn-primary"
                  >
                    Save repository
                  </button>
                  {mode === 'setup' && repos[0] && (
                    <button
                      type="button"
                      onClick={() => setWizardStep(4)}
                      className="btn btn-quiet"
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
            <section className="card p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <KeyRound className="h-5 w-5 text-brand-hi" />
                  <h2 className="text-lg font-semibold text-ink">
                    4. Model and key
                  </h2>
                </div>
                {integrations?.llmDefault.connected && (
                  <span className="text-xs text-brand-hi">
                    {integrations.llmDefault.modelName} (••••{integrations.llmDefault.last4})
                  </span>
                )}
              </div>

              <form onSubmit={handleSaveModel} className="mt-4 space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="model-preset" className="block text-xs text-mute">
                      Model
                    </label>
                    <select
                      id="model-preset"
                      value={`${modelProvider}:${modelName}`}
                      onChange={(e) => {
                        const [p, m] = e.target.value.split(':');
                        setModelProvider(p as 'openai' | 'anthropic' | 'gemini');
                        setModelName(m);
                      }}
                      className="mt-1.5 w-full border border-line bg-well px-3.5 py-2 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
                    >
                      {DEFAULT_MODEL_CATALOG.map((m) => (
                        <option key={m.id} value={`${m.provider}:${m.id}`}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="model-api-key" className="block text-xs text-mute">
                      API key (stored encrypted)
                    </label>
                    <input
                      id="model-api-key"
                      type="password"
                      required={!integrations?.llmDefault.connected}
                      value={modelApiKey}
                      onChange={(e) => setModelApiKey(e.target.value)}
                      placeholder="sk-..."
                      className="mt-1.5 w-full border border-line bg-well px-3.5 py-2 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
                    />
                  </div>
                </div>

                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="btn btn-primary"
                  >
                    Test and save
                  </button>
                  {mode === 'setup' && integrations?.llmDefault.connected && (
                    <button
                      type="button"
                      onClick={() => setWizardStep(5)}
                      className="btn btn-quiet"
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
            <section className="card p-6">
              <h2 className="text-lg font-semibold text-ink">
                5. Run the pre-scan
              </h2>
              <p className="mt-2 text-sm text-mute">
                Before launching a night shift, Vigilante verifies repository access, SonarQube,
                model quota, CI, branch protection, workers, and exact safe issues.
              </p>
              <div className="mt-5">
                {repos[0] ? (
                  <button
                    type="button"
                    onClick={() => navigate(`/prescan?repoId=${repos[0].id}`)}
                    className="btn btn-primary"
                  >
                    Open pre-scan for {repos[0].fullName}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setWizardStep(3)}
                    className="btn btn-quiet"
                  >
                    Choose a repository in Step 3 first
                  </button>
                )}
              </div>
            </section>
          )}
        </div>
        </>
        )}
      </StatePanel>
    </div>
  );
};
