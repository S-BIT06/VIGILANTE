import type { FastifyReply, FastifyRequest } from 'fastify';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { VigilanteDb } from '../db/index.js';
import { sessions, users } from '../db/schema.js';
import { hashToken } from './crypto.js';
import { config } from '../config.js';

export const SESSION_COOKIE_NAME = 'vigilante_sid';
export const CSRF_COOKIE_NAME = 'vigilante_csrf';

export interface AuthContext {
  userId: string;
  sessionId: string;
  csrfToken: string;
  user: typeof users.$inferSelect;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

export function setAuthCookies(
  reply: FastifyReply,
  rawSessionToken: string,
  csrfToken: string,
  rememberMe: boolean,
) {
  const maxAge = rememberMe ? 60 * 60 * 24 * 30 : 60 * 60 * 24 * 2;
  reply.setCookie(SESSION_COOKIE_NAME, rawSessionToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.secureCookies,
    path: '/',
    maxAge,
  });
  reply.setCookie(CSRF_COOKIE_NAME, csrfToken, {
    httpOnly: false,
    sameSite: 'lax',
    secure: config.secureCookies,
    path: '/',
    maxAge,
  });
}

export function clearAuthCookies(reply: FastifyReply) {
  reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
  reply.clearCookie(CSRF_COOKIE_NAME, { path: '/' });
}

export async function authenticateRequest(
  db: VigilanteDb,
  request: FastifyRequest,
): Promise<AuthContext | null> {
  const rawToken = request.cookies?.[SESSION_COOKIE_NAME];
  if (!rawToken) return null;

  const tokenHash = hashToken(rawToken);
  const nowIso = new Date().toISOString();

  const sessionRows = await db
    .select()
    .from(sessions)
    .where(
      and(
        eq(sessions.tokenHash, tokenHash),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, nowIso),
      ),
    )
    .limit(1);

  const session = sessionRows[0];
  if (!session) return null;

  const userRows = await db
    .select()
    .from(users)
    .where(and(eq(users.id, session.userId), isNull(users.deletedAt)))
    .limit(1);

  const user = userRows[0];
  if (!user) return null;

  await db
    .update(sessions)
    .set({ lastSeenAt: nowIso })
    .where(eq(sessions.id, session.id));

  return {
    userId: user.id,
    sessionId: session.id,
    csrfToken: session.csrfToken,
    user,
  };
}

export function makeRequireAuth(db: VigilanteDb) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const auth = await authenticateRequest(db, request);
    if (!auth) {
      return reply.status(401).send({ error: 'Authentication required.' });
    }
    request.auth = auth;

    // Enforce CSRF verification on mutating requests for authenticated sessions
    const method = request.method.toUpperCase();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      const headerToken = request.headers['x-csrf-token'];
      if (typeof headerToken !== 'string' || headerToken !== auth.csrfToken) {
        return reply.status(403).send({ error: 'Invalid or missing CSRF token.' });
      }
    }
  };
}
