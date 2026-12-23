import { config } from './config.js';
import { createDatabase } from './db/index.js';
import { buildApp } from './app.js';

async function main() {
  const { db } = createDatabase(config.databasePath);
  const { app, engine } = await buildApp(db);

  // Mirror the backend's jobs, tasks, events and workers into the app. The backend resumes its own
  // work after a restart (Omega checkpoints, leases), so the web app has nothing to resume.
  await engine.resumeInterruptedShifts();

  await app.listen({ port: config.port, host: '0.0.0.0' });
  console.info(`Vigilante server listening on http://localhost:${config.port}`);
}

main().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
