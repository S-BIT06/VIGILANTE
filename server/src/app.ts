import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { VigilanteDb } from './db/index.js';
import { config } from './config.js';
import { OmegaEngine, type OmegaWorkerDeps } from './worker/omega.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerRepositoryRoutes } from './routes/repositories.js';
import { registerPreScanRoutes } from './routes/prescan.js';
import { registerShiftRoutes } from './routes/shifts.js';
import { registerPullRequestRoutes } from './routes/pullRequests.js';
import { registerReportRoutes } from './routes/reports.js';
import { registerDeveloperModeRoutes } from './routes/developerMode.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerEngineRoutes } from './routes/engine.js';

export async function buildApp(
  db: VigilanteDb,
  workerDeps?: Partial<OmegaWorkerDeps>,
) {
  const app = Fastify({ logger: false });
  const omega = new OmegaEngine(db, workerDeps);

  await app.register(cookie, {
    secret: config.sessionSecret,
  });

  await app.register(cors, {
    origin: [config.appBaseUrl, 'http://localhost:5173', 'http://127.0.0.1:5173'],
    credentials: true,
  });

  await app.register(rateLimit, {
    global: false,
  });

  app.get('/api/health', async () => ({ ok: true }));

  registerAuthRoutes(app, db);
  registerRepositoryRoutes(app, db);
  registerPreScanRoutes(app, db);
  registerShiftRoutes(app, db, omega);
  registerPullRequestRoutes(app, db);
  registerReportRoutes(app, db);
  registerDeveloperModeRoutes(app, db);
  registerSettingsRoutes(app, db);
  registerEngineRoutes(app, db);

  // Serve built client SPA in production when present
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const clientDist = path.resolve(__dirname, '../../client/dist');
  if (fs.existsSync(clientDist)) {
    await app.register(fastifyStatic, {
      root: clientDist,
      prefix: '/',
    });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/')) {
        return reply.status(404).send({ error: 'API route not found.' });
      }
      return reply.sendFile('index.html');
    });
  }

  return { app, omega };
}
