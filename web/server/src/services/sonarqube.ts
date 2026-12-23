export interface SonarIssue {
  key: string;
  rule: string;
  message: string;
  component: string;
  filePath: string;
  line: number;
  severity: string;
  type: string;
}

function authHeaders(token: string) {
  const basic = Buffer.from(`${token}:`).toString('base64');
  return {
    Authorization: `Basic ${basic}`,
    Accept: 'application/json',
  };
}

export async function verifySonarQubeToken(
  token: string,
  projectKey?: string,
): Promise<{ valid: boolean; projectAccessible: boolean; error?: string }> {
  try {
    const authRes = await fetch('https://sonarcloud.io/api/authentication/validate', {
      headers: authHeaders(token),
    });
    if (!authRes.ok) {
      return { valid: false, projectAccessible: false, error: `SonarCloud HTTP ${authRes.status}` };
    }
    const authJson = (await authRes.json()) as { valid?: boolean };
    if (!authJson.valid) {
      return { valid: false, projectAccessible: false, error: 'SonarQube token was rejected.' };
    }

    if (!projectKey) {
      return { valid: true, projectAccessible: true };
    }

    const projRes = await fetch(
      `https://sonarcloud.io/api/components/show?component=${encodeURIComponent(projectKey)}`,
      { headers: authHeaders(token) },
    );
    return {
      valid: true,
      projectAccessible: projRes.ok,
      error: projRes.ok ? undefined : `Project ${projectKey} not accessible with this token.`,
    };
  } catch (err) {
    return {
      valid: false,
      projectAccessible: false,
      error: err instanceof Error ? err.message : 'Unable to reach sonarcloud.io',
    };
  }
}

export async function fetchSonarSafeIssues(params: {
  token: string;
  projectKey: string;
  branch?: string;
  allowedRules: string[];
  excludedPaths: string[];
}): Promise<SonarIssue[]> {
  const url = new URL('https://sonarcloud.io/api/issues/search');
  url.searchParams.set('componentKeys', params.projectKey);
  url.searchParams.set('statuses', 'OPEN,CONFIRMED,REOPENED');
  url.searchParams.set('ps', '100');
  if (params.branch) {
    url.searchParams.set('branch', params.branch);
  }
  if (params.allowedRules.length > 0) {
    url.searchParams.set('rules', params.allowedRules.join(','));
  }

  const res = await fetch(url.toString(), {
    headers: authHeaders(params.token),
  });
  if (!res.ok) {
    throw new Error(`SonarCloud issue query failed (${res.status}).`);
  }
  const data = (await res.json()) as {
    issues?: Array<{
      key: string;
      rule: string;
      message: string;
      component: string;
      line?: number;
      severity?: string;
      type?: string;
    }>;
  };

  return (data.issues ?? [])
    .map((issue) => {
      const colonIdx = issue.component.indexOf(':');
      const filePath = colonIdx >= 0 ? issue.component.slice(colonIdx + 1) : issue.component;
      return {
        key: issue.key,
        rule: issue.rule,
        message: issue.message,
        component: issue.component,
        filePath,
        line: issue.line ?? 1,
        severity: issue.severity ?? 'MINOR',
        type: issue.type ?? 'CODE_SMELL',
      };
    })
    .filter((issue) => {
      return !params.excludedPaths.some((pattern) => {
        const normalized = pattern.replace(/^\*+\//, '').replace(/\/\*+$/, '');
        return normalized ? issue.filePath.includes(normalized) : false;
      });
    });
}

export async function checkSonarQualityGate(params: {
  token: string;
  projectKey: string;
  branch?: string;
}): Promise<'OK' | 'WARN' | 'ERROR' | 'NONE'> {
  const url = new URL('https://sonarcloud.io/api/qualitygates/project_status');
  url.searchParams.set('projectKey', params.projectKey);
  if (params.branch) {
    url.searchParams.set('branch', params.branch);
  }
  const res = await fetch(url.toString(), {
    headers: authHeaders(params.token),
  });
  if (!res.ok) return 'NONE';
  const data = (await res.json()) as { projectStatus?: { status?: 'OK' | 'WARN' | 'ERROR' } };
  return data.projectStatus?.status ?? 'NONE';
}

export async function isSonarIssueGone(params: {
  token: string;
  issueKey: string;
}): Promise<boolean> {
  const url = new URL('https://sonarcloud.io/api/issues/search');
  url.searchParams.set('issues', params.issueKey);
  const res = await fetch(url.toString(), {
    headers: authHeaders(params.token),
  });
  if (!res.ok) return false;
  const data = (await res.json()) as {
    issues?: Array<{ status?: string }>;
  };
  const issue = data.issues?.[0];
  if (!issue) return true;
  return issue.status === 'CLOSED' || issue.status === 'RESOLVED';
}
