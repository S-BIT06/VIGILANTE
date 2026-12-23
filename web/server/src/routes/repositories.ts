import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import {
  createRepositorySchema,
  DEFAULT_MODEL_CATALOG,
  DEFAULT_SAFE_SONAR_RULES,
} from '@vigilante/shared';
import type { VigilanteDb } from '../db/index.js';
import { encryptedCredentials, repositories, users } from '../db/schema.js';
import { decryptSecret, encryptSecret } from '../security/crypto.js';
import { makeRequireAuth } from '../security/authMiddleware.js';
import { fetchGitHubRepos, fetchGitHubUser } from '../services/github.js';
import { verifySonarQubeToken } from '../services/sonarqube.js';
import { testToolCallingConnection, type LlmProvider } from '../services/llm.js';

export function registerRepositoryRoutes(app: FastifyInstance, db: VigilanteDb) {
  const requireAuth = makeRequireAuth(db);

  app.get('/api/integrations', { preHandler: [requireAuth] }, async (request, reply) => {
    const creds = await db
      .select()
      .from(encryptedCredentials)
      .where(eq(encryptedCredentials.userId, request.auth!.userId));

    const gh = creds.find((c) => c.kind === 'github_oauth');
    const sonar = creds.find((c) => c.kind === 'sonarqube');
    const llm = creds.find((c) => c.kind === 'llm_default');

    return reply.send({
      github: gh
        ? { connected: true, username: gh.modelName, last4: gh.last4, updatedAt: gh.updatedAt }
        : { connected: false },
      sonarqube: sonar
        ? { connected: true, last4: sonar.last4, updatedAt: sonar.updatedAt }
        : { connected: false },
      llmDefault: llm
        ? {
            connected: true,
            provider: llm.provider,
            modelName: llm.modelName,
            last4: llm.last4,
            updatedAt: llm.updatedAt,
          }
        : {
            connected: false,
            defaultCatalog: DEFAULT_MODEL_CATALOG,
          },
    });
  });

  app.post('/api/integrations/github-token', { preHandler: [requireAuth] }, async (request, reply) => {
    const token = ((request.body as { token?: string })?.token || '').trim();
    if (!token) {
      return reply.status(400).send({ error: 'GitHub token is required.' });
    }

    let ghUser;
    try {
      ghUser = await fetchGitHubUser(token);
    } catch (err) {
      return reply.status(400).send({
        error: err instanceof Error ? err.message : 'GitHub token validation failed.',
      });
    }

    const now = new Date().toISOString();
    const enc = encryptSecret(token);
    await db
      .delete(encryptedCredentials)
      .where(
        and(
          eq(encryptedCredentials.userId, request.auth!.userId),
          eq(encryptedCredentials.kind, 'github_oauth'),
        ),
      );
    await db.insert(encryptedCredentials).values({
      id: crypto.randomUUID(),
      userId: request.auth!.userId,
      kind: 'github_oauth',
      provider: 'github',
      modelName: ghUser.login,
      customEndpoint: null,
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      authTag: enc.authTag,
      last4: enc.last4,
      updatedAt: now,
    });

    await db
      .update(users)
      .set({
        githubUsername: ghUser.login,
        githubAvatarUrl: ghUser.avatar_url,
        defaultGithubOwner: request.auth!.user.defaultGithubOwner || ghUser.login,
      })
      .where(eq(users.id, request.auth!.userId));

    return reply.send({ connected: true, username: ghUser.login, last4: enc.last4 });
  });

  app.post('/api/integrations/sonarqube', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = request.body as { token?: string; projectKey?: string };
    const token = (body?.token || '').trim();
    if (!token) {
      return reply.status(400).send({ error: 'SonarQube Cloud token is required.' });
    }

    const check = await verifySonarQubeToken(token, body.projectKey);
    if (!check.valid) {
      return reply.status(400).send({ error: check.error || 'Invalid SonarQube token.' });
    }

    const now = new Date().toISOString();
    const enc = encryptSecret(token);
    await db
      .delete(encryptedCredentials)
      .where(
        and(
          eq(encryptedCredentials.userId, request.auth!.userId),
          eq(encryptedCredentials.kind, 'sonarqube'),
        ),
      );
    await db.insert(encryptedCredentials).values({
      id: crypto.randomUUID(),
      userId: request.auth!.userId,
      kind: 'sonarqube',
      provider: 'sonarqube',
      modelName: body.projectKey || null,
      customEndpoint: null,
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      authTag: enc.authTag,
      last4: enc.last4,
      updatedAt: now,
    });

    return reply.send({
      connected: true,
      projectAccessible: check.projectAccessible,
      last4: enc.last4,
    });
  });

  app.post('/api/integrations/llm', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = request.body as {
      provider?: LlmProvider;
      modelName?: string;
      apiKey?: string;
    };
    const provider = body.provider || 'openai';
    const modelName = (body.modelName || 'gpt-4o-mini').trim();
    const apiKey = (body.apiKey || '').trim();

    if (!apiKey) {
      return reply.status(400).send({ error: 'Model API key is required.' });
    }

    const test = await testToolCallingConnection({ provider, modelName, apiKey });
    if (!test.ok) {
      return reply.status(400).send({ error: test.message });
    }

    const now = new Date().toISOString();
    const enc = encryptSecret(apiKey);
    await db
      .delete(encryptedCredentials)
      .where(
        and(
          eq(encryptedCredentials.userId, request.auth!.userId),
          eq(encryptedCredentials.kind, 'llm_default'),
        ),
      );
    await db.insert(encryptedCredentials).values({
      id: crypto.randomUUID(),
      userId: request.auth!.userId,
      kind: 'llm_default',
      provider,
      modelName,
      customEndpoint: null,
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      authTag: enc.authTag,
      last4: enc.last4,
      updatedAt: now,
    });

    return reply.send({ connected: true, provider, modelName, last4: enc.last4 });
  });

  app.delete('/api/integrations/:kind', { preHandler: [requireAuth] }, async (request, reply) => {
    const { kind } = request.params as { kind: string };
    const mapped =
      kind === 'github' ? 'github_oauth' : kind === 'sonarqube' ? 'sonarqube' : 'llm_default';
    await db
      .delete(encryptedCredentials)
      .where(
        and(
          eq(encryptedCredentials.userId, request.auth!.userId),
          eq(encryptedCredentials.kind, mapped),
        ),
      );
    return reply.send({ ok: true });
  });

  app.get('/api/github/repos', { preHandler: [requireAuth] }, async (request, reply) => {
    const creds = await db
      .select()
      .from(encryptedCredentials)
      .where(
        and(
          eq(encryptedCredentials.userId, request.auth!.userId),
          eq(encryptedCredentials.kind, 'github_oauth'),
        ),
      )
      .limit(1);

    if (!creds[0]) {
      return reply.send({
        connected: false,
        defaultGithubOwner: request.auth!.user.defaultGithubOwner,
        repos: [],
      });
    }

    try {
      const token = decryptSecret(creds[0]);
      const ghRepos = await fetchGitHubRepos(token);
      const defaultOwner =
        request.auth!.user.defaultGithubOwner || request.auth!.user.githubUsername || null;

      // Put logged-in GitHub account repositories first as default suggestions
      const sorted = [...ghRepos].sort((a, b) => {
        const aOwned = defaultOwner && a.owner.login.toLowerCase() === defaultOwner.toLowerCase() ? 0 : 1;
        const bOwned = defaultOwner && b.owner.login.toLowerCase() === defaultOwner.toLowerCase() ? 0 : 1;
        return aOwned - bOwned;
      });

      return reply.send({
        connected: true,
        defaultGithubOwner: defaultOwner,
        suggestedDefaultRepo: sorted[0]?.full_name ?? null,
        repos: sorted.map((r) => ({
          id: r.id,
          owner: r.owner.login,
          name: r.name,
          fullName: r.full_name,
          defaultBranch: r.default_branch,
          private: r.private,
        })),
      });
    } catch (err) {
      return reply.status(502).send({
        error: err instanceof Error ? err.message : 'Unable to list GitHub repositories.',
      });
    }
  });

  app.get('/api/repositories', { preHandler: [requireAuth] }, async (request, reply) => {
    const rows = await db
      .select()
      .from(repositories)
      .where(eq(repositories.userId, request.auth!.userId))
      .orderBy(desc(repositories.updatedAt));

    return reply.send({
      repositories: rows.map((r) => ({
        ...r,
        allowedRules: JSON.parse(r.allowedRulesJson) as string[],
        excludedPaths: JSON.parse(r.excludedPathsJson) as string[],
        rejectedPatterns: JSON.parse(r.rejectedPatternsJson) as string[],
      })),
    });
  });

  app.post('/api/repositories', { preHandler: [requireAuth] }, async (request, reply) => {
    const parsed = createRepositorySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: parsed.error.issues[0]?.message || 'Invalid repository configuration.',
      });
    }

    const d = parsed.data;
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const fullName = `${d.githubOwner}/${d.githubName}`;

    await db.insert(repositories).values({
      id,
      userId: request.auth!.userId,
      githubOwner: d.githubOwner,
      githubName: d.githubName,
      fullName,
      defaultBranch: d.defaultBranch,
      selectedBranch: d.selectedBranch,
      sonarProjectKey: d.sonarProjectKey ?? null,
      sonarOrg: d.sonarOrg ?? null,
      allowedRulesJson: JSON.stringify(d.allowedRules ?? DEFAULT_SAFE_SONAR_RULES),
      excludedPathsJson: JSON.stringify(
        d.excludedPaths ?? ['dist/**', 'node_modules/**', '**/*.test.*'],
      ),
      rejectedPatternsJson: JSON.stringify([]),
      isDefaultFromGithub: Boolean(d.isDefaultFromGithub),
      createdAt: now,
      updatedAt: now,
    });

    const created = (
      await db.select().from(repositories).where(eq(repositories.id, id)).limit(1)
    )[0];

    return reply.status(201).send({
      repository: {
        ...created,
        allowedRules: JSON.parse(created.allowedRulesJson) as string[],
        excludedPaths: JSON.parse(created.excludedPathsJson) as string[],
        rejectedPatterns: JSON.parse(created.rejectedPatternsJson) as string[],
      },
    });
  });

  app.patch('/api/repositories/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const existingRows = await db
      .select()
      .from(repositories)
      .where(and(eq(repositories.id, id), eq(repositories.userId, request.auth!.userId)))
      .limit(1);
    const existing = existingRows[0];
    if (!existing) {
      return reply.status(404).send({ error: 'Repository not found.' });
    }

    const body = request.body as Partial<{
      githubOwner: string;
      githubName: string;
      selectedBranch: string;
      sonarProjectKey: string | null;
      sonarOrg: string | null;
      allowedRules: string[];
      excludedPaths: string[];
    }>;

    const githubOwner = body.githubOwner?.trim() || existing.githubOwner;
    const githubName = body.githubName?.trim() || existing.githubName;
    const updatedAt = new Date().toISOString();

    await db
      .update(repositories)
      .set({
        githubOwner,
        githubName,
        fullName: `${githubOwner}/${githubName}`,
        selectedBranch: body.selectedBranch?.trim() || existing.selectedBranch,
        sonarProjectKey:
          body.sonarProjectKey !== undefined ? body.sonarProjectKey : existing.sonarProjectKey,
        sonarOrg: body.sonarOrg !== undefined ? body.sonarOrg : existing.sonarOrg,
        allowedRulesJson: body.allowedRules
          ? JSON.stringify(body.allowedRules)
          : existing.allowedRulesJson,
        excludedPathsJson: body.excludedPaths
          ? JSON.stringify(body.excludedPaths)
          : existing.excludedPathsJson,
        isDefaultFromGithub:
          body.githubOwner || body.githubName ? false : existing.isDefaultFromGithub,
        updatedAt,
      })
      .where(and(eq(repositories.id, id), eq(repositories.userId, request.auth!.userId)));

    const updated = (
      await db.select().from(repositories).where(eq(repositories.id, id)).limit(1)
    )[0];

    return reply.send({
      repository: {
        ...updated,
        allowedRules: JSON.parse(updated.allowedRulesJson) as string[],
        excludedPaths: JSON.parse(updated.excludedPathsJson) as string[],
        rejectedPatterns: JSON.parse(updated.rejectedPatternsJson) as string[],
      },
    });
  });
}
