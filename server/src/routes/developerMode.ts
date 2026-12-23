import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, eq, inArray } from 'drizzle-orm';
import { developerModelSlotSchema } from '@vigilante/shared';
import type { VigilanteDb } from '../db/index.js';
import { encryptedCredentials, shiftTasks, users } from '../db/schema.js';
import { decryptSecret, encryptSecret } from '../security/crypto.js';
import { verifyPassword } from '../security/password.js';
import { makeRequireAuth } from '../security/authMiddleware.js';
import { testToolCallingConnection, type LlmProvider } from '../services/llm.js';

const DEV_SLOTS = ['llm_tirion_1', 'llm_tirion_2', 'llm_omega_1', 'llm_omega_2'] as const;
type DevSlotKind = (typeof DEV_SLOTS)[number];

export function registerDeveloperModeRoutes(app: FastifyInstance, db: VigilanteDb) {
  const requireAuth = makeRequireAuth(db);

  app.post('/api/developer-mode/unlock', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = request.body as {
      password?: string;
      githubUsernameConfirm?: string;
      emailConfirm?: string;
      enable?: boolean;
    };
    const user = request.auth!.user;

    if (body.enable === false) {
      await db
        .update(users)
        .set({ developerModeEnabled: false })
        .where(eq(users.id, user.id));
      return reply.send({ developerModeEnabled: false });
    }

    if (user.passwordHash) {
      if (!body.password) {
        return reply.status(400).send({ error: 'Re-enter your password to enable Developer mode.' });
      }
      const valid = await verifyPassword(user.passwordHash, body.password);
      if (!valid) {
        return reply.status(401).send({ error: 'Password verification failed.' });
      }
    } else if (user.githubUsername) {
      if (
        !body.githubUsernameConfirm ||
        body.githubUsernameConfirm.trim().toLowerCase() !== user.githubUsername.toLowerCase()
      ) {
        return reply.status(401).send({
          error: `Confirm your GitHub handle (@${user.githubUsername}) to unlock Developer mode.`,
        });
      }
    } else if (user.email) {
      if (
        !body.emailConfirm ||
        body.emailConfirm.trim().toLowerCase() !== user.email.toLowerCase()
      ) {
        return reply.status(401).send({
          error: `Confirm your signed-in email (${user.email}) to unlock Developer mode.`,
        });
      }
    } else {
      return reply.status(403).send({ error: 'Account verification required.' });
    }

    await db
      .update(users)
      .set({ developerModeEnabled: true })
      .where(eq(users.id, user.id));

    return reply.send({ developerModeEnabled: true });
  });

  app.get('/api/developer-mode/config', { preHandler: [requireAuth] }, async (request, reply) => {
    if (!request.auth!.user.developerModeEnabled) {
      return reply.status(403).send({ error: 'Developer mode is disabled. Enable it in Settings.' });
    }

    const creds = await db
      .select()
      .from(encryptedCredentials)
      .where(
        and(
          eq(encryptedCredentials.userId, request.auth!.userId),
          inArray(encryptedCredentials.kind, [...DEV_SLOTS]),
        ),
      );

    const slots: Record<
      string,
      {
        provider: string;
        modelName: string;
        customEndpoint: string;
        hasKey: boolean;
        last4: string | null;
        updatedAt: string | null;
      }
    > = {};

    for (const slot of DEV_SLOTS) {
      const rec = creds.find((c) => c.kind === slot);
      slots[slot] = rec
        ? {
            provider: rec.provider || 'openai',
            modelName: rec.modelName || 'gpt-4o-mini',
            customEndpoint: rec.customEndpoint || '',
            hasKey: true,
            last4: rec.last4,
            updatedAt: rec.updatedAt,
          }
        : {
            provider: 'openai',
            modelName: 'gpt-4o-mini',
            customEndpoint: '',
            hasKey: false,
            last4: null,
            updatedAt: null,
          };
    }

    return reply.send({
      appliesFromNextNight: true,
      slots,
    });
  });

  app.post(
    '/api/developer-mode/test-connection',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      if (!request.auth!.user.developerModeEnabled) {
        return reply.status(403).send({ error: 'Developer mode is disabled.' });
      }

      const body = request.body as {
        slot?: DevSlotKind;
        provider: LlmProvider;
        modelName: string;
        customEndpoint?: string;
        apiKey?: string;
      };

      const parsed = developerModelSlotSchema.safeParse(body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message || 'Invalid model settings.',
        });
      }

      let apiKey = parsed.data.apiKey?.trim() || '';
      if (!apiKey && body.slot) {
        const existing = await db
          .select()
          .from(encryptedCredentials)
          .where(
            and(
              eq(encryptedCredentials.userId, request.auth!.userId),
              eq(encryptedCredentials.kind, body.slot),
            ),
          )
          .limit(1);
        if (existing[0]) {
          apiKey = decryptSecret(existing[0]);
        }
      }

      if (!apiKey) {
        return reply.status(400).send({ error: 'Provide an API key to test tool calling.' });
      }

      const result = await testToolCallingConnection({
        provider: parsed.data.provider,
        modelName: parsed.data.modelName,
        customEndpoint: parsed.data.customEndpoint || null,
        apiKey,
      });

      return reply.send(result);
    },
  );

  app.put('/api/developer-mode/config', { preHandler: [requireAuth] }, async (request, reply) => {
    if (!request.auth!.user.developerModeEnabled) {
      return reply.status(403).send({ error: 'Developer mode is disabled.' });
    }

    const body = request.body as {
      slot: DevSlotKind;
      provider: LlmProvider;
      modelName: string;
      customEndpoint?: string;
      apiKey?: string;
      skipTest?: boolean;
    };

    if (!DEV_SLOTS.includes(body.slot)) {
      return reply.status(400).send({ error: 'Invalid model slot.' });
    }

    const parsed = developerModelSlotSchema.safeParse(body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: parsed.error.issues[0]?.message || 'Invalid slot configuration.',
      });
    }

    const existingRows = await db
      .select()
      .from(encryptedCredentials)
      .where(
        and(
          eq(encryptedCredentials.userId, request.auth!.userId),
          eq(encryptedCredentials.kind, body.slot),
        ),
      )
      .limit(1);

    let apiKeyToStore = parsed.data.apiKey?.trim() || '';
    if (!apiKeyToStore && existingRows[0]) {
      apiKeyToStore = decryptSecret(existingRows[0]);
    }
    if (!apiKeyToStore) {
      return reply.status(400).send({ error: 'API key is required.' });
    }

    // Enforce real tool-calling check before saving
    const handshake = await testToolCallingConnection({
      provider: parsed.data.provider,
      modelName: parsed.data.modelName,
      customEndpoint: parsed.data.customEndpoint || null,
      apiKey: apiKeyToStore,
    });
    if (!handshake.ok) {
      return reply.status(400).send({
        error: `Tool-calling check failed before save: ${handshake.message}`,
      });
    }

    const enc = encryptSecret(apiKeyToStore);
    const now = new Date().toISOString();

    await db
      .delete(encryptedCredentials)
      .where(
        and(
          eq(encryptedCredentials.userId, request.auth!.userId),
          eq(encryptedCredentials.kind, body.slot),
        ),
      );

    await db.insert(encryptedCredentials).values({
      id: crypto.randomUUID(),
      userId: request.auth!.userId,
      kind: body.slot,
      provider: parsed.data.provider,
      modelName: parsed.data.modelName,
      customEndpoint: parsed.data.customEndpoint || null,
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      authTag: enc.authTag,
      last4: enc.last4,
      updatedAt: now,
    });

    return reply.send({
      saved: true,
      slot: body.slot,
      last4: enc.last4,
      appliesFromNextNight: true,
    });
  });

  app.delete(
    '/api/developer-mode/keys/:slot',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      if (!request.auth!.user.developerModeEnabled) {
        return reply.status(403).send({ error: 'Developer mode is disabled.' });
      }
      const { slot } = request.params as { slot: string };
      if (!DEV_SLOTS.includes(slot as DevSlotKind)) {
        return reply.status(400).send({ error: 'Invalid slot.' });
      }
      await db
        .delete(encryptedCredentials)
        .where(
          and(
            eq(encryptedCredentials.userId, request.auth!.userId),
            eq(encryptedCredentials.kind, slot),
          ),
        );
      return reply.send({ ok: true });
    },
  );

  app.post('/api/developer-mode/reset', { preHandler: [requireAuth] }, async (request, reply) => {
    if (!request.auth!.user.developerModeEnabled) {
      return reply.status(403).send({ error: 'Developer mode is disabled.' });
    }
    await db
      .delete(encryptedCredentials)
      .where(
        and(
          eq(encryptedCredentials.userId, request.auth!.userId),
          inArray(encryptedCredentials.kind, [...DEV_SLOTS]),
        ),
      );
    return reply.send({ ok: true });
  });

  app.get('/api/developer-mode/metrics', { preHandler: [requireAuth] }, async (request, reply) => {
    if (!request.auth!.user.developerModeEnabled) {
      return reply.status(403).send({ error: 'Developer mode is disabled.' });
    }

    const tasks = await db
      .select()
      .from(shiftTasks)
      .where(eq(shiftTasks.userId, request.auth!.userId));

    const byModel = new Map<string, { tokens: number; costUsd: number; tasks: number }>();
    const byRule = new Map<string, { total: number; passed: number }>();

    for (const t of tasks) {
      const mKey = t.modelUsed || 'unassigned';
      const mCur = byModel.get(mKey) ?? { tokens: 0, costUsd: 0, tasks: 0 };
      mCur.tokens += t.tokensUsed;
      mCur.costUsd = Number((mCur.costUsd + t.costUsd).toFixed(6));
      mCur.tasks += 1;
      byModel.set(mKey, mCur);

      const rCur = byRule.get(t.sonarRule) ?? { total: 0, passed: 0 };
      rCur.total += 1;
      if (t.status === 'done') rCur.passed += 1;
      byRule.set(t.sonarRule, rCur);
    }

    return reply.send({
      models: [...byModel.entries()].map(([model, stats]) => ({ model, ...stats })),
      rules: [...byRule.entries()].map(([rule, stats]) => ({
        rule,
        total: stats.total,
        passed: stats.passed,
        passRate: stats.total > 0 ? Math.round((stats.passed / stats.total) * 100) : 0,
      })),
    });
  });
}
