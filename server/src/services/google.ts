import { config } from '../config.js';

export interface GoogleUserProfile {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
  picture?: string;
}

/** Builds Google OAuth 2.0 consent URL using server callback route. */
export function buildGoogleAuthorizeUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: config.googleClientId,
    redirect_uri: `${config.apiBaseUrl}/api/auth/google/callback`,
    response_type: 'code',
    scope: 'openid email profile',
    access_type: 'offline',
    prompt: 'select_account',
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

/** Exchanges an authorization code with Google OAuth token endpoint. */
export async function exchangeGoogleCode(code: string): Promise<string> {
  const body = new URLSearchParams({
    code,
    client_id: config.googleClientId,
    client_secret: config.googleClientSecret,
    redirect_uri: `${config.apiBaseUrl}/api/auth/google/callback`,
    grant_type: 'authorization_code',
  });

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });

  if (!res.ok) {
    throw new Error(`Google OAuth token exchange failed (${res.status}).`);
  }

  const data = (await res.json()) as {
    access_token?: string;
    error_description?: string;
    error?: string;
  };
  if (!data.access_token) {
    throw new Error(data.error_description || data.error || 'Google did not return an access token.');
  }
  return data.access_token;
}

/** Fetches the authenticated Google OpenID Connect user profile. */
export async function fetchGoogleUser(accessToken: string): Promise<GoogleUserProfile> {
  const res = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch Google user profile (${res.status}).`);
  }
  return (await res.json()) as GoogleUserProfile;
}
