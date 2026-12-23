import { config } from './config.js';
import { createDatabase } from './db/index.js';
import { buildApp } from './app.js';

async function main() {
  const { db } = createDatabase(config.databasePath);
  const { app, omega } = await buildApp(db);

  // Resume any shifts interrupted by prior shutdown/crash without repeating completed tasks
  const resumed = await omega.resumeInterruptedShifts();
  if (resumed.length > 0) {
    console.info(`[Omega] Resumed ${resumed.length} interrupted night shift(s).`);
  }

  await app.listen({ port: config.port, host: '0.0.0.0' });
  console.info(`Vigilante server listening on http://localhost:${config.port}`);
}

main().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
