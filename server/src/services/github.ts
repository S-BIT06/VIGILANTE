import { config } from '../config.js';

export interface GitHubUserProfile {
  id: number;
  login: string;
  name: string | null;
  avatar_url: string;
  email: string | null;
}

export interface GitHubRepoSummary {
  id: number;
  name: string;
  full_name: string;
  owner: { login: string };
  default_branch: string;
  private: boolean;
  html_url: string;
  updated_at: string;
}

export function buildGitHubAuthorizeUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: config.githubClientId,
    redirect_uri: `${config.apiBaseUrl}/api/auth/github/callback`,
    scope: 'read:user user:email read:org repo',
    state,
  });
  return `https://github.com/login/oauth/authorize?${params.toString()}`;
}

export async function exchangeGitHubCode(code: string): Promise<string> {
  const res = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      client_id: config.githubClientId,
      client_secret: config.githubClientSecret,
      code,
    }),
  });
  if (!res.ok) {
    throw new Error(`GitHub OAuth token exchange failed (${res.status}).`);
  }
  const data = (await res.json()) as { access_token?: string; error_description?: string };
  if (!data.access_token) {
    throw new Error(data.error_description || 'GitHub did not return an access token.');
  }
  return data.access_token;
}

export async function fetchGitHubUser(token: string): Promise<GitHubUserProfile> {
  const res = await fetch('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Vigilante-Agent',
    },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch GitHub profile (${res.status}).`);
  }
  return (await res.json()) as GitHubUserProfile;
}

export async function fetchGitHubRepos(token: string): Promise<GitHubRepoSummary[]> {
  const res = await fetch(
    'https://api.github.com/user/repos?sort=updated&per_page=100&affiliation=owner,collaborator,organization_member',
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Vigilante-Agent',
      },
    },
  );
  if (!res.ok) {
    throw new Error(`Failed to fetch GitHub repositories (${res.status}).`);
  }
  return (await res.json()) as GitHubRepoSummary[];
}

export async function fetchGitHubRepoCheck(
  token: string,
  owner: string,
  repo: string,
  branch: string,
): Promise<{
  accessible: boolean;
  defaultBranch: string;
  branchProtected: boolean | null;
  hasWorkflows: boolean;
}> {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Vigilante-Agent',
  };
  const repoRes = await fetch(`https://api.github.com/repos/${owner}/${repo}`, { headers });
  if (!repoRes.ok) {
    return {
      accessible: false,
      defaultBranch: branch,
      branchProtected: null,
      hasWorkflows: false,
    };
  }
  const repoData = (await repoRes.json()) as { default_branch?: string };

  let branchProtected: boolean | null = null;
  try {
    const branchRes = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/branches/${encodeURIComponent(branch)}`,
      { headers },
    );
    if (branchRes.ok) {
      const b = (await branchRes.json()) as { protected?: boolean };
      branchProtected = Boolean(b.protected);
    }
  } catch {
    branchProtected = null;
  }

  let hasWorkflows = false;
  try {
    const wfRes = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/actions/workflows`,
      { headers },
    );
    if (wfRes.ok) {
      const wf = (await wfRes.json()) as { total_count?: number };
      hasWorkflows = (wf.total_count ?? 0) > 0;
    }
  } catch {
    hasWorkflows = false;
  }

  return {
    accessible: true,
    defaultBranch: repoData.default_branch || branch,
    branchProtected,
    hasWorkflows,
  };
}

export async function openGitHubPullRequest(params: {
  token: string;
  owner: string;
  repo: string;
  head: string;
  base: string;
  title: string;
  body: string;
}): Promise<{ number: number; html_url: string }> {
  const res = await fetch(`https://api.github.com/repos/${params.owner}/${params.repo}/pulls`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Vigilante-Agent',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title: params.title,
      head: params.head,
      base: params.base,
      body: params.body,
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GitHub PR creation failed (${res.status}): ${errText}`);
  }
  return (await res.json()) as { number: number; html_url: string };
}

export async function fetchGitHubPullRequestStatus(
  token: string,
  owner: string,
  repo: string,
  prNumber: number,
): Promise<'ready' | 'merged' | 'closed'> {
  const res = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/pulls/${prNumber}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Vigilante-Agent',
      },
    },
  );
  if (!res.ok) return 'ready';
  const data = (await res.json()) as { state?: string; merged?: boolean };
  if (data.merged) return 'merged';
  if (data.state === 'closed') return 'closed';
  return 'ready';
}
