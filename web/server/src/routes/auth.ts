import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import {
  changePasswordSchema,
  DEFAULT_SAFE_SONAR_RULES,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
  type GlobalStatus,
  type PublicUser,
} from '@vigilante/shared';
import type { VigilanteDb } from '../db/index.js';
import {
  authTokens,
  encryptedCredentials,
  nightShifts,
  notificationPreferences,
  repositories,
  sessions,
  users,
} from '../db/schema.js';
import { config, emailDelivery } from '../config.js';
import { encryptSecret, hashToken, randomToken } from '../security/crypto.js';
import { hashPassword, isPasswordAcceptable, verifyPassword } from '../security/password.js';
import {
  authenticateRequest,
  clearAuthCookies,
  makeRequireAuth,
  setAuthCookies,
} from '../security/authMiddleware.js';
import { sendEmail } from '../services/email.js';
import {
  buildGitHubAuthorizeUrl,
  exchangeGitHubCode,
  fetchGitHubRepos,
  fetchGitHubUser,
} from '../services/github.js';

export function toPublicUser(user: typeof users.$inferSelect): PublicUser {
  return {
    id: user.id,
    email: user.email,
    gmailVerified: Boolean(user.gmailVerifiedAt),
    displayName: user.displayName,
    githubUsername: user.githubUsername,
    githubAvatarUrl: user.githubAvatarUrl,
    defaultGithubOwner: user.defaultGithubOwner,
    hasPassword: Boolean(user.passwordHash),
    developerModeEnabled: Boolean(user.developerModeEnabled),
    tourCompleted: Boolean(user.tourCompletedAt),
    createdAt: user.createdAt,
  };
}

export async function createUserSession(
  db: VigilanteDb,
  userId: string,
  rememberMe: boolean,
  userAgent?: string,
  ip?: string,
) {
  const rawToken = randomToken(32);
  const csrfToken = randomToken(24);
  const now = new Date();
  const expiresAt = new Date(
    now.getTime() + (rememberMe ? 30 : 2) * 24 * 60 * 60 * 1000,
  ).toISOString();

  await db.insert(sessions).values({
    id: crypto.randomUUID(),
    userId,
    tokenHash: hashToken(rawToken),
    csrfToken,
    rememberMe,
    expiresAt,
    lastSeenAt: now.toISOString(),
    userAgent: userAgent?.slice(0, 200) ?? null,
    ipHash: ip ? hashToken(ip) : null,
    createdAt: now.toISOString(),
  });

  return { rawToken, csrfToken };
}

export async function computeGlobalStatus(
  db: VigilanteDb,
  userId: string,
): Promise<GlobalStatus> {
  const userShifts = await db
    .select()
    .from(nightShifts)
    .where(eq(nightShifts.userId, userId))
    .orderBy(desc(nightShifts.createdAt))
    .limit(5);

  if (userShifts.some((s) => s.status === 'running' || s.status === 'pausing')) {
    return 'running';
  }
  if (userShifts.some((s) => s.status === 'needs_you')) {
    return 'needs_you';
  }
  if (userShifts[0]?.status === 'paused') {
    return 'paused';
  }
  return 'idle';
}

export async function seedDefaultGitHubRepositoryIfEmpty(
  db: VigilanteDb,
  userId: string,
  githubLogin: string,
  githubToken: string,
): Promise<void> {
  const existing = await db
    .select()
    .from(repositories)
    .where(eq(repositories.userId, userId))
    .limit(1);
  if (existing.length > 0) return;

  try {
    const ghRepos = await fetchGitHubRepos(githubToken);
    const owned =
      ghRepos.find((r) => r.owner.login.toLowerCase() === githubLogin.toLowerCase()) ??
      ghRepos[0];
    if (!owned) return;

    const now = new Date().toISOString();
    await db.insert(repositories).values({
      id: crypto.randomUUID(),
      userId,
      githubOwner: owned.owner.login,
      githubName: owned.name,
      fullName: owned.full_name,
      defaultBranch: owned.default_branch || 'main',
      selectedBranch: owned.default_branch || 'main',
      sonarProjectKey: null,
      sonarOrg: null,
      allowedRulesJson: JSON.stringify(DEFAULT_SAFE_SONAR_RULES),
      excludedPathsJson: JSON.stringify(['dist/**', 'node_modules/**', '**/*.test.*']),
      rejectedPatternsJson: JSON.stringify([]),
      isDefaultFromGithub: true,
      createdAt: now,
      updatedAt: now,
    });
  } catch {
    // User can still pick or type a repository manually in Setup / Repositories
  }
}

