import type { FastifyInstance } from 'fastify';
import type { VigilanteDb } from '../db/index.js';
import { makeRequireAuth } from '../security/authMiddleware.js';
import {
  getMainEngineProof,
  getMainEngineStatus,
  runMainMigrations,
} from '../services/mainEngineBridge.js';

export function registerEngineRoutes(app: FastifyInstance, db: VigilanteDb) {
  const requireAuth = makeRequireAuth(db);

  app.get('/api/engine/status', { preHandler: [requireAuth] }, async (_request, reply) => {
    const status = await getMainEngineStatus();
    return reply.send({ engine: status });
  });

  app.get('/api/engine/proof', { preHandler: [requireAuth] }, async (request, reply) => {
    const query = request.query as { jobId?: string; format?: string };
    try {
      const proof = await getMainEngineProof(query.jobId);
      if (query.format === 'markdown') {
        reply.header('Content-Type', 'text/markdown; charset=utf-8');
        reply.header(
          'Content-Disposition',
          `attachment; filename="vigilante-proof-job-${proof.summary.jobId}.md"`,
        );
        return reply.send(proof.markdown);
      }
      return reply.send(proof);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to export run proof.';
      return reply.status(400).send({ error: message });
    }
  });

  app.post('/api/engine/migrate', { preHandler: [requireAuth] }, async (_request, reply) => {
    try {
      const result = await runMainMigrations();
      const status = await getMainEngineStatus();
      return reply.send({ ok: true, ...result, engine: status });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to apply main engine migrations.';
      return reply.status(400).send({
        error: `${message} Start PostgreSQL (for example via docker compose up -d in engine/) and set MAIN_DATABASE_URL.`,
      });
    }
  });
}
