import { useEffect, useState } from 'react';

/** Whether this server has a GitHub OAuth app. A self-hosted install usually has not: the token field is used. */
export function useGithubOAuth(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let live = true;
    fetch('/api/auth/options', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : { githubOAuth: false }))
      .then((j: { githubOAuth?: boolean }) => live && setEnabled(Boolean(j.githubOAuth)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return enabled;
}
