import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { startShiftSchema } from '@vigilante/shared';
import type { VigilanteDb } from '../db/index.js';
import {
  encryptedCredentials,
  nightShifts,
  preScans,
  repositories,
  shiftEvents,
  shiftTasks,
  workers,
} from '../db/schema.js';
import { decryptSecret } from '../security/crypto.js';
import { makeRequireAuth } from '../security/authMiddleware.js';
import { fetchSonarSafeIssues, type SonarIssue } from '../services/sonarqube.js';
import { shiftEventBus } from '../worker/eventBus.js';
import type { OmegaEngine } from '../worker/omega.js';

type TaskRow = typeof shiftTasks.$inferSelect;

/** When the user marked a blocked file as handled. Kept in the task's state JSON, so no migration. */
function resolvedAt(task: TaskRow): string | null {
  try {
    return (JSON.parse(task.checkpointStateJson) as { resolvedAt?: string }).resolvedAt ?? null;
  } catch {
    return null;
  }
}

const isBlocked = (task: TaskRow) => task.status === 'needs_you' && !resolvedAt(task);

export function registerShiftRoutes(
  app: FastifyInstance,
  db: VigilanteDb,
  omega: OmegaEngine,
) {
  const requireAuth = makeRequireAuth(db);

  app.get('/api/shifts', { preHandler: [requireAuth] }, async (request, reply) => {
    const shiftRows = await db
      .select()
      .from(nightShifts)
      .where(eq(nightShifts.userId, request.auth!.userId))
      .orderBy(desc(nightShifts.createdAt))
      .limit(25);

    const workerRows = await db.select().from(workers);

    const enriched = await Promise.all(
      shiftRows.map(async (shift) => {
        const tasks = await db
          .select()
          .from(shiftTasks)
          .where(eq(shiftTasks.shiftId, shift.id));
        const repoRows = await db
          .select()
          .from(repositories)
          .where(eq(repositories.id, shift.repositoryId))
          .limit(1);
        return {
          ...shift,
          config: JSON.parse(shift.configJson),
          repoFullName: repoRows[0]?.fullName ?? 'Unknown repository',
          branch: repoRows[0]?.selectedBranch ?? 'main',
          taskCounts: {
            total: tasks.length,
            queued: tasks.filter((t) => t.status === 'queued').length,
            fixing: tasks.filter((t) => t.status === 'fixing').length,
            verifying: tasks.filter((t) => t.status === 'verifying').length,
            done: tasks.filter((t) => t.status === 'done').length,
            skipped: tasks.filter((t) => t.status === 'skipped').length,
            needsYou: tasks.filter(isBlocked).length,
            handled: tasks.filter((t) => t.status === 'needs_you' && resolvedAt(t)).length,
          },
          blocked: tasks.filter(isBlocked).map((t) => ({
            id: t.id,
            filePath: t.filePath,
            reason: t.failureReason || t.sonarMessage,
          })),
        };
      }),
    );

    return reply.send({ shifts: enriched, workers: workerRows });
  });

  app.post('/api/shifts', { preHandler: [requireAuth] }, async (request, reply) => {
    const parsed = startShiftSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: parsed.error.issues[0]?.message || 'Invalid night shift configuration.',
      });
    }

    const body = parsed.data;
    const repoRows = await db
      .select()
      .from(repositories)
      .where(
        and(eq(repositories.id, body.repositoryId), eq(repositories.userId, request.auth!.userId)),
      )
      .limit(1);
    const repo = repoRows[0];
    if (!repo) {
      return reply.status(404).send({ error: 'Repository not found.' });
    }

    // Prevent concurrent running shift for same user
    const activeRows = await db
      .select()
      .from(nightShifts)
      .where(
        and(eq(nightShifts.userId, request.auth!.userId), eq(nightShifts.status, 'running')),
      )
      .limit(1);
    if (activeRows.length > 0) {
      return reply.status(409).send({
        error: 'A night shift is already running. Stop it safely before starting another.',
      });
    }

    // Gather real SonarQube issues from live SonarQube API or latest Pre-scan
    const rejectedPatterns = JSON.parse(repo.rejectedPatternsJson) as string[];
    const combinedExclusions = [...body.excludedFiles, ...rejectedPatterns];

    let issues: SonarIssue[] = [];
    const sonarCreds = await db
      .select()
      .from(encryptedCredentials)
      .where(
        and(
          eq(encryptedCredentials.userId, request.auth!.userId),
          eq(encryptedCredentials.kind, 'sonarqube'),
        ),
      )
      .limit(1);

    if (sonarCreds[0] && repo.sonarProjectKey) {
      try {
        issues = await fetchSonarSafeIssues({
          token: decryptSecret(sonarCreds[0]),
          projectKey: repo.sonarProjectKey,
          branch: repo.selectedBranch,
          allowedRules: body.allowedRules,
          excludedPaths: combinedExclusions,
        });
      } catch {
        // Fallback to latest pre-scan real issues if Sonar API momentarily unavailable
      }
    }

    if (issues.length === 0) {
      const scanRows = await db
        .select()
        .from(preScans)
        .where(
          and(eq(preScans.repositoryId, repo.id), eq(preScans.userId, request.auth!.userId)),
        )
        .orderBy(desc(preScans.createdAt))
        .limit(1);
      if (scanRows[0]) {
        const parsedScan = JSON.parse(scanRows[0].issuesSummaryJson) as {
          issues?: SonarIssue[];
        };
        issues = (parsedScan.issues ?? []).filter(
          (i) =>
            body.allowedRules.includes(i.rule) &&
            !combinedExclusions.some((pat) => i.filePath.includes(pat.replace(/\*+/g, ''))),
        );
      }
    }

    const now = new Date();
    const shiftId = crypto.randomUUID();
    const endsAt = new Date(now.getTime() + body.windowMinutes * 60 * 1000).toISOString();

    await db.insert(nightShifts).values({
      id: shiftId,
      userId: request.auth!.userId,
      repositoryId: repo.id,
      status: 'running',
      isDryRun: body.isDryRun,
      configJson: JSON.stringify(body),
      startedAt: now.toISOString(),
      endsAt,
      createdAt: now.toISOString(),
    });

    for (const issue of issues) {
      await db.insert(shiftTasks).values({
        id: crypto.randomUUID(),
        shiftId,
        userId: request.auth!.userId,
        repositoryId: repo.id,
        sonarIssueKey: issue.key,
        sonarRule: issue.rule,
        sonarMessage: issue.message,
        filePath: issue.filePath,
        lineNumber: issue.line,
        status: 'queued',
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });
    }

    await db.insert(shiftEvents).values({
      id: crypto.randomUUID(),
      shiftId,
      userId: request.auth!.userId,
      eventType: 'info',
      title: body.isDryRun ? 'Dry run started' : 'Night shift started',
      detail: `${issues.length} safe ${issues.length === 1 ? 'issue' : 'issues'} queued on ${repo.fullName} (${repo.selectedBranch}). It is safe to close this tab.`,
      createdAt: now.toISOString(),
    });

    // Launch persistent background worker loop detached from HTTP request lifecycle
    void omega.startShiftLoop(shiftId);

    return reply.status(201).send({
      shiftId,
      queuedTasks: issues.length,
      safeToCloseTab: true,
    });
  });

  app.get('/api/shifts/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const shiftRows = await db
      .select()
      .from(nightShifts)
      .where(and(eq(nightShifts.id, id), eq(nightShifts.userId, request.auth!.userId)))
      .limit(1);
    const shift = shiftRows[0];
    if (!shift) {
      return reply.status(404).send({ error: 'Night shift not found.' });
    }

    const tasks = await db
      .select()
      .from(shiftTasks)
      .where(and(eq(shiftTasks.shiftId, id), eq(shiftTasks.userId, request.auth!.userId)));
    const events = await db
      .select()
      .from(shiftEvents)
      .where(and(eq(shiftEvents.shiftId, id), eq(shiftEvents.userId, request.auth!.userId)))
      .orderBy(desc(shiftEvents.createdAt));
    const workerRows = await db.select().from(workers);
    const repoRows = await db
      .select()
      .from(repositories)
      .where(eq(repositories.id, shift.repositoryId))
      .limit(1);

    return reply.send({
      shift: {
        ...shift,
        config: JSON.parse(shift.configJson),
        repoFullName: repoRows[0]?.fullName ?? '',
        branch: repoRows[0]?.selectedBranch ?? 'main',
      },
      tasks: tasks.map((t) => ({ ...t, resolvedAt: resolvedAt(t) })),
      events,
      workers: workerRows,
    });
  });

  app.post('/api/shifts/:id/stop-safely', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const ok = await omega.requestSafeStop(id, request.auth!.userId);
    if (!ok) {
      return reply.status(404).send({ error: 'Active shift not found.' });
    }
    return reply.send({ ok: true, status: 'pausing' });
  });

  app.get('/api/shifts/:id/tasks/:taskId', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id, taskId } = request.params as { id: string; taskId: string };
    const rows = await db
      .select()
      .from(shiftTasks)
      .where(
        and(
          eq(shiftTasks.id, taskId),
          eq(shiftTasks.shiftId, id),
          eq(shiftTasks.userId, request.auth!.userId),
        ),
      )
      .limit(1);
    const task = rows[0];
    if (!task) {
      return reply.status(404).send({ error: 'Task not found.' });
    }
    return reply.send({
      task: {
        ...task,
        trace: JSON.parse(task.traceJson || '[]'),
        resolvedAt: resolvedAt(task),
      },
    });
  });

  // The user dealt with a blocked file themselves. The night's own result stays on record.
  app.post('/api/shifts/:id/tasks/:taskId/resolve', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id, taskId } = request.params as { id: string; taskId: string };
    const resolved = (request.body as { resolved?: boolean } | null)?.resolved !== false;
    const mine = and(eq(shiftTasks.shiftId, id), eq(shiftTasks.userId, request.auth!.userId));
    const task = (await db.select().from(shiftTasks).where(and(mine, eq(shiftTasks.id, taskId))).limit(1))[0];
    if (!task) {
      return reply.status(404).send({ error: 'Task not found.' });
    }
    if (task.status !== 'needs_you') {
      return reply.status(409).send({ error: 'Only files that need you can be marked as handled.' });
    }
    const at = resolved ? new Date().toISOString() : undefined;
    let state: Record<string, unknown> = {};
    try {
      state = JSON.parse(task.checkpointStateJson);
    } catch {
      // Unreadable state is replaced.
    }
    await db
      .update(shiftTasks)
      .set({ checkpointStateJson: JSON.stringify({ ...state, resolvedAt: at }) })
      .where(eq(shiftTasks.id, taskId));

    // Keep the night's status in step, so the app stops saying it needs attention.
    const stillBlocked = (await db.select().from(shiftTasks).where(mine)).some(isBlocked);
    await db
      .update(nightShifts)
      .set({ status: stillBlocked ? 'needs_you' : 'completed' })
      .where(and(eq(nightShifts.id, id), eq(nightShifts.status, stillBlocked ? 'completed' : 'needs_you')));
    return reply.send({ ok: true, resolvedAt: at ?? null });
  });

  app.get('/api/shifts/:id/stream', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const shiftRows = await db
      .select()
      .from(nightShifts)
      .where(and(eq(nightShifts.id, id), eq(nightShifts.userId, request.auth!.userId)))
      .limit(1);
    if (!shiftRows[0]) {
      return reply.status(404).send({ error: 'Night shift not found.' });
    }

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    // An SSE comment. Proxies hold headers back until there is a body, so without it a quiet
    // shift looks disconnected until the first event or ping.
    reply.raw.write(': connected\n\n');

    const lastEventHeader = request.headers['last-event-id'];
    const lastSeq = typeof lastEventHeader === 'string' ? Number(lastEventHeader) || 0 : 0;

    for (const missed of shiftEventBus.getEventsSince(id, lastSeq)) {
      reply.raw.write(`id: ${missed.seq}\nevent: ${missed.type}\ndata: ${JSON.stringify(missed)}\n\n`);
    }

    const unsubscribe = shiftEventBus.subscribe(id, (evt) => {
      reply.raw.write(`id: ${evt.seq}\nevent: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`);
    });

    const ping = setInterval(() => {
      reply.raw.write(`event: ping\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`);
    }, 15_000);

    request.raw.on('close', () => {
      clearInterval(ping);
      unsubscribe();
    });

    return reply;
  });
}
