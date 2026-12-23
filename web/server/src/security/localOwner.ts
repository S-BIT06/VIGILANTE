import type { FastifyInstance, FastifyRequest } from 'fastify';
import { asc, isNull } from 'drizzle-orm';
import type { VigilanteDb } from '../db/index.js';
import { users } from '../db/schema.js';
import { config } from '../config.js';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME, authenticateRequest, setAuthCookies } from './authMiddleware.js';
import { createUserSession } from '../routes/auth.js';

let ownerIdPromise: Promise<string> | null = null;

/** The one account of a self-hosted install, made on first use. */
async function localOwnerId(db: VigilanteDb): Promise<string> {
  const rows = await db.select({ id: users.id }).from(users).where(isNull(users.deletedAt)).orderBy(asc(users.createdAt)).limit(1);
  if (rows[0]) return rows[0].id;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.insert(users).values({ id, displayName: 'Owner', gmailVerifiedAt: now, createdAt: now });
  return id;
}

/**
 * AUTH_MODE=local (the default of a production install): there is no sign-in. Any request without a
 * valid session gets one for the local owner, so the dashboard opens straight away. The session and
 * CSRF checks stay as they are: they keep other websites in the same browser from driving the app.
 * The app listens on 127.0.0.1 only, so only this machine reaches it.
 */
export function registerLocalOwner(app: FastifyInstance, db: VigilanteDb) {
  if (!config.localMode) return;
  app.addHook('onRequest', async (request: FastifyRequest, reply) => {
    if (!request.url.startsWith('/api/') || request.url.startsWith('/api/health')) return;
    if (await authenticateRequest(db, request)) return;
    ownerIdPromise ??= localOwnerId(db).finally(() => {
      ownerIdPromise = null;
    });
    const userId = await ownerIdPromise;
    const { rawToken, csrfToken } = await createUserSession(db, userId, true, request.headers['user-agent']);
    setAuthCookies(reply, rawToken, csrfToken, true);
    request.cookies[SESSION_COOKIE_NAME] = rawToken;
    request.cookies[CSRF_COOKIE_NAME] = csrfToken;
  });
}
