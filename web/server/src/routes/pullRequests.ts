import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import type { VigilanteDb } from '../db/index.js';
import { encryptedCredentials, pullRequests, repositories, shiftTasks } from '../db/schema.js';
import { decryptSecret } from '../security/crypto.js';
import { makeRequireAuth } from '../security/authMiddleware.js';
import { fetchGitHubPullRequestStatus } from '../services/github.js';

export function registerPullRequestRoutes(app: FastifyInstance, db: VigilanteDb) {
  const requireAuth = makeRequireAuth(db);

  app.get('/api/pull-requests', { preHandler: [requireAuth] }, async (request, reply) => {
    const statusFilter = (request.query as { status?: string }).status;
    const rows = await db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.userId, request.auth!.userId))
      .orderBy(desc(pullRequests.createdAt));

    const filtered = statusFilter && statusFilter !== 'all'
      ? rows.filter((r) => r.status === statusFilter || (statusFilter === 'closed' && r.status === 'rejected'))
      : rows;

    const repoRows = await db
      .select()
      .from(repositories)
      .where(eq(repositories.userId, request.auth!.userId));
    const repoMap = new Map(repoRows.map((r) => [r.id, r]));

    const paths = await db
      .select({ id: shiftTasks.id, filePath: shiftTasks.filePath })
      .from(shiftTasks)
      .where(eq(shiftTasks.userId, request.auth!.userId));
    const pathMap = new Map(paths.map((t) => [t.id, t.filePath]));

    return reply.send({
      pullRequests: filtered.map((pr) => ({
        ...pr,
        filePath: pathMap.get(pr.taskId) ?? null,
        repoFullName: repoMap.get(pr.repositoryId)?.fullName ?? '',
        evidence: JSON.parse(pr.evidenceJson),
      })),
    });
  });

  app.post('/api/pull-requests/:id/sync', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const prRows = await db
      .select()
      .from(pullRequests)
      .where(and(eq(pullRequests.id, id), eq(pullRequests.userId, request.auth!.userId)))
      .limit(1);
    const pr = prRows[0];
    if (!pr || !pr.githubPrNumber) {
      return reply.status(404).send({ error: 'Pull request not found.' });
    }

    const repoRows = await db
      .select()
      .from(repositories)
      .where(eq(repositories.id, pr.repositoryId))
      .limit(1);
    const repo = repoRows[0];

    const ghCred = await db
      .select()
      .from(encryptedCredentials)
      .where(
        and(
          eq(encryptedCredentials.userId, request.auth!.userId),
          eq(encryptedCredentials.kind, 'github_oauth'),
        ),
      )
      .limit(1);

    if (!repo || !ghCred[0]) {
      return reply.status(400).send({ error: 'GitHub credentials missing.' });
    }

    const nextStatus = await fetchGitHubPullRequestStatus(
      decryptSecret(ghCred[0]),
      repo.githubOwner,
      repo.githubName,
      pr.githubPrNumber,
    );

    if (pr.status !== 'rejected') {
      await db
        .update(pullRequests)
        .set({ status: nextStatus, updatedAt: new Date().toISOString() })
        .where(eq(pullRequests.id, id));
    }

    return reply.send({ status: pr.status === 'rejected' ? 'rejected' : nextStatus });
  });

  // P2: Reject with reason suppresses similar fix patterns on that repository
  app.post('/api/pull-requests/:id/reject', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const reason = ((request.body as { reason?: string; ruleToSuppress?: string })?.reason || '').trim();
    const ruleToSuppress = (request.body as { ruleToSuppress?: string })?.ruleToSuppress?.trim();

    if (!reason) {
      return reply.status(400).send({ error: 'Please provide a rejection reason.' });
    }

    const prRows = await db
      .select()
      .from(pullRequests)
      .where(and(eq(pullRequests.id, id), eq(pullRequests.userId, request.auth!.userId)))
      .limit(1);
    const pr = prRows[0];
    if (!pr) {
      return reply.status(404).send({ error: 'Pull request not found.' });
    }

    const now = new Date().toISOString();
    await db
      .update(pullRequests)
      .set({ status: 'rejected', rejectionReason: reason, updatedAt: now })
      .where(eq(pullRequests.id, id));

    const repoRows = await db
      .select()
      .from(repositories)
      .where(eq(repositories.id, pr.repositoryId))
      .limit(1);
    const repo = repoRows[0];
    if (repo) {
      const existingAllowed = JSON.parse(repo.allowedRulesJson) as string[];
      const existingRejected = JSON.parse(repo.rejectedPatternsJson) as string[];

      const matchRule = ruleToSuppress || pr.title.match(/fix\(([^)]+)\)/)?.[1];
      const nextAllowed = matchRule
        ? existingAllowed.filter((r) => r !== matchRule)
        : existingAllowed;
      const nextRejected = [...new Set([...existingRejected, `${matchRule || pr.title}: ${reason}`])];

      await db
        .update(repositories)
        .set({
          allowedRulesJson: JSON.stringify(nextAllowed),
          rejectedPatternsJson: JSON.stringify(nextRejected),
          updatedAt: now,
        })
        .where(eq(repositories.id, repo.id));
    }

    return reply.send({ ok: true, status: 'rejected' });
  });
}