function resolveAppOrigin(headers: Record<string, string | string[] | undefined>): string {
  if (process.env.APP_BASE_URL) {
    return process.env.APP_BASE_URL.replace(/\/$/, '');
  }
  const origin = headers.origin;
  if (typeof origin === 'string' && origin.startsWith('http')) {
    return origin.replace(/\/$/, '');
  }
  const host = headers.host;
  if (typeof host === 'string' && host.length > 0) {
    return `http://${host}`;
  }
  return config.appBaseUrl;
}

export function registerAuthRoutes(app: FastifyInstance, db: VigilanteDb) {
  const requireAuth = makeRequireAuth(db);

  app.get('/api/auth/me', async (request, reply) => {
    const auth = await authenticateRequest(db, request);
    if (!auth) {
      return reply.send({ user: null, csrfToken: null, globalStatus: 'idle' });
    }
    const globalStatus = await computeGlobalStatus(db, auth.userId);
    return reply.send({
      user: toPublicUser(auth.user),
      csrfToken: auth.csrfToken,
      globalStatus,
    });
  });

  app.post(
    '/api/auth/signup',
    {
      config: {
        rateLimit: { max: 12, timeWindow: '15 minutes' },
      },
    },
    async (request, reply) => {
      const parsed = signupSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message || 'Invalid signup fields.',
        });
      }

      const { email, password, displayName } = parsed.data;
      const strength = isPasswordAcceptable(password, [email, displayName || '']);
      if (!strength.ok) {
        return reply.status(400).send({ error: strength.reason });
      }

      // No mail server in production (a self-hosted install): the first account on a fresh install
      // is its owner, and OWNER_EMAILS may name more. They are verified at once; nobody else may sign up.
      const ownerSignup = config.isProd && !emailDelivery();
      if (ownerSignup) {
        const anyUser = await db.select({ id: users.id }).from(users).limit(1);
        if (anyUser.length > 0 && !config.ownerEmails.includes(email)) {
          return reply.status(403).send({ error: 'Sign-ups are closed on this server. Ask its owner for access.' });
        }
      }

      const existing = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      // Non-enumerating response: always return the same generic message
      if (existing.length > 0) {
        return reply.status(200).send({
          message:
            'If this Gmail address is eligible, a one-time verification link has been sent.',
        });
      }

      const now = new Date().toISOString();
      const userId = crypto.randomUUID();
      const passwordHash = await hashPassword(password);

      await db.insert(users).values({
        id: userId,
        email,
        passwordHash,
        displayName: displayName || email.split('@')[0],
        gmailVerifiedAt: ownerSignup ? now : null,
        createdAt: now,
      });

      await db.insert(notificationPreferences).values({
        userId,
        updatedAt: now,
      });

      if (ownerSignup) {
        return reply.status(201).send({ message: 'Your account is ready. Sign in with your Gmail address and password.' });
      }

      const rawVerifyToken = randomToken(32);
      const verifyExpires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      await db.insert(authTokens).values({
        id: crypto.randomUUID(),
        userId,
        type: 'email_verify',
        tokenHash: hashToken(rawVerifyToken),
        expiresAt: verifyExpires,
        createdAt: now,
      });

      const verifyUrl = `${resolveAppOrigin(request.headers)}/verify-email?token=${rawVerifyToken}`;
      await sendEmail({
        to: email,
        subject: 'Verify your Vigilante account',
        text: `Verify your Gmail address to activate Vigilante:\n${verifyUrl}\n\nThis link expires in 24 hours.`,
        html: `<p>Verify your Gmail address to activate Vigilante:</p><p><a href="${verifyUrl}">Verify Email</a></p>`,
      });

      return reply.status(201).send({
        message:
          'If this Gmail address is eligible, a one-time verification link has been sent.',
      });
    },
  );

  app.get('/api/auth/verify-email', async (request, reply) => {
    const token = (request.query as { token?: string }).token;
    if (!token || token.length < 16) {
      return reply.status(400).send({ error: 'Invalid verification link.' });
    }

    const nowIso = new Date().toISOString();
    const rows = await db
      .select()
      .from(authTokens)
      .where(
        and(
          eq(authTokens.tokenHash, hashToken(token)),
          eq(authTokens.type, 'email_verify'),
          isNull(authTokens.usedAt),
          gt(authTokens.expiresAt, nowIso),
        ),
      )
      .limit(1);

    const record = rows[0];
    if (!record || !record.userId) {
      return reply.status(400).send({ error: 'Verification link is invalid or expired.' });
    }

    await db
      .update(authTokens)
      .set({ usedAt: nowIso })
      .where(eq(authTokens.id, record.id));
    await db
      .update(users)
      .set({ gmailVerifiedAt: nowIso })
      .where(eq(users.id, record.userId));

    return reply.send({ verified: true, message: 'Email verified. You can now log in.' });
  });

  app.post(
    '/api/auth/login',
    {
      config: {
        rateLimit: { max: 20, timeWindow: '15 minutes' },
      },
    },
    async (request, reply) => {
      const parsed = loginSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Invalid email or password.' });
      }

      const { email, password, rememberMe } = parsed.data;
      const rows = await db
        .select()
        .from(users)
        .where(and(eq(users.email, email), isNull(users.deletedAt)))
        .limit(1);
      const user = rows[0];

      // Always verify against a dummy hash if missing to avoid timing enumeration
      if (!user || !user.passwordHash) {
        return reply.status(401).send({ error: 'Invalid email or password.' });
      }

      const valid = await verifyPassword(user.passwordHash, password);
      if (!valid) {
        return reply.status(401).send({ error: 'Invalid email or password.' });
      }

      if (!user.gmailVerifiedAt) {
        return reply.status(403).send({
          error: 'Verify your email using the one-time link before logging in.',
        });
      }

      const { rawToken, csrfToken } = await createUserSession(
        db,
        user.id,
        rememberMe,
        request.headers['user-agent'],
        request.ip,
      );
      setAuthCookies(reply, rawToken, csrfToken, rememberMe);

      const globalStatus = await computeGlobalStatus(db, user.id);
      return reply.send({
        user: toPublicUser(user),
        csrfToken,
        globalStatus,
      });
    },
  );

  // What the sign-in pages may offer: GitHub OAuth only when this server has an OAuth app.
  app.get('/api/auth/options', async (_request, reply) =>
    reply.send({ githubOAuth: Boolean(config.githubClientId && config.githubClientSecret) }),
  );

  app.get('/api/auth/github', async (_request, reply) => {
    if (!config.githubClientId || !config.githubClientSecret) {
      return reply.status(503).send({
        error:
          'GitHub OAuth is not configured on this server (missing GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET).',
      });
    }

    const state = randomToken(24);
    const now = new Date();
    await db.insert(authTokens).values({
      id: crypto.randomUUID(),
      userId: null,
      type: 'oauth_state',
      tokenHash: hashToken(state),
      expiresAt: new Date(now.getTime() + 10 * 60 * 1000).toISOString(),
      createdAt: now.toISOString(),
    });

    return reply.redirect(buildGitHubAuthorizeUrl(state));
  });

  app.get('/api/auth/github/callback', async (request, reply) => {
    const query = request.query as { code?: string; state?: string; error?: string };
    if (query.error || !query.code || !query.state) {
      return reply.redirect(`${config.appBaseUrl}/login?error=github_denied`);
    }

    const nowIso = new Date().toISOString();
    const stateRows = await db
      .select()
      .from(authTokens)
      .where(
        and(
          eq(authTokens.tokenHash, hashToken(query.state)),
          eq(authTokens.type, 'oauth_state'),
          isNull(authTokens.usedAt),
          gt(authTokens.expiresAt, nowIso),
        ),
      )
      .limit(1);

    const stateRec = stateRows[0];
    if (!stateRec) {
      return reply.redirect(`${config.appBaseUrl}/login?error=github_state_invalid`);
    }

    await db.update(authTokens).set({ usedAt: nowIso }).where(eq(authTokens.id, stateRec.id));

    try {
      const ghToken = await exchangeGitHubCode(query.code);
      const ghUser = await fetchGitHubUser(ghToken);
      const ghIdStr = String(ghUser.id);

      // Check if an authenticated user is linking GitHub or logging in fresh
      const existingAuth = await authenticateRequest(db, request);
      let targetUser: typeof users.$inferSelect | undefined;

      if (existingAuth) {
        targetUser = existingAuth.user;
      } else {
        const byGh = await db
          .select()
          .from(users)
          .where(and(eq(users.githubUserId, ghIdStr), isNull(users.deletedAt)))
          .limit(1);
        targetUser = byGh[0];
      }

      if (!targetUser) {
        const userId = crypto.randomUUID();
        const createdUser = {
          id: userId,
          email: ghUser.email ? ghUser.email.toLowerCase() : null,
          gmailVerifiedAt: ghUser.email ? nowIso : null,
          passwordHash: null,
          displayName: ghUser.name || ghUser.login,
          githubUserId: ghIdStr,
          githubUsername: ghUser.login,
          githubAvatarUrl: ghUser.avatar_url,
          defaultGithubOwner: ghUser.login,
          developerModeEnabled: false,
          tourCompletedAt: null,
          createdAt: nowIso,
          deletedAt: null,
        };
        await db.insert(users).values(createdUser);
        await db.insert(notificationPreferences).values({ userId, updatedAt: nowIso });
        targetUser = createdUser;
      } else {
        await db
          .update(users)
          .set({
            githubUserId: ghIdStr,
            githubUsername: ghUser.login,
            githubAvatarUrl: ghUser.avatar_url,
            defaultGithubOwner: targetUser.defaultGithubOwner || ghUser.login,
          })
          .where(eq(users.id, targetUser.id));
      }

      // Encrypt and store/update GitHub OAuth credential
      const encrypted = encryptSecret(ghToken);
      await db
        .delete(encryptedCredentials)
        .where(
          and(
            eq(encryptedCredentials.userId, targetUser.id),
            eq(encryptedCredentials.kind, 'github_oauth'),
          ),
        );
      await db.insert(encryptedCredentials).values({
        id: crypto.randomUUID(),
        userId: targetUser.id,
        kind: 'github_oauth',
        provider: 'github',
        modelName: ghUser.login,
        customEndpoint: null,
        ciphertext: encrypted.ciphertext,
        iv: encrypted.iv,
        authTag: encrypted.authTag,
        last4: encrypted.last4,
        updatedAt: nowIso,
      });

      // Default target repository to logged-in GitHub account (editable anytime)
      await seedDefaultGitHubRepositoryIfEmpty(db, targetUser.id, ghUser.login, ghToken);

      if (!existingAuth) {
        const { rawToken, csrfToken } = await createUserSession(
          db,
          targetUser.id,
          true,
          request.headers['user-agent'],
          request.ip,
        );
        setAuthCookies(reply, rawToken, csrfToken, true);
      }

      return reply.redirect(`${config.appBaseUrl}/dashboard`);
    } catch {
      return reply.redirect(`${config.appBaseUrl}/login?error=github_oauth_failed`);
    }
  });

  app.post('/api/auth/logout', { preHandler: [requireAuth] }, async (request, reply) => {
    const nowIso = new Date().toISOString();
    await db
      .update(sessions)
      .set({ revokedAt: nowIso })
      .where(eq(sessions.id, request.auth!.sessionId));
    clearAuthCookies(reply);
    return reply.send({ ok: true });
  });

  app.post('/api/auth/logout-all', { preHandler: [requireAuth] }, async (request, reply) => {
    const nowIso = new Date().toISOString();
    await db
      .update(sessions)
      .set({ revokedAt: nowIso })
      .where(eq(sessions.userId, request.auth!.userId));
    clearAuthCookies(reply);
    return reply.send({ ok: true });
  });

  app.post(
    '/api/auth/forgot-password',
    {
      config: {
        rateLimit: { max: 10, timeWindow: '15 minutes' },
      },
    },
    async (request, reply) => {
      const email = ((request.body as { email?: string })?.email || '').trim().toLowerCase();
      const genericMsg =
        'If an account exists for that email, a single-use password reset link has been sent.';

      if (!email) {
        return reply.send({ message: genericMsg });
      }

      const rows = await db
        .select()
        .from(users)
        .where(and(eq(users.email, email), isNull(users.deletedAt)))
        .limit(1);
      const user = rows[0];
      if (!user) {
        return reply.send({ message: genericMsg });
      }

      const rawReset = randomToken(32);
      const now = new Date();
      await db.insert(authTokens).values({
        id: crypto.randomUUID(),
        userId: user.id,
        type: 'password_reset',
        tokenHash: hashToken(rawReset),
        expiresAt: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
        createdAt: now.toISOString(),
      });

      const resetUrl = `${resolveAppOrigin(request.headers)}/reset-password?token=${rawReset}`;
      await sendEmail({
        to: email,
        subject: 'Reset your Vigilante password',
        text: `Reset your password using this single-use link (valid for 1 hour):\n${resetUrl}`,
        html: `<p>Reset your password using this single-use link (valid for 1 hour):</p><p><a href="${resetUrl}">Reset Password</a></p>`,
      });

      return reply.send({ message: genericMsg });
    },
  );

  app.post('/api/auth/reset-password', async (request, reply) => {
    const parsed = resetPasswordSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid reset request.' });
    }

    const strength = isPasswordAcceptable(parsed.data.password);
    if (!strength.ok) {
      return reply.status(400).send({ error: strength.reason });
    }

    const nowIso = new Date().toISOString();
    const rows = await db
      .select()
      .from(authTokens)
      .where(
        and(
          eq(authTokens.tokenHash, hashToken(parsed.data.token)),
          eq(authTokens.type, 'password_reset'),
          isNull(authTokens.usedAt),
          gt(authTokens.expiresAt, nowIso),
        ),
      )
      .limit(1);

    const record = rows[0];
    if (!record || !record.userId) {
      return reply.status(400).send({ error: 'Reset link is invalid or expired.' });
    }

    const newHash = await hashPassword(parsed.data.password);
    await db.update(authTokens).set({ usedAt: nowIso }).where(eq(authTokens.id, record.id));
    await db
      .update(users)
      .set({ passwordHash: newHash, gmailVerifiedAt: nowIso })
      .where(eq(users.id, record.userId));
    await db
      .update(sessions)
      .set({ revokedAt: nowIso })
      .where(eq(sessions.userId, record.userId));

    return reply.send({ ok: true, message: 'Password updated. Please log in.' });
  });

  app.post('/api/auth/change-password', { preHandler: [requireAuth] }, async (request, reply) => {
    const parsed = changePasswordSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message || 'Invalid input.' });
    }

    const user = request.auth!.user;
    if (user.passwordHash) {
      const ok = await verifyPassword(user.passwordHash, parsed.data.currentPassword);
      if (!ok) {
        return reply.status(401).send({ error: 'Current password is incorrect.' });
      }
    }

    const strength = isPasswordAcceptable(parsed.data.newPassword, [
      user.email || '',
      user.displayName,
    ]);
    if (!strength.ok) {
      return reply.status(400).send({ error: strength.reason });
    }

    const newHash = await hashPassword(parsed.data.newPassword);
    await db
      .update(users)
      .set({ passwordHash: newHash })
      .where(eq(users.id, user.id));

    return reply.send({ ok: true });
  });

  app.delete('/api/auth/account', { preHandler: [requireAuth] }, async (request, reply) => {
    await db.delete(users).where(eq(users.id, request.auth!.userId));
    clearAuthCookies(reply);
    return reply.send({ ok: true });
  });
}
