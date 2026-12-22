import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import type { VigilanteDb } from '../db/index.js';
import { notificationPreferences, notifications, users } from '../db/schema.js';
import { makeRequireAuth } from '../security/authMiddleware.js';

const HELP_ARTICLES = [
  {
    id: 'connect-github',
    title: 'Connect GitHub & Editable Default Repository',
    category: 'Setup',
    body: 'Sign in with GitHub OAuth or connect a least-privilege token. Vigilante automatically defaults the target repository to your logged-in GitHub account, and you can edit the owner, repo name, or target branch anytime in Setup, Repositories, or Settings.',
  },
  {
    id: 'sonarqube-token',
    title: 'Connecting SonarQube Cloud',
    category: 'Setup',
    body: 'Create a SonarQube Cloud user token and paste it alongside your project key. Vigilante queries only issues matching your allowed safe rules and verifies both the Quality Gate and issue closure before opening a pull request.',
  },
  {
    id: 'night-shift-safety',
    title: 'Safety Guardrails & Never Auto-Merging',
    category: 'Safety',
    body: 'Vigilante fixes at most one file per task, runs at most 2 attempts per issue, strips all Vigilante and API secrets from target test environments, and never merges pull requests without human approval on GitHub.',
  },
  {
    id: 'stop-safely',
    title: 'How "Stop safely" and Crash Recovery Work',
    category: 'Night Shifts',
    body: 'All shift state lives on the server so you can close your laptop or browser tab. Clicking "Stop safely" completes the current step cleanly before pausing. If the server restarts, Omega resumes from the last checkpoint without repeating completed tasks.',
  },
  {
    id: 'developer-mode',
    title: 'Developer Mode & Custom Model Endpoints',
    category: 'Advanced',
    body: 'Enable Developer Mode in Settings after re-verifying your password (or GitHub handle). You can assign separate providers, keys, and custom endpoints for Tirion and Omega across Attempt 1 and Repair Attempt 2. Custom endpoints receive repository source code.',
  },
];

export function registerSettingsRoutes(app: FastifyInstance, db: VigilanteDb) {
  const requireAuth = makeRequireAuth(db);

  app.get('/api/notifications', { preHandler: [requireAuth] }, async (request, reply) => {
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, request.auth!.userId))
      .orderBy(desc(notifications.createdAt))
      .limit(30);

    return reply.send({
      notifications: rows,
      unreadCount: rows.filter((n) => !n.readAt).length,
    });
  });

  app.post('/api/notifications/:id/read', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    await db
      .update(notifications)
      .set({ readAt: new Date().toISOString() })
      .where(and(eq(notifications.id, id), eq(notifications.userId, request.auth!.userId)));
    return reply.send({ ok: true });
  });

  app.post('/api/notifications/read-all', { preHandler: [requireAuth] }, async (request, reply) => {
    await db
      .update(notifications)
      .set({ readAt: new Date().toISOString() })
      .where(eq(notifications.userId, request.auth!.userId));
    return reply.send({ ok: true });
  });

  app.get('/api/settings/preferences', { preHandler: [requireAuth] }, async (request, reply) => {
    const rows = await db
      .select()
      .from(notificationPreferences)
      .where(eq(notificationPreferences.userId, request.auth!.userId))
      .limit(1);

    const prefs = rows[0] ?? {
      userId: request.auth!.userId,
      emailNightFinished: true,
      emailNeedsYou: true,
      emailBudgetReached: true,
      scheduleEnabled: false,
      scheduleCron: '0 1 * * *',
      scheduleWindowMinutes: 360,
      updatedAt: new Date().toISOString(),
    };

    return reply.send({ preferences: prefs });
  });

  app.put('/api/settings/preferences', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = request.body as Partial<{
      emailNightFinished: boolean;
      emailNeedsYou: boolean;
      emailBudgetReached: boolean;
      scheduleEnabled: boolean;
      scheduleCron: string;
      scheduleWindowMinutes: number;
      displayName: string;
      defaultGithubOwner: string;
    }>;

    const now = new Date().toISOString();

    if (body.displayName?.trim() || body.defaultGithubOwner?.trim()) {
      await db
        .update(users)
        .set({
          displayName: body.displayName?.trim() || request.auth!.user.displayName,
          defaultGithubOwner:
            body.defaultGithubOwner?.trim() ?? request.auth!.user.defaultGithubOwner,
        })
        .where(eq(users.id, request.auth!.userId));
    }

    const existing = await db
      .select()
      .from(notificationPreferences)
      .where(eq(notificationPreferences.userId, request.auth!.userId))
      .limit(1);

    if (existing.length === 0) {
      await db.insert(notificationPreferences).values({
        userId: request.auth!.userId,
        emailNightFinished: body.emailNightFinished ?? true,
        emailNeedsYou: body.emailNeedsYou ?? true,
        emailBudgetReached: body.emailBudgetReached ?? true,
        scheduleEnabled: body.scheduleEnabled ?? false,
        scheduleCron: body.scheduleCron ?? '0 1 * * *',
        scheduleWindowMinutes: body.scheduleWindowMinutes ?? 360,
        updatedAt: now,
      });
    } else {
      await db
        .update(notificationPreferences)
        .set({
          emailNightFinished: body.emailNightFinished ?? existing[0].emailNightFinished,
          emailNeedsYou: body.emailNeedsYou ?? existing[0].emailNeedsYou,
          emailBudgetReached: body.emailBudgetReached ?? existing[0].emailBudgetReached,
          scheduleEnabled: body.scheduleEnabled ?? existing[0].scheduleEnabled,
          scheduleCron: body.scheduleCron ?? existing[0].scheduleCron,
          scheduleWindowMinutes:
            body.scheduleWindowMinutes ?? existing[0].scheduleWindowMinutes,
          updatedAt: now,
        })
        .where(eq(notificationPreferences.userId, request.auth!.userId));
    }

    const updated = (
      await db
        .select()
        .from(notificationPreferences)
        .where(eq(notificationPreferences.userId, request.auth!.userId))
        .limit(1)
    )[0];

    return reply.send({ preferences: updated });
  });

  app.post('/api/settings/tour-complete', { preHandler: [requireAuth] }, async (request, reply) => {
    await db
      .update(users)
      .set({ tourCompletedAt: new Date().toISOString() })
      .where(eq(users.id, request.auth!.userId));
    return reply.send({ ok: true });
  });

  app.post('/api/settings/tour-reset', { preHandler: [requireAuth] }, async (request, reply) => {
    await db
      .update(users)
      .set({ tourCompletedAt: null })
      .where(eq(users.id, request.auth!.userId));
    return reply.send({ ok: true });
  });

  app.get('/api/help/search', async (request, reply) => {
    const q = ((request.query as { q?: string }).q || '').trim().toLowerCase();
    const articles = q
      ? HELP_ARTICLES.filter(
          (a) =>
            a.title.toLowerCase().includes(q) ||
            a.category.toLowerCase().includes(q) ||
            a.body.toLowerCase().includes(q),
        )
      : HELP_ARTICLES;
    return reply.send({ articles });
  });
}
