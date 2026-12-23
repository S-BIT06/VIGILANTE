import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import type { VigilanteDb } from '../db/index.js';
import { readBackendReport } from '../bridge/backend.js';
import { morningReports, nightShifts, pullRequests } from '../db/schema.js';
import { makeRequireAuth } from '../security/authMiddleware.js';

export function registerReportRoutes(app: FastifyInstance, db: VigilanteDb) {
  const requireAuth = makeRequireAuth(db);

  app.get('/api/reports', { preHandler: [requireAuth] }, async (request, reply) => {
    const rows = await db
      .select()
      .from(morningReports)
      .where(eq(morningReports.userId, request.auth!.userId))
      .orderBy(desc(morningReports.createdAt));

    // Merging happens after the report is written, so the count has to come from the live rows.
    const merged = await db
      .select({ shiftId: pullRequests.shiftId })
      .from(pullRequests)
      .where(and(eq(pullRequests.userId, request.auth!.userId), eq(pullRequests.status, 'merged')));

    return reply.send({
      reports: rows.map((r) => ({
        ...r,
        summary: {
          ...JSON.parse(r.summaryJson),
          mergedCount: merged.filter((p) => p.shiftId === r.shiftId).length,
        },
      })),
    });
  });

  app.get('/api/reports/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const rows = await db
      .select()
      .from(morningReports)
      .where(and(eq(morningReports.id, id), eq(morningReports.userId, request.auth!.userId)))
      .limit(1);
    const report = rows[0];
    if (!report) {
      return reply.status(404).send({ error: 'Report not found.' });
    }
    return reply.send({
      report: {
        ...report,
        summary: JSON.parse(report.summaryJson),
      },
    });
  });

  app.get('/api/reports/:id/markdown', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const rows = await db
      .select()
      .from(morningReports)
      .where(and(eq(morningReports.id, id), eq(morningReports.userId, request.auth!.userId)))
      .limit(1);
    const report = rows[0];
    if (!report) {
      return reply.status(404).send({ error: 'Report not found.' });
    }

    // The Reporter can finish after this row was saved, or run again, so its own file comes first.
    const shift = (await db.select().from(nightShifts).where(eq(nightShifts.id, report.shiftId)).limit(1))[0];
    const { backendJobId } = JSON.parse(shift?.configJson || '{}') as { backendJobId?: number };
    const markdown = (backendJobId ? readBackendReport(backendJobId) : null) ?? report.markdownContent;

    reply.header('Content-Type', 'text/markdown; charset=utf-8');
    reply.header(
      'Content-Disposition',
      `attachment; filename="vigilante-morning-report-${report.shiftId.slice(0, 8)}.md"`,
    );
    return reply.send(markdown);
  });

  // Landing page real-run-only endpoint (returns null until a real verified run exists and is featured)
  app.get('/api/public/featured-example', async (_request, reply) => {
    const featuredReports = await db
      .select()
      .from(morningReports)
      .where(eq(morningReports.featuredPublic, true))
      .orderBy(desc(morningReports.createdAt))
      .limit(1);

    const report = featuredReports[0];
    if (!report) {
      return reply.send({ example: null });
    }

    const prs = await db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.shiftId, report.shiftId))
      .limit(1);

    return reply.send({
      example: {
        reportSummary: JSON.parse(report.summaryJson),
        pullRequest: prs[0]
          ? {
              title: prs[0].title,
              branchName: prs[0].branchName,
              githubUrl: prs[0].githubUrl,
              status: prs[0].status,
              evidence: JSON.parse(prs[0].evidenceJson),
            }
          : null,
      },
    });
  });
}
